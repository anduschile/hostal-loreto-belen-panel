-- LB-37B: reversión. Restaura hostal_ical_apply_feed (LB-35), el trigger y la función de escritura autorizada (LB-37A). CONSERVA la tabla
-- hostal_reservation_overlap_audit y sus datos (es un registro de auditoría: bórrela a mano solo si lo decide el responsable).
-- Tras revertir vuelven: el riesgo de origen manipulable (source='ical:…' omite la revalidación), la confirmación de hold vencido sin revalidar y el
-- interbloqueo edición-importación. Desplegar también el código anterior de la aplicación (llama a la función con 2 argumentos).
begin;
drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
drop function if exists public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text);

create or replace function public.hostal_ical_apply_feed(p_calendar_id uuid, p_events jsonb, p_trigger text default 'manual')
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    cal public.hostal_ical_calendars%rowtype;
    v_today date := (now() at time zone 'America/Punta_Arenas')::date;
    v_trig text := case when p_trigger = 'cron' then 'cron' else 'manual' end;
    ev record; led public.hostal_ical_events%rowtype; res public.hostal_reservations%rowtype; orphan record;
    v_ins int := 0; v_upd int := 0; v_same int := 0; v_canc int := 0; v_rev int := 0; v_manual int := 0; v_past int := 0;
    v_future_active int; v_held boolean := false; v_conflicts int; v_res_id bigint; v_counts jsonb;
    v_label text;
begin
    -- Serializa con la solicitud pública de reserva (mismo candado) y con otra sincronización de la misma habitación.
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
    select * into cal from public.hostal_ical_calendars where id = p_calendar_id for update;
    if not found then raise exception 'CALENDARIO_INEXISTENTE'; end if;
    if not cal.is_active then raise exception 'CALENDARIO_INACTIVO'; end if;
    if p_events is null or jsonb_typeof(p_events) <> 'array' then raise exception 'EVENTOS_INVALIDOS: se esperaba un arreglo'; end if;

    -- Validación estricta del feed completo ANTES de escribir nada.
    for ev in select e.uid, e.start_date, e.end_date from jsonb_to_recordset(p_events) as e(uid text, start_date date, end_date date) loop
        if ev.uid is null or btrim(ev.uid) = '' or char_length(ev.uid) > 512 then raise exception 'EVENTOS_INVALIDOS: uid vacío o demasiado largo'; end if;
        if ev.start_date is null or ev.end_date is null or ev.end_date <= ev.start_date then raise exception 'EVENTOS_INVALIDOS: fechas inválidas (uid %)', left(ev.uid, 60); end if;
    end loop;
    if (select count(*) <> count(distinct e.uid) from jsonb_to_recordset(p_events) as e(uid text)) then
        raise exception 'EVENTOS_INVALIDOS: uid duplicado en el feed';
    end if;

    v_label := case cal.channel when 'booking' then 'Booking.com' else 'Airbnb' end;

    -- Protección contra feed vacío: sin eventos pero con bloqueos futuros vigentes -> no se cancela nada (hasta 3 vacíos seguidos).
    select count(*) into v_future_active from public.hostal_ical_events x
     where x.calendar_id = cal.id and x.state = 'active' and x.end_date >= v_today;
    if jsonb_array_length(p_events) = 0 and v_future_active > 0 and cal.empty_feed_streak + 1 < 3 then
        v_held := true;
        v_counts := jsonb_build_object('inserted', 0, 'updated', 0, 'unchanged', 0, 'cancelled', 0, 'revived', 0, 'skipped_manual', 0,
                                       'skipped_past', 0, 'held_empty_feed', true, 'conflicts', 0);
        update public.hostal_ical_calendars set last_sync_at = now(), last_status = 'held', consecutive_failures = 0,
               empty_feed_streak = cal.empty_feed_streak + 1, last_counts = v_counts, updated_at = now(),
               last_error = 'Feed vacío con ' || v_future_active || ' bloqueo(s) vigente(s): no se canceló nada (se confirmará si se repite)'
         where id = cal.id;
        insert into public.hostal_ical_sync_log (calendar_id, trigger, status, counts, error)
        values (cal.id, v_trig, 'held', v_counts, 'feed vacío retenido');
        return v_counts;
    end if;

    -- Altas, cambios y reapariciones.
    for ev in select e.uid, e.start_date, e.end_date from jsonb_to_recordset(p_events) as e(uid text, start_date date, end_date date) loop
        if ev.end_date < v_today then v_past := v_past + 1; continue; end if;   -- historia: no se importa
        select * into led from public.hostal_ical_events where calendar_id = cal.id and uid = ev.uid;
        if not found then
            insert into public.hostal_reservations (code, status, source, channel_note, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type)
            values ('IC' || upper(substr(md5(cal.id::text || ':' || ev.uid), 1, 12)), 'blocked', 'ical:' || cal.channel,
                    'Bloqueo importado de ' || v_label || ' (iCal)', ev.start_date, ev.end_date, ev.end_date - ev.start_date, 1, 0, cal.room_id, 0, 'INTERNAL')
            returning id into v_res_id;
            insert into public.hostal_ical_events (calendar_id, uid, start_date, end_date, reservation_id) values (cal.id, ev.uid, ev.start_date, ev.end_date, v_res_id);
            v_ins := v_ins + 1;
        else
            select * into res from public.hostal_reservations where id = led.reservation_id;
            if led.state = 'gone' then
                -- reaparece en el feed
                if found and res.status = 'cancelled' then
                    update public.hostal_reservations set status = 'blocked', check_in = ev.start_date, check_out = ev.end_date,
                           nights = ev.end_date - ev.start_date, updated_at = now() where id = res.id;
                    v_rev := v_rev + 1;
                elsif not found then
                    insert into public.hostal_reservations (code, status, source, channel_note, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type)
                    values ('IC' || upper(substr(md5(cal.id::text || ':' || ev.uid), 1, 12)), 'blocked', 'ical:' || cal.channel,
                            'Bloqueo importado de ' || v_label || ' (iCal)', ev.start_date, ev.end_date, ev.end_date - ev.start_date, 1, 0, cal.room_id, 0, 'INTERNAL')
                    returning id into v_res_id;
                    update public.hostal_ical_events set reservation_id = v_res_id where id = led.id;
                    v_rev := v_rev + 1;
                else
                    v_manual := v_manual + 1;   -- la reserva fue modificada por el personal: no se pisa
                end if;
                update public.hostal_ical_events set state = 'active', gone_at = null, start_date = ev.start_date, end_date = ev.end_date, last_seen_at = now() where id = led.id;
            elsif led.start_date <> ev.start_date or led.end_date <> ev.end_date then
                if found and res.status = 'blocked' then
                    update public.hostal_reservations set check_in = ev.start_date, check_out = ev.end_date, nights = ev.end_date - ev.start_date, updated_at = now() where id = res.id;
                elsif found then
                    v_manual := v_manual + 1;
                end if;
                update public.hostal_ical_events set start_date = ev.start_date, end_date = ev.end_date, last_seen_at = now() where id = led.id;
                v_upd := v_upd + 1;
            else
                update public.hostal_ical_events set last_seen_at = now() where id = led.id;
                v_same := v_same + 1;
            end if;
        end if;
    end loop;

    -- Cancelaciones: eventos vigentes (futuros) del libro que ya no están en el feed.
    for orphan in
        select x.id, x.reservation_id from public.hostal_ical_events x
         where x.calendar_id = cal.id and x.state = 'active' and x.end_date >= v_today
           and not exists (select 1 from jsonb_to_recordset(p_events) as e(uid text) where e.uid = x.uid)
    loop
        update public.hostal_ical_events set state = 'gone', gone_at = now() where id = orphan.id;
        update public.hostal_reservations set status = 'cancelled', updated_at = now() where id = orphan.reservation_id and status = 'blocked';
        if found then v_canc := v_canc + 1; end if;
    end loop;

    select count(*) into v_conflicts from public.hostal_ical_conflicts() c where c.room_id = cal.room_id;
    v_counts := jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'unchanged', v_same, 'cancelled', v_canc, 'revived', v_rev,
                                   'skipped_manual', v_manual, 'skipped_past', v_past, 'held_empty_feed', false, 'conflicts', v_conflicts);
    update public.hostal_ical_calendars
       set last_sync_at = now(), last_success_at = now(), last_status = 'ok', last_error = null, consecutive_failures = 0,
           empty_feed_streak = case when jsonb_array_length(p_events) = 0 then cal.empty_feed_streak + 1 else 0 end,
           last_counts = v_counts, updated_at = now()
     where id = cal.id;
    insert into public.hostal_ical_sync_log (calendar_id, trigger, status, counts) values (cal.id, v_trig, 'ok', v_counts);
    return v_counts;
end $$;

create or replace function public.hostal_guard_reservation_overlap()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    v_ignored constant text[] := array['cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida'];
    v_src text := lower(coalesce(new.source, ''));
    v_new_blocks boolean; v_old_blocks boolean := false; v_conf jsonb;
begin
    v_new_blocks := new.fulfillment_type = 'INTERNAL' and new.room_id is not null
                    and lower(btrim(coalesce(new.status, ''))) <> all (v_ignored);
    if not v_new_blocks then return new; end if;
    -- Reservas importadas de un canal: no se rechazan (hostal_ical_conflicts registra el cruce).
    if v_src like 'ical%' or v_src like 'channel:%' then return new; end if;

    if tg_op = 'UPDATE' then
        v_old_blocks := old.fulfillment_type = 'INTERNAL' and old.room_id is not null
                        and lower(btrim(coalesce(old.status, ''))) <> all (v_ignored);
        if v_old_blocks and old.room_id is not distinct from new.room_id
           and old.check_in = new.check_in and old.check_out = new.check_out then
            return new;      -- no cambió habitación, fechas ni ocupación: no se revalida
        end if;
    end if;

    -- Mismo candado que solicitud web, importación iCal y traslado. En READ COMMITTED la consulta siguiente ve lo que
    -- confirmó quien tuvo el candado antes.
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'status', x.status, 'check_in', x.check_in, 'check_out', x.check_out,
                                                  'guest_name', x.guest_name) order by x.check_in, x.id), '[]'::jsonb)
      into v_conf
      from public.hostal_reservations x
     where x.room_id = new.room_id and x.id is distinct from new.id and x.fulfillment_type = 'INTERNAL'
       and lower(btrim(coalesce(x.status, ''))) <> all (v_ignored)
       and not (lower(btrim(coalesce(x.status, ''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < new.check_out and new.check_in < x.check_out;

    if jsonb_array_length(v_conf) > 0 and coalesce(current_setting('hostal.allow_overlap', true), '') <> 'on' then
        raise exception 'habitacion_ocupada' using errcode = '23P01', detail = v_conf::text;
    end if;
    return new;
end $$;

create trigger hostal_guard_reservation_overlap
    before insert or update of room_id, check_in, check_out, status, fulfillment_type on public.hostal_reservations
    for each row execute function public.hostal_guard_reservation_overlap();

create or replace function public.hostal_reservation_write_overlap_authorized(p_id bigint, p_row jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_cols text; v_out jsonb;
begin
    if p_row is null or jsonb_typeof(p_row) <> 'object' or p_row = '{}'::jsonb then raise exception 'p_row vacío'; end if;
    if exists (select 1 from jsonb_object_keys(p_row) k
                where k not in (select attname from pg_attribute where attrelid = 'public.hostal_reservations'::regclass and attnum > 0 and not attisdropped)
                   or k = 'id') then
        raise exception 'columna no permitida en p_row';
    end if;
    select string_agg(quote_ident(k), ', ') into v_cols from jsonb_object_keys(p_row) k;
    perform set_config('hostal.allow_overlap', 'on', true);          -- solo esta transacción
    if p_id is null then
        execute format('insert into public.hostal_reservations (%1$s) select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1) returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row;
    else
        execute format('update public.hostal_reservations set (%1$s) = (select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1)) where id = $2 returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row, p_id;
    end if;
    perform set_config('hostal.allow_overlap', 'off', true);
    return v_out;
end $$;
revoke execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb) from public, anon, authenticated;
grant execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb) to service_role;

commit;

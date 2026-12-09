-- LB-37B (PANEL-48B): cierre residual de integridad sobre LB-37A. PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase.
-- Aplicar DESPUÉS de 20261207120000 (LB-35), 20261208120000 (LB-36) y 20261209120000 (LB-37A). Incremental: no modifica migraciones anteriores.
--
-- 1. ORIGEN DE LA RESERVA. LB-37A omitía la revalidación para cualquier fila con source 'ical%'/'channel:%', y source es texto libre en la API de
--    reservas: un POST/PUT manual con source='ical:x' eludía el control de solapamiento (y además quedaba fuera de la exportación iCal y entraba a
--    hostal_ical_conflicts). Ahora el origen privilegiado lo establece SOLO la importación iCal (hostal_ical_apply_feed marca su transacción con
--    hostal.ical_import). Sin esa marca el trigger RECHAZA (42501 'origen_reservado'): altas con origen de canal, y cualquier cambio de source
--    desde o hacia un origen de canal (un bloqueo importado no puede volverse reserva manual trasladable). Una fila de canal editada a mano
--    (fechas/habitación/estado) ya NO se salta la validación.
-- 2. HOLD VENCIDO. Una solicitud web 'pending' con hold vencido no ocupa la habitación (política existente, sin cambios). Al CONFIRMARLA pasa a
--    ocupar: ahora el trigger lo trata como "antes no ocupaba" y revalida bajo el mismo candado (23P01 'habitacion_ocupada' si otra ocupación
--    tomó la habitación). Un hold vigente que se confirma no cambia (ya ocupaba).
-- 3. AUTORIZACIÓN DE EXCEPCIONES. hostal_reservation_write_overlap_authorized recibe además el actor (p_actor, obligatorio) y el trigger deja un
--    registro en hostal_reservation_overlap_audit (reserva, operación, actor, cruces aceptados) SOLO cuando de verdad aceptó un cruce.
--    La marca 'hostal.allow_overlap' no se puede poner desde la API (solo la función, ejecutable solo por service_role).
-- 4. INTERBLOQUEOS. hostal_ical_apply_feed toma primero las filas de reserva de su calendario y después el candado (mismo orden que edición y
--    traslado manual: fila -> candado). Antes: candado -> fila.
--
-- Reversión: supabase/rollback/20261209130000_lb37b_rollback.sql (restaura LB-35 apply_feed y LB-37A; conserva la tabla de auditoría y sus datos).
begin;
set local lock_timeout = '5s';

create table if not exists public.hostal_reservation_overlap_audit (
    id bigint generated always as identity primary key,
    at timestamptz not null default now(),
    reservation_id bigint,          -- sin FK: en un INSERT la fila aún no existe cuando corre el trigger BEFORE
    reservation_code text,
    op text not null,
    actor text,
    conflicts jsonb not null
);
alter table public.hostal_reservation_overlap_audit enable row level security;
revoke all on public.hostal_reservation_overlap_audit from public, anon, authenticated;
revoke all on sequence public.hostal_reservation_overlap_audit_id_seq from public, anon, authenticated;
grant select on public.hostal_reservation_overlap_audit to service_role;

create or replace function public.hostal_guard_reservation_overlap()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    v_ignored constant text[] := array['cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida'];
    v_import boolean := coalesce(current_setting('hostal.ical_import', true), '') = 'on';
    v_new_priv boolean := lower(btrim(coalesce(new.source, ''))) like 'ical%' or lower(btrim(coalesce(new.source, ''))) like 'channel:%';
    v_old_priv boolean := false;
    v_new_blocks boolean; v_old_blocks boolean := false; v_conf jsonb;
begin
    if tg_op = 'UPDATE' then
        v_old_priv := lower(btrim(coalesce(old.source, ''))) like 'ical%' or lower(btrim(coalesce(old.source, ''))) like 'channel:%';
    end if;

    -- (1) Origen privilegiado: solo la importación iCal (que marca su transacción) puede crear filas de canal o cambiar el origen desde/hacia un canal.
    if not v_import then
        if tg_op = 'INSERT' and v_new_priv then
            raise exception 'origen_reservado' using errcode = '42501', hint = 'El origen de canal (ical:/channel:) solo lo establece la importación iCal.';
        end if;
        if tg_op = 'UPDATE' and (v_new_priv or v_old_priv) and new.source is distinct from old.source then
            raise exception 'origen_reservado' using errcode = '42501', hint = 'El origen de canal (ical:/channel:) solo lo establece la importación iCal.';
        end if;
    end if;

    -- (2) ¿La fila resultante ocupa? Un pending con hold vencido NO ocupa (misma política que hostal_free_rooms).
    v_new_blocks := new.fulfillment_type = 'INTERNAL' and new.room_id is not null
                    and lower(btrim(coalesce(new.status, ''))) <> all (v_ignored)
                    and not (lower(btrim(coalesce(new.status, ''))) = 'pending' and new.hold_expires_at is not null and new.hold_expires_at <= now());
    if not v_new_blocks then return new; end if;
    -- Importación iCal: el canal ya ocupó la unidad, no se rechaza; hostal_ical_apply_feed ya tomó el candado y hostal_ical_conflicts registra el cruce.
    if v_import then return new; end if;

    if tg_op = 'UPDATE' then
        v_old_blocks := old.fulfillment_type = 'INTERNAL' and old.room_id is not null
                        and lower(btrim(coalesce(old.status, ''))) <> all (v_ignored)
                        and not (lower(btrim(coalesce(old.status, ''))) = 'pending' and old.hold_expires_at is not null and old.hold_expires_at <= now());
        if v_old_blocks and old.room_id is not distinct from new.room_id
           and old.check_in = new.check_in and old.check_out = new.check_out then
            return new;      -- no cambió habitación, fechas ni ocupación: no se revalida (los solapamientos históricos siguen editables)
        end if;
    end if;

    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'status', x.status, 'check_in', x.check_in, 'check_out', x.check_out,
                                                  'guest_name', x.guest_name) order by x.check_in, x.id), '[]'::jsonb)
      into v_conf
      from public.hostal_reservations x
     where x.room_id = new.room_id and x.id is distinct from new.id and x.fulfillment_type = 'INTERNAL'
       and lower(btrim(coalesce(x.status, ''))) <> all (v_ignored)
       and not (lower(btrim(coalesce(x.status, ''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < new.check_out and new.check_in < x.check_out;

    if jsonb_array_length(v_conf) > 0 then
        if coalesce(current_setting('hostal.allow_overlap', true), '') = 'on' then
            -- Excepción autorizada por un superadmin (la marca solo la pone hostal_reservation_write_overlap_authorized): queda registrada.
            insert into public.hostal_reservation_overlap_audit (reservation_id, reservation_code, op, actor, conflicts)
            values (new.id, new.code, tg_op, nullif(current_setting('hostal.overlap_actor', true), ''), v_conf);
        else
            raise exception 'habitacion_ocupada' using errcode = '23P01', detail = v_conf::text;
        end if;
    end if;
    return new;
end $$;

drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
create trigger hostal_guard_reservation_overlap
    before insert or update of room_id, check_in, check_out, status, fulfillment_type, source on public.hostal_reservations
    for each row execute function public.hostal_guard_reservation_overlap();

-- Escritura con solapamiento autorizado: ahora exige el actor (el servidor lo toma de la sesión autenticada) para el registro de auditoría.
drop function if exists public.hostal_reservation_write_overlap_authorized(bigint, jsonb);
create or replace function public.hostal_reservation_write_overlap_authorized(p_id bigint, p_row jsonb, p_actor text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_cols text; v_out jsonb;
begin
    if coalesce(btrim(p_actor), '') = '' then raise exception 'actor obligatorio'; end if;
    if p_row is null or jsonb_typeof(p_row) <> 'object' or p_row = '{}'::jsonb then raise exception 'p_row vacío'; end if;
    if exists (select 1 from jsonb_object_keys(p_row) k
                where k not in (select attname from pg_attribute where attrelid = 'public.hostal_reservations'::regclass and attnum > 0 and not attisdropped)
                   or k = 'id') then
        raise exception 'columna no permitida en p_row';
    end if;
    select string_agg(quote_ident(k), ', ') into v_cols from jsonb_object_keys(p_row) k;
    perform set_config('hostal.overlap_actor', left(btrim(p_actor), 200), true);
    perform set_config('hostal.allow_overlap', 'on', true);          -- solo esta transacción
    if p_id is null then
        execute format('insert into public.hostal_reservations (%1$s) select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1) returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row;
    else
        execute format('update public.hostal_reservations set (%1$s) = (select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1)) where id = $2 returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row, p_id;
    end if;
    perform set_config('hostal.allow_overlap', 'off', true);
    perform set_config('hostal.overlap_actor', '', true);
    return v_out;
end $$;
revoke execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text) from public, anon, authenticated;
grant execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text) to service_role;

-- hostal_ical_apply_feed: igual que en LB-35 salvo (a) orden de bloqueo fila -> candado y (b) la marca de importación (únicas líneas nuevas: LB-37B).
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
    -- LB-37B: ORDEN DE BLOQUEO coherente con la edición y el traslado manual (fila de reserva -> candado). Antes: candado -> fila, y una edición
    -- manual de una reserva importada (fila tomada, trigger esperando el candado) contra esta importación (candado tomado, esperando la fila) se interbloqueaban.
    perform 1 from (select r.id from public.hostal_reservations r
                     where r.id in (select e.reservation_id from public.hostal_ical_events e where e.calendar_id = p_calendar_id and e.reservation_id is not null)
                     order by r.id for update of r) s;
    -- Serializa con la solicitud pública de reserva (mismo candado) y con otra sincronización de la misma habitación.
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
    -- LB-37B: SOLO este mecanismo interno puede crear/modificar filas con origen de canal (ical:/channel:). Vale solo para esta transacción.
    perform set_config('hostal.ical_import', 'on', true);
    -- LB-37B: con el candado ya tomado, solo quedan esperas por FILAS. Si una edición manual retiene una fila que esta importación necesita (caso residual:
    -- fila creada por otra importación del mismo calendario justo antes), la importación falla limpiamente a los 500 ms (55P03, se reintenta en el siguiente ciclo)
    -- en vez de dejar que PostgreSQL elija víctima tras 1 s: así la persona que edita nunca pierde su operación. No afecta la espera del candado (ya obtenido).
    perform set_config('lock_timeout', '500ms', true);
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
        perform set_config('hostal.ical_import', 'off', true);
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
    perform set_config('hostal.ical_import', 'off', true);
    return v_counts;
end $$;
-- (los permisos de la función no cambian: create or replace los conserva)

commit;

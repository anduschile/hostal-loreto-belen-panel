-- LB-35: sincronización iCal con Booking y Airbnb (ocupación por habitación).
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase (ni producción, ni testing, ni el proyecto de migración).
--
-- ALCANCE EXCLUSIVO: 3 tablas nuevas y 5 funciones nuevas, todas con prefijo hostal_ical_*. NO altera ninguna tabla existente
-- (ni hostal_reservations ni hostal_rooms), no redefine hostal_free_rooms / hostal_public_availability, no toca auth/storage,
-- políticas ni privilegios por defecto, y no toca objetos de otras aplicaciones de la instancia compartida.
--
-- MODELO
--  · hostal_ical_calendars: un calendario por (habitación, canal). Guarda la URL privada de importación y el token secreto de exportación.
--    Nace INACTIVO (is_active = false) y sin URL: nada se sincroniza ni se exporta hasta que un superadmin lo active.
--  · hostal_ical_events: libro de la sincronización (uid del evento externo -> reserva materializada). Es la fuente de verdad
--    de «qué vino de dónde»: evita duplicados (unique calendar_id+uid) y permite detectar cancelaciones.
--  · hostal_ical_sync_log: historial de cada sincronización (resultado, conteos, error sin datos sensibles).
--  · La ocupación externa se MATERIALIZA como reserva con status = 'blocked' (estado que el sistema ya conoce: el calendario lo pinta
--    en rojo; hostal_free_rooms, la API pública de disponibilidad y la guarda de solapamiento lo cuentan como habitación ocupada).
--    Así la disponibilidad existente respeta Booking/Airbnb sin reescribir funciones que no están versionadas en el repositorio.
--    source = 'ical:booking' | 'ical:airbnb'. Sin huésped, sin importe. Cancelar un bloqueo = status 'cancelled' (libera, conserva historial).
--
-- GARANTÍAS DE SEGURIDAD DE DATOS
--  · hostal_ical_apply_feed es TRANSACCIONAL: o se aplica el feed completo o nada. Solo se llama con un feed ya descargado y validado;
--    ante un fallo de descarga/validación la aplicación llama a hostal_ical_record_failure, que NO toca ninguna reserva.
--  · Feed vacío con bloqueos futuros vigentes: no se cancela nada hasta 3 sincronizaciones vacías consecutivas (firma típica de un fallo silencioso).
--  · Solo se gestionan filas 'blocked' creadas por la sincronización. Si el personal cambió una de ellas (confirmada, cancelada a mano…) la
--    sincronización no la revive ni la pisa.
--  · Se toma el MISMO candado consultivo que hostal_public_create_request ('hostal_public_booking'): una solicitud web y una
--    sincronización no pueden decidir en paralelo sobre la misma habitación.
--  · Las tablas llevan RLS activo SIN políticas y sin privilegios para anon/authenticated (solo service_role, es decir, el servidor).
--    Las funciones son SECURITY DEFINER con search_path fijo y EXECUTE revocado a public/anon/authenticated (lección SEG-01 / H-01:
--    los privilegios por defecto de Supabase conceden EXECUTE a anon).
--
-- Reversión: supabase/rollback/20261207120000_lb35_rollback.sql
begin;
set local lock_timeout = '5s';

-- ───────────────────────────── tablas ─────────────────────────────
create table if not exists public.hostal_ical_calendars (
    id                   uuid primary key default gen_random_uuid(),
    room_id              bigint not null references public.hostal_rooms(id) on delete cascade,
    channel              text not null check (channel in ('booking', 'airbnb')),
    -- URL privada de importación (contiene un token del canal). Solo la lee el servidor; nunca se devuelve completa a un navegador.
    import_url           text check (import_url is null or char_length(import_url) <= 2048),
    -- Token secreto de la URL de exportación (244 bits de azar). Se regenera si se filtra.
    export_token         text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
    is_active            boolean not null default false,
    last_sync_at         timestamptz,
    last_success_at      timestamptz,
    last_status          text not null default 'never' check (last_status in ('never', 'ok', 'error', 'held')),
    last_error           text check (last_error is null or char_length(last_error) <= 500),
    consecutive_failures integer not null default 0,
    empty_feed_streak    integer not null default 0,
    last_counts          jsonb,
    created_at           timestamptz not null default now(),
    updated_at           timestamptz not null default now(),
    unique (room_id, channel)
);

create table if not exists public.hostal_ical_events (
    id             bigserial primary key,
    calendar_id    uuid not null references public.hostal_ical_calendars(id) on delete cascade,
    uid            text not null check (char_length(uid) between 1 and 512),
    start_date     date not null,
    end_date       date not null,   -- exclusivo (convención iCal: la noche de salida queda libre)
    state          text not null default 'active' check (state in ('active', 'gone')),
    reservation_id bigint references public.hostal_reservations(id) on delete set null,
    first_seen_at  timestamptz not null default now(),
    last_seen_at   timestamptz not null default now(),
    gone_at        timestamptz,
    unique (calendar_id, uid),
    check (end_date > start_date)
);
create index if not exists hostal_ical_events_reservation_idx on public.hostal_ical_events (reservation_id);

create table if not exists public.hostal_ical_sync_log (
    id          bigserial primary key,
    calendar_id uuid not null references public.hostal_ical_calendars(id) on delete cascade,
    trigger     text not null default 'manual' check (trigger in ('manual', 'cron')),
    started_at  timestamptz not null default now(),
    status      text not null check (status in ('ok', 'error', 'held')),
    counts      jsonb,
    error       text check (error is null or char_length(error) <= 500)
);
create index if not exists hostal_ical_sync_log_calendar_idx on public.hostal_ical_sync_log (calendar_id, started_at desc);

-- RLS activo y SIN políticas; sin privilegios para anon/authenticated (los defaults de Supabase los concederían).
alter table public.hostal_ical_calendars enable row level security;
alter table public.hostal_ical_events    enable row level security;
alter table public.hostal_ical_sync_log  enable row level security;
revoke all on public.hostal_ical_calendars, public.hostal_ical_events, public.hostal_ical_sync_log from public, anon, authenticated;
revoke all on sequence public.hostal_ical_events_id_seq, public.hostal_ical_sync_log_id_seq from public, anon, authenticated;
grant all on public.hostal_ical_calendars, public.hostal_ical_events, public.hostal_ical_sync_log to service_role;
grant all on sequence public.hostal_ical_events_id_seq, public.hostal_ical_sync_log_id_seq to service_role;

-- ───────────────────────────── funciones ─────────────────────────────

-- Objetivo de una sincronización (incluye la URL privada: solo para el servidor).
create or replace function public.hostal_ical_get_sync_target(p_calendar_id uuid)
returns table (id uuid, channel text, import_url text, is_active boolean, last_sync_at timestamptz)
language sql stable security definer set search_path = pg_catalog, public as $$
    select c.id, c.channel, c.import_url, c.is_active, c.last_sync_at from public.hostal_ical_calendars c where c.id = p_calendar_id;
$$;

-- Registra un fallo de descarga/validación. NO toca reservas ni el libro de eventos: la ocupación existente se conserva.
create or replace function public.hostal_ical_record_failure(p_calendar_id uuid, p_error text, p_trigger text default 'manual')
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_msg text := left(coalesce(nullif(btrim(p_error), ''), 'error desconocido'), 500);
begin
    update public.hostal_ical_calendars
       set last_sync_at = now(), last_status = 'error', last_error = v_msg,
           consecutive_failures = consecutive_failures + 1, updated_at = now()
     where id = p_calendar_id;
    if not found then raise exception 'CALENDARIO_INEXISTENTE'; end if;
    insert into public.hostal_ical_sync_log (calendar_id, trigger, status, error)
    values (p_calendar_id, case when p_trigger = 'cron' then 'cron' else 'manual' end, 'error', v_msg);
end $$;

-- Aplica un feed YA validado. p_events = [{"uid":"…","start_date":"YYYY-MM-DD","end_date":"YYYY-MM-DD"}, …]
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

-- Conflictos vigentes: bloqueo importado que se cruza con otra ocupación de la MISMA habitación (reserva propia u otro canal).
-- Misma regla de ocupación que hostal_free_rooms (estados ignorados y holds vencidos no cuentan). Sin datos personales.
create or replace function public.hostal_ical_conflicts()
returns table (room_id bigint, room_code text, block_reservation_id bigint, block_channel text, block_start date, block_end date,
               other_reservation_id bigint, other_code text, other_status text, other_source text, other_start date, other_end date, kind text)
language sql stable security definer set search_path = pg_catalog, public as $$
    with today as (select (now() at time zone 'America/Punta_Arenas')::date as d)
    select a.room_id, r.code, a.id, substr(a.source, 6), a.check_in, a.check_out,
           b.id, b.code, b.status, b.source, b.check_in, b.check_out,
           case when b.source like 'ical:%' then 'ical_vs_ical' else 'ical_vs_reserva' end
      from public.hostal_reservations a
      join public.hostal_reservations b on b.room_id = a.room_id and b.id <> a.id
      join public.hostal_rooms r on r.id = a.room_id
      cross join today t
     where a.source like 'ical:%' and a.status = 'blocked' and a.fulfillment_type = 'INTERNAL'
       and b.fulfillment_type = 'INTERNAL'
       and b.status not in ('cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida')
       and not (b.status = 'pending' and b.hold_expires_at is not null and b.hold_expires_at <= now())
       and (b.source is null or b.source not like 'ical:%' or a.id < b.id)   -- cada par ical-ical una sola vez
       and a.check_in < b.check_out and b.check_in < a.check_out
       and a.check_out >= t.d and b.check_out >= t.d
     order by a.check_in, a.id, b.id;
$$;

-- Eventos de exportación de un calendario (por token). No devuelve ningún dato personal: solo id y fechas.
-- Excluye los bloqueos importados DEL MISMO canal (evita el ciclo Booking → hostal → Booking); los de otro canal sí se propagan.
create or replace function public.hostal_ical_export_events(p_token text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare cal public.hostal_ical_calendars%rowtype; v_today date := (now() at time zone 'America/Punta_Arenas')::date; v_events jsonb;
begin
    if p_token is null or p_token !~ '^[a-f0-9]{64}$' then return jsonb_build_object('found', false); end if;
    select * into cal from public.hostal_ical_calendars where export_token = p_token;
    if not found then return jsonb_build_object('found', false); end if;
    if not cal.is_active then return jsonb_build_object('found', true, 'active', false, 'events', '[]'::jsonb); end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'check_in', x.check_in, 'check_out', x.check_out) order by x.check_in, x.id), '[]'::jsonb)
      into v_events
      from public.hostal_reservations x
     where x.room_id = cal.room_id and x.fulfillment_type = 'INTERNAL'
       and x.status not in ('cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida')
       and not (x.status = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_out >= v_today and x.check_out > x.check_in
       and coalesce(x.source, '') <> 'ical:' || cal.channel;
    return jsonb_build_object('found', true, 'active', true, 'room_id', cal.room_id, 'channel', cal.channel, 'events', v_events);
end $$;

revoke execute on function public.hostal_ical_get_sync_target(uuid) from public, anon, authenticated;
revoke execute on function public.hostal_ical_record_failure(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.hostal_ical_apply_feed(uuid, jsonb, text) from public, anon, authenticated;
revoke execute on function public.hostal_ical_conflicts() from public, anon, authenticated;
revoke execute on function public.hostal_ical_export_events(text) from public, anon, authenticated;
grant execute on function public.hostal_ical_get_sync_target(uuid) to service_role;
grant execute on function public.hostal_ical_record_failure(uuid, text, text) to service_role;
grant execute on function public.hostal_ical_apply_feed(uuid, jsonb, text) to service_role;
grant execute on function public.hostal_ical_conflicts() to service_role;
grant execute on function public.hostal_ical_export_events(text) to service_role;
commit;

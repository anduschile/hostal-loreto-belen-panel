-- LB-37A (PANEL-48A): cierra la carrera H4 — altas y ediciones MANUALES de reservas frente a traslados, solicitudes web e importaciones iCal.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase. Aplicar DESPUÉS de 20261207120000 (LB-35) y 20261208120000 (LB-36).
-- Migración incremental: no modifica archivos de migraciones anteriores.
--
-- CAUSA (H4): POST/PUT /api/reservations y PATCH /api/reservations/[id]/status validan el solapamiento en la aplicación (una consulta) y
-- escriben en OTRA petición, sin tomar el candado consultivo 'hostal_public_booking' que sí toman hostal_public_create_request,
-- hostal_ical_apply_feed y hostal_move_reservation. Entre la consulta y la escritura otra operación puede ocupar la habitación.
--
-- SOLUCIÓN (en la base, reutilizando el MISMO candado; sin restricción EXCLUDE ni tablas/columnas nuevas):
--   1. Trigger BEFORE INSERT/UPDATE en hostal_reservations: si la fila resultante ocupa una habitación y es una alta, o cambia habitación/fechas,
--      o antes no ocupaba (p. ej. cancelled -> confirmed), toma el candado y revalida el solapamiento con la misma regla de hostal_free_rooms /
--      hostal_move_reservation. Si hay cruce: error 23P01 'habitacion_ocupada' (PostgREST lo informa como 409). Las ediciones que no tocan habitación,
--      fechas ni estado NO se validan (los solapamientos históricos siguen siendo editables, igual que en la aplicación).
--      Las filas importadas de un canal (source 'ical%' / 'channel:%') no se rechazan: un canal externo no se puede rechazar; el cruce queda
--      registrado en hostal_ical_conflicts (LB-35). Siguen tomando el candado dentro de hostal_ical_apply_feed, sin cambios.
--   2. Autorización de solapamiento (superadmin): el rol se verifica en el servidor; para que el trigger la acepte, la aplicación escribe con
--      hostal_reservation_write_overlap_authorized(), que marca SOLO esa transacción. No se puede falsificar escribiendo texto en las notas,
--      y la función solo es ejecutable por service_role.
--   3. hostal_move_reservation se redefine (CREATE OR REPLACE, misma firma y mismas respuestas) tomando primero el bloqueo de la fila de la
--      reserva y después el candado: el mismo orden que una edición manual (la fila ya está bloqueada cuando corre el trigger). Con el orden
--      anterior (candado -> fila) traslado y edición de la MISMA reserva podían interbloquearse.
--
-- Reversión: supabase/rollback/20261209120000_lb37a_rollback.sql (elimina trigger y funciones nuevas y restaura el traslado de LB-36).
begin;
set local lock_timeout = '5s';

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

drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
create trigger hostal_guard_reservation_overlap
    before insert or update of room_id, check_in, check_out, status, fulfillment_type on public.hostal_reservations
    for each row execute function public.hostal_guard_reservation_overlap();

-- Escritura con solapamiento autorizado por un superadmin (el rol lo verifica la aplicación en el servidor).
-- p_id null = alta; p_id = edición. p_row: solo columnas existentes de hostal_reservations (otra clave => error).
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

-- hostal_move_reservation: igual que en LB-36 (firma, reglas y respuestas) salvo el ORDEN de bloqueo: fila de la reserva -> candado.
create or replace function public.hostal_move_reservation(
    p_id bigint, p_to_room bigint,
    p_expected_room bigint default null, p_expected_in date default null, p_expected_out date default null,
    p_note text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    r public.hostal_reservations%rowtype; t public.hostal_rooms%rowtype;
    v_conf jsonb; v_linked boolean := false; v_status text; v_troom text;
begin
    -- 1) fila de la reserva (el mismo orden que una edición manual: fila -> candado)
    select * into r from public.hostal_reservations where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'not_found', 'reason', 'not_found'); end if;
    -- 2) candado compartido (solicitud web, importación iCal, altas/ediciones manuales)
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

    if (p_expected_room is not null and r.room_id is distinct from p_expected_room)
       or (p_expected_in is not null and r.check_in <> p_expected_in)
       or (p_expected_out is not null and r.check_out <> p_expected_out) then
        return jsonb_build_object('ok', false, 'error', 'reserva_modificada');
    end if;

    if lower(coalesce(r.source, '')) like 'ical%' or lower(coalesce(r.source, '')) like 'channel:%' then
        return jsonb_build_object('ok', false, 'error', 'imported_channel', 'reason', 'imported_channel');
    end if;
    if to_regclass('public.hostal_ical_events') is not null then
        execute 'select exists (select 1 from public.hostal_ical_events where reservation_id = $1)' into v_linked using r.id;
        if v_linked then return jsonb_build_object('ok', false, 'error', 'imported_channel', 'reason', 'imported_channel'); end if;
    end if;
    if r.fulfillment_type is distinct from 'INTERNAL' or r.room_id is null then
        return jsonb_build_object('ok', false, 'error', 'external', 'reason', 'external');
    end if;
    v_status := lower(btrim(coalesce(r.status, '')));
    if v_status not in ('pending', 'confirmed', 'checked_in') then
        return jsonb_build_object('ok', false, 'error', 'reservation_not_movable', 'reason', 'reservation_not_movable');
    end if;

    select * into t from public.hostal_rooms where id = p_to_room for share;
    if not found then return jsonb_build_object('ok', false, 'error', 'room_not_found', 'reason', 'room_not_found'); end if;
    if t.id = r.room_id then return jsonb_build_object('ok', false, 'error', 'same_room', 'reason', 'same_room'); end if;
    v_troom := lower(btrim(coalesce(t.status, '')));
    if t.is_archived or v_troom in ('archivada', 'archivado', 'archived', 'inactiva', 'inactive') then
        return jsonb_build_object('ok', false, 'error', 'room_archived', 'reason', 'room_archived');
    end if;
    if v_troom in ('mantenimiento', 'fuera_servicio') then
        return jsonb_build_object('ok', false, 'error', 'room_out_of_service', 'reason', 'room_out_of_service');
    end if;
    if greatest(1, coalesce(r.adults, 1) + coalesce(r.children, 0)) > coalesce(t.capacity_adults, 0) + coalesce(t.capacity_children, 0) then
        return jsonb_build_object('ok', false, 'error', 'capacity', 'reason', 'capacity');
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'status', x.status, 'check_in', x.check_in, 'check_out', x.check_out,
                                                  'guest_name', x.guest_name) order by x.check_in, x.id), '[]'::jsonb)
      into v_conf
      from public.hostal_reservations x
     where x.room_id = p_to_room and x.id <> r.id and x.fulfillment_type = 'INTERNAL'
       and lower(btrim(coalesce(x.status, ''))) not in ('cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida')
       and not (lower(btrim(coalesce(x.status, ''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < r.check_out and r.check_in < x.check_out;
    if jsonb_array_length(v_conf) > 0 then
        return jsonb_build_object('ok', false, 'error', 'habitacion_ocupada', 'reason', 'occupied', 'conflicts', v_conf);
    end if;

    update public.hostal_reservations
       set room_id = p_to_room,
           notes = case when p_note is null or btrim(p_note) = '' then notes
                        when notes is null or btrim(notes) = '' then p_note
                        else regexp_replace(notes, '\s+$', '') || E'\n' || p_note end,
           updated_at = now()
     where id = r.id;
    return jsonb_build_object('ok', true, 'from_room_id', r.room_id, 'to_room_id', p_to_room, 'check_in', r.check_in, 'check_out', r.check_out);
end $$;

revoke execute on function public.hostal_move_reservation(bigint, bigint, bigint, date, date, text) from public, anon, authenticated;
grant execute on function public.hostal_move_reservation(bigint, bigint, bigint, date, date, text) to service_role;
commit;

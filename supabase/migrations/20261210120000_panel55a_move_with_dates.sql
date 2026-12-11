-- PANEL-55 · Bloque A — traslado ATÓMICO con cambio de fechas (horizontal / vertical / diagonal) en hostal_move_reservation.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase. Aplicar DESPUÉS de 20261209130000 (LB-37B). Incremental: no modifica migraciones anteriores.
-- Orden de las tres migraciones de PANEL-55:  A (esta)  →  B (LB-37C, holds)  →  C (versión de edición). Son independientes entre sí; el orden solo fija la verificación.
--
-- POR QUÉ: PANEL-54 hizo el traslado con fechas con un UPDATE directo desde la aplicación (protegido solo por el trigger LB-37A/B) y por eso perdió dos
-- garantías de hostal_move_reservation: (1) el bloqueo FOR SHARE de la habitación destino (no se archiva/retira de servicio a mitad del traslado) y
-- (2) la comprobación de eventos iCal vinculados bajo el candado. Esta migración las recupera extendiendo la MISMA función: habitación y fechas
-- se cambian en UNA sola operación atómica y la aplicación deja de tener una ruta alternativa de traslado con fechas.
--
-- FIRMA: se reemplaza la de 6 argumentos por una de 9 con los 3 nuevos al final y con valor por defecto (p_to_in, p_to_out, p_expected_status). Una llamada
-- con los 6 argumentos antiguos sigue funcionando igual (traslado solo de habitación). Se elimina la firma antigua para que PostgREST no vea dos candidatas.
--
-- ORDEN DE BLOQUEOS (igual que LB-37A/B y que una edición manual): fila de la reserva → candado 'hostal_public_booking' → fila de la habitación destino
-- (FOR SHARE). El trigger hostal_guard_reservation_overlap vuelve a tomar el candado (reentrante en la misma sesión) al ejecutarse el UPDATE.
--
-- REGLAS (todas dentro de la función; la aplicación solo las duplica para dar mensajes claros):
--   · reserva existente, bloqueada y sin cambios desde que el operador la vio (habitación, fechas y —si se envía— estado);
--   · no importada (source ical:/channel:), sin evento iCal vinculado, INTERNAL con habitación, estado pending/confirmed/checked_in;
--   · fechas: ambas o ninguna; salida > entrada; MISMA duración que la original (el traslado conserva noches e importe); checked_in no cambia de fechas;
--   · destino: existe, no archivado, no en mantenimiento/fuera de servicio, capacidad (adultos+niños) suficiente; misma habitación solo si cambian las fechas;
--   · disponibilidad con entrada inclusiva y salida exclusiva, excluyendo la propia reserva (misma regla que hostal_free_rooms y el trigger).
-- Escribe room_id, check_in, check_out, nights (solo si cambian las fechas), notes (se anexa la línea de historial) y updated_at de UNA reserva. No toca el importe,
-- el huésped, la empresa, el estado, los pagos ni los documentos.
--
-- Permisos: solo service_role (como la versión anterior).
-- Reversión: supabase/rollback/20261210120000_panel55a_rollback.sql
begin;
set local lock_timeout = '5s';

drop function if exists public.hostal_move_reservation(bigint, bigint, bigint, date, date, text);

create or replace function public.hostal_move_reservation(
    p_id bigint, p_to_room bigint,
    p_expected_room bigint default null, p_expected_in date default null, p_expected_out date default null,
    p_note text default null,
    p_to_in date default null, p_to_out date default null,
    p_expected_status text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    r public.hostal_reservations%rowtype; t public.hostal_rooms%rowtype;
    v_conf jsonb; v_linked boolean := false; v_status text; v_troom text;
    v_in date; v_out date; v_dates boolean := false;
begin
    -- 0) parámetros: las fechas destino van juntas o no van
    if (p_to_in is null) <> (p_to_out is null) then
        return jsonb_build_object('ok', false, 'error', 'invalid_dates', 'reason', 'invalid_dates');
    end if;

    -- 1) fila de la reserva (mismo orden que una edición manual: fila -> candado)
    select * into r from public.hostal_reservations where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'not_found', 'reason', 'not_found'); end if;
    -- 2) candado compartido (solicitud web, importación iCal, altas/ediciones manuales)
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

    if (p_expected_room is not null and r.room_id is distinct from p_expected_room)
       or (p_expected_in is not null and r.check_in <> p_expected_in)
       or (p_expected_out is not null and r.check_out <> p_expected_out)
       or (p_expected_status is not null and r.status is distinct from p_expected_status) then
        return jsonb_build_object('ok', false, 'error', 'reserva_modificada');
    end if;

    -- Reservas importadas de un canal / vinculadas a una unidad física externa: no se trasladan.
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

    -- 3) fechas efectivas del destino
    v_in := coalesce(p_to_in, r.check_in);
    v_out := coalesce(p_to_out, r.check_out);
    v_dates := (v_in <> r.check_in or v_out <> r.check_out);
    if v_dates then
        if v_out <= v_in then return jsonb_build_object('ok', false, 'error', 'invalid_dates', 'reason', 'invalid_dates'); end if;
        if (v_out - v_in) <> (r.check_out - r.check_in) then
            return jsonb_build_object('ok', false, 'error', 'duration_changed', 'reason', 'duration_changed');
        end if;
    end if;

    -- 4) habitación destino (fila bloqueada en modo compartido: no se archiva/retira de servicio a mitad del traslado)
    select * into t from public.hostal_rooms where id = p_to_room for share;
    if not found then return jsonb_build_object('ok', false, 'error', 'room_not_found', 'reason', 'room_not_found'); end if;
    if t.id = r.room_id and not v_dates then return jsonb_build_object('ok', false, 'error', 'same_room', 'reason', 'same_room'); end if;
    if v_dates and v_status = 'checked_in' then
        return jsonb_build_object('ok', false, 'error', 'checked_in_dates', 'reason', 'checked_in_dates');
    end if;
    v_troom := lower(btrim(coalesce(t.status, '')));
    if t.is_archived or v_troom in ('archivada', 'archivado', 'archived', 'inactiva', 'inactive') then
        return jsonb_build_object('ok', false, 'error', 'room_archived', 'reason', 'room_archived');
    end if;
    if v_troom in ('mantenimiento', 'fuera_servicio') then
        return jsonb_build_object('ok', false, 'error', 'room_out_of_service', 'reason', 'room_out_of_service');
    end if;
    -- Adultos + niños contra capacidad total (menos ocupación que capacidad es válido: se conserva la tarifa).
    if greatest(1, coalesce(r.adults, 1) + coalesce(r.children, 0)) > coalesce(t.capacity_adults, 0) + coalesce(t.capacity_children, 0) then
        return jsonb_build_object('ok', false, 'error', 'capacity', 'reason', 'capacity');
    end if;

    -- 5) disponibilidad en las fechas DESTINO: misma regla que hostal_free_rooms y el trigger (el día de salida queda libre; la propia reserva se excluye).
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.code, 'status', x.status, 'check_in', x.check_in, 'check_out', x.check_out,
                                                  'guest_name', x.guest_name) order by x.check_in, x.id), '[]'::jsonb)
      into v_conf
      from public.hostal_reservations x
     where x.room_id = p_to_room and x.id <> r.id and x.fulfillment_type = 'INTERNAL'
       and lower(btrim(coalesce(x.status, ''))) not in ('cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida')
       and not (lower(btrim(coalesce(x.status, ''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < v_out and v_in < x.check_out;
    if jsonb_array_length(v_conf) > 0 then
        return jsonb_build_object('ok', false, 'error', 'habitacion_ocupada', 'reason', 'occupied', 'conflicts', v_conf);
    end if;

    -- 6) UNA sola escritura (el trigger LB-37A/B la revalida bajo el mismo candado)
    update public.hostal_reservations
       set room_id = p_to_room,
           check_in = v_in,
           check_out = v_out,
           nights = case when v_dates then v_out - v_in else nights end,
           notes = case when p_note is null or btrim(p_note) = '' then notes
                        when notes is null or btrim(notes) = '' then p_note
                        else regexp_replace(notes, '\s+$', '') || E'\n' || p_note end,
           updated_at = now()
     where id = r.id;
    return jsonb_build_object('ok', true, 'from_room_id', r.room_id, 'to_room_id', p_to_room, 'check_in', v_in, 'check_out', v_out,
                              'from_check_in', r.check_in, 'from_check_out', r.check_out, 'dates_changed', v_dates);
end $$;

revoke execute on function public.hostal_move_reservation(bigint, bigint, bigint, date, date, text, date, date, text) from public, anon, authenticated;
grant execute on function public.hostal_move_reservation(bigint, bigint, bigint, date, date, text, date, date, text) to service_role;
commit;

-- LB-36 / LB-37: traslado ATÓMICO de una reserva a otra habitación.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase (ni producción ni testing).
-- Requisito de orden: aplicar DESPUÉS de la migración LB-35 (20261207120000) si LB-35 se despliega; no depende de ella (si las tablas
-- hostal_ical_* no existen, esa comprobación se omite).
--
-- ALCANCE: UNA función nueva (hostal_move_reservation). No crea tablas, columnas, triggers ni restricciones; no altera ninguna función
-- existente; no cambia privilegios de objetos existentes. Escribe únicamente room_id, notes y updated_at de UNA reserva.
--
-- POR QUÉ: verificar-escribir-reverificar desde la aplicación NO es atómico. Con esta función, validación y escritura ocurren en una sola
-- transacción que toma el MISMO candado consultivo que hostal_public_create_request y hostal_ical_apply_feed ('hostal_public_booking'):
-- un traslado, una solicitud web y una importación iCal no pueden decidir en paralelo sobre la ocupación. Además bloquea la fila de la
-- reserva (FOR UPDATE) y comprueba que sigue como el usuario la vio (habitación y fechas).
--
-- LÍMITE CONOCIDO: las altas/ediciones manuales del personal (POST/PATCH /api/reservations) escriben directo en la tabla y NO toman este
-- candado; su protección sigue siendo la validación de la aplicación (con autorización de solapamiento por superadmin). Una restricción
-- general en la base las rompería, por eso no se introduce aquí. Ver docs/lb-37/LB37_integracion.md.
--
-- Reversión: supabase/rollback/20261208120000_lb36_rollback.sql
begin;
set local lock_timeout = '5s';

create or replace function public.hostal_move_reservation(
    p_id bigint, p_to_room bigint,
    p_expected_room bigint default null, p_expected_in date default null, p_expected_out date default null,
    p_note text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
    r public.hostal_reservations%rowtype; t public.hostal_rooms%rowtype;
    v_conf jsonb; v_linked boolean := false; v_status text; v_troom text;
begin
    -- Mismo candado que la solicitud web pública y la sincronización iCal.
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

    select * into r from public.hostal_reservations where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'error', 'not_found', 'reason', 'not_found'); end if;

    if (p_expected_room is not null and r.room_id is distinct from p_expected_room)
       or (p_expected_in is not null and r.check_in <> p_expected_in)
       or (p_expected_out is not null and r.check_out <> p_expected_out) then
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

    -- Habitación destino (fila bloqueada en modo compartido: no se archiva/retira de servicio a mitad del traslado).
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
    -- Adultos + niños contra capacidad total (menos ocupación que capacidad es válido: se conserva la tarifa).
    if greatest(1, coalesce(r.adults, 1) + coalesce(r.children, 0)) > coalesce(t.capacity_adults, 0) + coalesce(t.capacity_children, 0) then
        return jsonb_build_object('ok', false, 'error', 'capacity', 'reason', 'capacity');
    end if;

    -- Disponibilidad: misma regla que hostal_free_rooms y findOverlaps (el día de salida queda libre; los bloqueos iCal 'blocked' cuentan).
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

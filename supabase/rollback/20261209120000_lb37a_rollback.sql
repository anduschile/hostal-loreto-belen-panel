-- LB-37A: reversión del cierre de H4. Elimina el trigger y las dos funciones nuevas y RESTAURA hostal_move_reservation tal como la
-- dejó LB-36 (candado -> fila). No toca tablas ni datos. Tras revertir vuelve el riesgo residual H4 (altas/ediciones manuales sin candado).
-- Desplegar también el código anterior de la aplicación (la versión nueva usa hostal_reservation_write_overlap_authorized solo para
-- solapamientos autorizados por superadmin; sin la función, esa autorización responde error y no escribe).
begin;
drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
drop function if exists public.hostal_guard_reservation_overlap();
drop function if exists public.hostal_reservation_write_overlap_authorized(bigint, jsonb);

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

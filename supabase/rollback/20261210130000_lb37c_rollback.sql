-- LB-37C: reversión. Vuelve al disparador de LB-37B (sin hold_expires_at) y restaura los permisos EXECUTE por defecto de Supabase sobre la función trigger.
-- Tras revertir vuelve la vulnerabilidad de PANEL-49 (un UPDATE solo de hold_expires_at reactiva un hold vencido sin revalidar).
begin;
set local lock_timeout = '5s';
drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
create trigger hostal_guard_reservation_overlap
    before insert or update of room_id, check_in, check_out, status, fulfillment_type, source on public.hostal_reservations
    for each row execute function public.hostal_guard_reservation_overlap();
grant execute on function public.hostal_guard_reservation_overlap() to public, anon, authenticated, service_role;
commit;

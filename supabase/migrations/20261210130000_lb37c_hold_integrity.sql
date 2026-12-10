-- LB-37C (PANEL-55 · Bloque B) — integridad de holds: la reactivación de un hold vencido se revalida.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase. Aplicar DESPUÉS de 20261209130000 (LB-37B). Incremental.
--
-- VULNERABILIDAD (acreditada en PANEL-49): el trigger hostal_guard_reservation_overlap se dispara solo ante UPDATE OF room_id, check_in, check_out, status,
-- fulfillment_type, source. Una actualización que toque ÚNICAMENTE hold_expires_at no lo dispara y puede convertir un hold vencido (que no ocupa la
-- habitación) en uno vigente (que sí ocupa) aunque otra reserva ya tomó esas fechas: dos reservas activas solapadas.
--
-- CORRECCIÓN: hold_expires_at se agrega a las columnas que disparan el trigger. La función NO cambia (ya contenía la lógica correcta: una fila 'pending' con
-- hold vencido no ocupa; cuando pasa a ocupar, "antes no ocupaba" ⇒ se toma el candado y se revalida; si hay cruce → 23P01 'habitacion_ocupada').
-- Casos: hold vencido → vigente (ampliar el vencimiento o poner NULL) revalida; hold vigente → vencido (expiración legítima) y vigente → vigente
-- no revalidan (ya ocupaba o deja de ocupar); confirmación de hold vencido sigue revalidando (LB-37B); importación iCal y excepciones autorizadas sin cambios.
-- No se agrega ninguna función de extensión de holds ni se cambia la duración comercial (48 h).
--
-- PERMISOS: la función trigger tenía EXECUTE para PUBLIC, anon, authenticated y service_role (valores por defecto de Supabase). Un trigger no necesita EXECUTE
-- del rol que escribe (solo se exige al crearlo), y ninguna ruta de la aplicación llama a esta función como RPC: se retira de todos. Los RPC autorizados
-- (hostal_move_reservation, hostal_reservation_write_overlap_authorized, hostal_ical_apply_feed) son SECURITY DEFINER y no dependen de ese permiso.
--
-- Reversión: supabase/rollback/20261210130000_lb37c_rollback.sql
begin;
set local lock_timeout = '5s';

drop trigger if exists hostal_guard_reservation_overlap on public.hostal_reservations;
create trigger hostal_guard_reservation_overlap
    before insert or update of room_id, check_in, check_out, status, fulfillment_type, source, hold_expires_at on public.hostal_reservations
    for each row execute function public.hostal_guard_reservation_overlap();

revoke execute on function public.hostal_guard_reservation_overlap() from public, anon, authenticated, service_role;
commit;

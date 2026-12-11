-- LB-35: reversión de la sincronización iCal. Elimina SOLO los objetos hostal_ical_* (5 funciones, 3 tablas).
--
-- NO se ejecuta automáticamente. NO toca hostal_reservations ni hostal_rooms.
--
-- ATENCIÓN con los bloqueos ya importados: las reservas con status = 'blocked' y source = 'ical:booking' / 'ical:airbnb' que creó la
-- sincronización QUEDAN en su sitio (siguen ocupando la habitación). Esto es deliberado: borrarlas o liberarlas mientras Booking/Airbnb
-- aún tienen esas reservas provocaría sobreventa, y borrar datos no forma parte de una reversión segura. Tras revertir nadie las
-- actualizará: revisarlas y liberarlas a mano (o con la consulta opcional del final) una vez se confirme que los canales están al día.
begin;
set local lock_timeout = '5s';

do $$
declare n int;
begin
    select count(*) into n from public.hostal_reservations where source like 'ical:%' and status = 'blocked';
    raise notice 'LB-35 rollback: % bloqueo(s) importado(s) quedan vigentes en hostal_reservations (source ical:*). Revisarlos a mano.', n;
end $$;

drop function if exists public.hostal_ical_export_events(text);
drop function if exists public.hostal_ical_conflicts();
drop function if exists public.hostal_ical_apply_feed(uuid, jsonb, text);
drop function if exists public.hostal_ical_record_failure(uuid, text, text);
drop function if exists public.hostal_ical_get_sync_target(uuid);
drop table if exists public.hostal_ical_sync_log;
drop table if exists public.hostal_ical_events;
drop table if exists public.hostal_ical_calendars;
commit;

-- OPCIONAL (NO ejecutar sin revisar; libera ocupación que Booking/Airbnb podrían seguir teniendo):
-- update public.hostal_reservations set status = 'cancelled', updated_at = now()
--  where source like 'ical:%' and status = 'blocked' and check_out >= current_date;

-- LB-35 — pruebas SECUENCIALES de la sincronización iCal (base aislada, datos ficticios). La concurrencia real, el alcance de la
-- migración, los privilegios y el rollback los orquesta tests/db/run-ical.mjs. Cualquier FALLO lanza una excepción (ON_ERROR_STOP=1).
create or replace function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$ begin if c then raise notice 'ok - %', m; else raise exception 'FALLO - %', m; end if; end $$;
create or replace function pg_temp.fails(sql text, expect text, m text) returns void language plpgsql as $$
declare msg text;
begin
  begin execute sql; msg := null; exception when others then msg := sqlerrm; end;
  if msg is null then raise exception 'FALLO - % (no falló)', m;
  elsif msg like '%'||expect||'%' then raise notice 'ok - %', m;
  else raise exception 'FALLO - % (%)', m, msg; end if;
end $$;
-- Día relativo a hoy (misma zona que usa la migración).
create or replace function pg_temp.d(n int) returns date language sql as $$ select ((now() at time zone 'America/Punta_Arenas')::date + n) $$;
create or replace function pg_temp.ev(uid text, s int, e int) returns jsonb language sql as $$ select jsonb_build_object('uid', uid, 'start_date', pg_temp.d(s), 'end_date', pg_temp.d(e)) $$;
create table pg_temp.cal (k text primary key, id uuid);
create or replace function pg_temp.id(k text) returns uuid language sql as $$ select id from pg_temp.cal where k = $1 $$;
create or replace function pg_temp.apply(k text, feed jsonb, trig text default 'manual') returns jsonb language sql as $$ select public.hostal_ical_apply_feed(pg_temp.id(k), feed, trig) $$;
create or replace function pg_temp.res(k text, uid text) returns public.hostal_reservations language sql as $$
  select r.* from public.hostal_reservations r join public.hostal_ical_events e on e.reservation_id = r.id where e.calendar_id = pg_temp.id(k) and e.uid = $2 $$;
create or replace function pg_temp.nres() returns bigint language sql as $$ select count(*) from public.hostal_reservations $$;

-- Reservas propias ficticias (no iCal) que la sincronización jamás debe tocar
insert into public.hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes)
select 'PROPIA-' || g, 'confirmed', 'manual', pg_temp.d(100 + g * 3), pg_temp.d(102 + g * 3), 2, 2, 0, 1, 50000, 'INTERNAL', 'reserva propia ficticia ' || g from generate_series(1, 3) g;

with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url) values (1, 'booking', 'https://ical.booking.com/v1/export?t=ficticio-1') returning id) insert into pg_temp.cal select 'b1', id from x;
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url) values (1, 'airbnb', 'https://www.airbnb.com/calendar/ical/1.ics?s=ficticio') returning id) insert into pg_temp.cal select 'a1', id from x;
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url) values (2, 'booking', 'https://ical.booking.com/v1/export?t=ficticio-2') returning id) insert into pg_temp.cal select 'b2', id from x;

-- ── Estado inicial: todo cerrado ──
select pg_temp.ok((select bool_and(not is_active and last_status = 'never') from public.hostal_ical_calendars), 'un calendario nuevo nace INACTIVO y sin sincronizar');
select pg_temp.ok((select count(distinct export_token) = 3 and bool_and(export_token ~ '^[a-f0-9]{64}$') from public.hostal_ical_calendars), 'cada calendario recibe un token de exportación propio de 64 hex');
select pg_temp.fails($$select pg_temp.apply('b1', '[]')$$, 'CALENDARIO_INACTIVO', 'un calendario inactivo no aplica feeds');
select pg_temp.fails($$insert into public.hostal_ical_calendars (room_id, channel) values (1, 'booking')$$, 'duplicate key', 'una habitación no puede tener dos calendarios del mismo canal');
select pg_temp.fails($$insert into public.hostal_ical_calendars (room_id, channel) values (3, 'expedia')$$, 'check constraint', 'solo se admiten los canales booking y airbnb');
update public.hostal_ical_calendars set is_active = true;

-- ── Importación: altas ──
create table pg_temp.r1 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 12), pg_temp.ev('bk-2', 20, 23))) j;
select pg_temp.ok((select (j->>'inserted')::int = 2 and (j->>'updated')::int = 0 and (j->>'cancelled')::int = 0 from pg_temp.r1), 'importar 2 eventos nuevos: inserted = 2');
select pg_temp.ok((select count(*) = 2 from public.hostal_reservations where source = 'ical:booking' and status = 'blocked' and room_id = 1), 'se materializan 2 reservas bloqueadas (status blocked) en la habitación correcta');
select pg_temp.ok((select (r).check_in = pg_temp.d(10) and (r).check_out = pg_temp.d(12) and (r).nights = 2 and (r).total_price = 0 and (r).guest_id is null and (r).fulfillment_type = 'INTERNAL' from (select pg_temp.res('b1', 'bk-1') r) q), 'el bloqueo importado no tiene huésped ni importe y la noche de salida queda libre');
select pg_temp.ok((select count(*) = 2 from public.hostal_ical_events where calendar_id = pg_temp.id('b1') and state = 'active'), 'el libro registra los 2 uid como activos');
select pg_temp.ok((select last_status = 'ok' and last_error is null and consecutive_failures = 0 and last_sync_at is not null and last_success_at is not null from public.hostal_ical_calendars where id = pg_temp.id('b1')), 'se registra la última sincronización, el resultado ok y sin error');
select pg_temp.ok((select count(*) = 1 from public.hostal_ical_sync_log where calendar_id = pg_temp.id('b1') and status = 'ok'), 'el historial guarda la sincronización');

-- ── Integración con la disponibilidad existente (hostal_free_rooms) ──
select pg_temp.ok(not exists (select 1 from public.hostal_free_rooms(pg_temp.d(10), pg_temp.d(12)) where id = 1), 'disponibilidad: la habitación 1 NO está libre durante el bloqueo de Booking');
select pg_temp.ok(not exists (select 1 from public.hostal_free_rooms(pg_temp.d(11), pg_temp.d(14)) where id = 1), 'disponibilidad: un rango que entra al bloqueo tampoco está libre');
select pg_temp.ok(exists (select 1 from public.hostal_free_rooms(pg_temp.d(12), pg_temp.d(14)) where id = 1), 'fecha límite: entrar el día de salida del bloqueo SÍ está libre (check_out exclusivo)');
select pg_temp.ok(exists (select 1 from public.hostal_free_rooms(pg_temp.d(8), pg_temp.d(10)) where id = 1), 'fecha límite: salir el día de entrada del bloqueo SÍ está libre');
select pg_temp.ok(exists (select 1 from public.hostal_free_rooms(pg_temp.d(10), pg_temp.d(12)) where id = 2), 'las demás habitaciones siguen libres');

-- ── Repetir la misma sincronización: sin duplicados ──
create table pg_temp.n0 as select pg_temp.nres() n;
create table pg_temp.r2 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 12), pg_temp.ev('bk-2', 20, 23))) j;
select pg_temp.ok((select (j->>'inserted')::int = 0 and (j->>'unchanged')::int = 2 and (j->>'updated')::int = 0 and (j->>'cancelled')::int = 0 from pg_temp.r2), 'sincronización repetida: 0 altas, 2 sin cambios');
select pg_temp.ok((select pg_temp.nres() = n from pg_temp.n0), 'sincronización repetida: el número de reservas no cambia (sin duplicados)');
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 12), pg_temp.ev('bk-2', 20, 23)));
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 12), pg_temp.ev('bk-2', 20, 23)));
select pg_temp.ok((select pg_temp.nres() = n from pg_temp.n0), 'cuatro sincronizaciones idénticas: sigue sin duplicados');
select pg_temp.ok((select count(*) = 4 from public.hostal_ical_sync_log where calendar_id = pg_temp.id('b1')), 'cada sincronización queda en el historial');

-- ── Modificación de fechas ──
create table pg_temp.r3 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23))) j;
select pg_temp.ok((select (j->>'updated')::int = 1 and (j->>'unchanged')::int = 1 and (j->>'inserted')::int = 0 from pg_temp.r3), 'cambio de fechas: updated = 1');
select pg_temp.ok((select (r).check_out = pg_temp.d(14) and (r).nights = 4 and (r).status = 'blocked' from (select pg_temp.res('b1', 'bk-1') r) q), 'cambio de fechas: la reserva materializada se actualiza (misma fila, no duplicada)');
select pg_temp.ok((select pg_temp.nres() = n from pg_temp.n0), 'cambio de fechas: no crea filas nuevas');
select pg_temp.ok(not exists (select 1 from public.hostal_free_rooms(pg_temp.d(12), pg_temp.d(14)) where id = 1), 'cambio de fechas: la disponibilidad refleja la nueva salida');

-- ── Cancelación (el evento desaparece del feed) ──
create table pg_temp.r4 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14))) j;
select pg_temp.ok((select (j->>'cancelled')::int = 1 from pg_temp.r4), 'cancelación: cancelled = 1');
select pg_temp.ok((select (r).status = 'cancelled' from (select pg_temp.res('b1', 'bk-2') r) q), 'cancelación: la reserva pasa a cancelled (se conserva el historial)');
select pg_temp.ok(exists (select 1 from public.hostal_free_rooms(pg_temp.d(20), pg_temp.d(23)) where id = 1), 'cancelación: las fechas quedan libres en la disponibilidad');
select pg_temp.ok((select state = 'gone' and gone_at is not null from public.hostal_ical_events where calendar_id = pg_temp.id('b1') and uid = 'bk-2'), 'cancelación: el libro marca el evento como gone');
-- Reaparece
create table pg_temp.r5 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23))) j;
select pg_temp.ok((select (j->>'revived')::int = 1 and (j->>'inserted')::int = 0 from pg_temp.r5), 'reaparición: el evento se revive (revived = 1, sin fila nueva)');
select pg_temp.ok((select (r).status = 'blocked' from (select pg_temp.res('b1', 'bk-2') r) q) and pg_temp.nres() = (select n from pg_temp.n0), 'reaparición: vuelve a bloquear la misma reserva');

-- ── Eventos pasados no se importan; los pasados ya registrados no se cancelan ──
create table pg_temp.r6 as select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('past-1', -10, -8), pg_temp.ev('today-end', -2, 0), pg_temp.ev('fut-1', 30, 31))) j;
select pg_temp.ok((select (j->>'inserted')::int = 2 and (j->>'skipped_past')::int = 1 from pg_temp.r6), 'fechas límite: un evento que termina antes de hoy se omite; uno que termina hoy se conserva');
select pg_temp.ok((select count(*) = 0 from public.hostal_ical_events where calendar_id = pg_temp.id('b2') and uid = 'past-1'), 'el evento pasado no entra al libro');
-- el evento que termina hoy sigue vigente; uno ya terminado ayer no se cancela aunque desaparezca
update public.hostal_ical_events set start_date = pg_temp.d(-5), end_date = pg_temp.d(-3) where calendar_id = pg_temp.id('b2') and uid = 'today-end';
select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('fut-1', 30, 31)));
select pg_temp.ok((select state = 'active' from public.hostal_ical_events where calendar_id = pg_temp.id('b2') and uid = 'today-end'), 'un bloqueo ya terminado (historia) no se cancela al desaparecer del feed');

-- ── Feed vacío: protección de 3 vacíos consecutivos ──
create table pg_temp.r7 as select pg_temp.apply('b1', '[]'::jsonb) j;
select pg_temp.ok((select (j->>'held_empty_feed')::boolean and (j->>'cancelled')::int = 0 from pg_temp.r7), 'feed vacío (1.º): se retiene, no cancela nada');
select pg_temp.ok((select count(*) = 2 from public.hostal_reservations where source = 'ical:booking' and room_id = 1 and status = 'blocked'), 'feed vacío (1.º): las ocupaciones siguen bloqueadas');
select pg_temp.ok((select last_status = 'held' and last_error like 'Feed vacío%' from public.hostal_ical_calendars where id = pg_temp.id('b1')), 'feed vacío: queda registrado como «held» con el aviso');
select pg_temp.ok((select (pg_temp.apply('b1', '[]'))->>'held_empty_feed' = 'true'), 'feed vacío (2.º): se retiene de nuevo');
select pg_temp.ok((select count(*) = 2 from public.hostal_reservations where source = 'ical:booking' and room_id = 1 and status = 'blocked'), 'feed vacío (2.º): siguen bloqueadas');
create table pg_temp.r7c as select pg_temp.apply('b1', '[]'::jsonb) j;
select pg_temp.ok((select (j->>'cancelled')::int = 2 and not (j->>'held_empty_feed')::boolean from pg_temp.r7c), 'feed vacío (3.º consecutivo): se acepta y se cancelan las 2 ocupaciones');
-- Un feed con eventos reinicia la racha
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23)));
select pg_temp.ok((select empty_feed_streak = 0 from public.hostal_ical_calendars where id = pg_temp.id('b1')), 'un feed con eventos reinicia la racha de vacíos');
select pg_temp.apply('b1', '[]');
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23)));
select pg_temp.ok((select count(*) = 2 from public.hostal_reservations where source = 'ical:booking' and room_id = 1 and status = 'blocked'), 'un vacío aislado seguido de feed normal no pierde ocupación');

-- ── Cambios hechos por el personal: la sincronización no los pisa ──
update public.hostal_reservations set status = 'confirmed' where id = (select (r).id from (select pg_temp.res('b1', 'bk-2') r) q);   -- el personal la convierte en reserva real
create table pg_temp.r8 as select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14))) j;   -- bk-2 desaparece del feed
select pg_temp.ok((select (j->>'cancelled')::int = 0 from pg_temp.r8), 'una reserva que el personal confirmó no se cancela por desaparecer del feed');
select pg_temp.ok((select (r).status = 'confirmed' from (select pg_temp.res('b1', 'bk-2') r) q), 'la reserva editada por el personal conserva su estado');
update public.hostal_reservations set status = 'cancelled' where id = (select (r).id from (select pg_temp.res('b1', 'bk-1') r) q);   -- el personal libera a mano
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14)));
select pg_temp.ok((select (r).status = 'cancelled' from (select pg_temp.res('b1', 'bk-1') r) q), 'una liberación manual no se revierte mientras el evento sigue igual en el feed');
update public.hostal_reservations set status = 'blocked' where id = (select (r).id from (select pg_temp.res('b1', 'bk-1') r) q);
update public.hostal_reservations set status = 'confirmed' where id = (select (r).id from (select pg_temp.res('b1', 'bk-2') r) q);

-- ── Conflictos ──
create table pg_temp.nconf as select count(*) n from public.hostal_ical_conflicts();
insert into public.hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type)
values ('CONF-1', 'confirmed', 'manual', pg_temp.d(12), pg_temp.d(15), 3, 2, 0, 1, 1, 'INTERNAL'),   -- se cruza con bk-1 (10→14)
       ('ADYA-1', 'confirmed', 'manual', pg_temp.d(14), pg_temp.d(16), 2, 2, 0, 1, 1, 'INTERNAL'),   -- entra el día de salida de bk-1: NO es conflicto
       ('CANC-1', 'cancelled', 'manual', pg_temp.d(10), pg_temp.d(14), 4, 2, 0, 1, 1, 'INTERNAL'),   -- cancelada: no cuenta
       ('OUT-1',  'checked_out', 'manual', pg_temp.d(10), pg_temp.d(14), 4, 2, 0, 1, 1, 'INTERNAL'), -- ya salió: no cuenta
       ('OTRA-1', 'confirmed', 'manual', pg_temp.d(10), pg_temp.d(14), 4, 2, 0, 3, 1, 'INTERNAL');   -- otra habitación: no cuenta
insert into public.hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, hold_expires_at)
values ('HOLDV-1', 'pending', 'web', pg_temp.d(10), pg_temp.d(14), 4, 2, 0, 1, 0, 'INTERNAL', now() - interval '1 hour'),   -- hold vencido: no cuenta
       ('HOLDV-2', 'pending', 'web', pg_temp.d(20), pg_temp.d(22), 2, 2, 0, 1, 0, 'INTERNAL', now() + interval '1 hour');  -- hold vigente: SÍ cuenta (cruza bk-2 20→23, pero bk-2 está 'confirmed' ahora)
update public.hostal_reservations set status = 'blocked' where id = (select (r).id from (select pg_temp.res('b1', 'bk-2') r) q);
select pg_temp.ok((select count(*) from public.hostal_ical_conflicts() where other_code = 'CONF-1' and kind = 'ical_vs_reserva' and room_id = 1) = 1, 'conflicto: una reserva propia que se cruza con un bloqueo importado se detecta');
select pg_temp.ok(not exists (select 1 from public.hostal_ical_conflicts() where other_code in ('ADYA-1', 'CANC-1', 'OUT-1', 'OTRA-1', 'HOLDV-1')), 'sin falso conflicto: día de salida, cancelada, checked_out, otra habitación, hold vencido');
select pg_temp.ok((select count(*) from public.hostal_ical_conflicts() where other_code = 'HOLDV-2') = 1, 'un hold web vigente que se cruza SÍ es conflicto');
-- sincronización devuelve el recuento de conflictos de la habitación
select pg_temp.ok((select (pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23)))->>'conflicts')::int) = 2, 'la sincronización informa el número de conflictos de la habitación');
-- Doble reserva entre canales (Booking vs Airbnb en la misma habitación): un solo par
create table pg_temp.r9 as select pg_temp.apply('a1', jsonb_build_array(pg_temp.ev('ab-1', 11, 13))) j;
select pg_temp.ok((select (j->>'inserted')::int = 1 from pg_temp.r9) and (select count(*) = 1 from public.hostal_ical_conflicts() where kind = 'ical_vs_ical' and room_id = 1), 'conflicto Booking vs Airbnb en la misma habitación: se detecta una sola vez');
select pg_temp.ok((select count(*) = 1 from public.hostal_ical_conflicts() where kind = 'ical_vs_ical' and block_channel in ('booking', 'airbnb') and other_source like 'ical:%'), 'el par ical-ical expone canal y origen, sin datos personales');
-- el mismo uid en otro calendario no choca
select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('bk-1', 40, 41)));
select pg_temp.ok((select count(*) = 2 from public.hostal_ical_events where uid = 'bk-1'), 'el mismo uid en calendarios distintos es independiente');
-- tras limpiar los conflictos de prueba
delete from public.hostal_reservations where code in ('CONF-1', 'ADYA-1', 'CANC-1', 'OUT-1', 'OTRA-1', 'HOLDV-1', 'HOLDV-2');

-- ── Feeds inválidos: nada se aplica (transaccional) ──
create table pg_temp.n1 as select pg_temp.nres() n, (select count(*) from public.hostal_ical_events) e;
select pg_temp.fails($$select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('x-ok', 50, 52), pg_temp.ev('x-ok', 53, 55)))$$, 'uid duplicado', 'uid duplicado en el feed → rechazado completo');
select pg_temp.fails($$select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('y-ok', 50, 52), pg_temp.ev('y-mal', 55, 55)))$$, 'fechas inválidas', 'evento con end = start → rechazado completo');
select pg_temp.fails($$select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('z-ok', 50, 52), pg_temp.ev('z-mal', 55, 53)))$$, 'fechas inválidas', 'evento con end < start → rechazado completo');
select pg_temp.fails($$select pg_temp.apply('b2', jsonb_build_array(pg_temp.ev('w-ok', 50, 52), jsonb_build_object('uid', '', 'start_date', pg_temp.d(5), 'end_date', pg_temp.d(6))))$$, 'uid vacío', 'uid vacío → rechazado completo');
select pg_temp.fails($$select pg_temp.apply('b2', '{"a":1}'::jsonb)$$, 'EVENTOS_INVALIDOS', 'feed que no es un arreglo → rechazado');
select pg_temp.fails($$select public.hostal_ical_apply_feed('00000000-0000-4000-8000-0000000000ff', '[]')$$, 'CALENDARIO_INEXISTENTE', 'calendario inexistente → rechazado');
select pg_temp.ok((select pg_temp.nres() = n and (select count(*) from public.hostal_ical_events) = e from pg_temp.n1), 'los feeds inválidos no dejaron NINGUNA fila (atomicidad)');

-- ── Fallo de descarga/validación: no libera ocupaciones ──
create table pg_temp.n2 as select count(*) n from public.hostal_reservations where source = 'ical:booking' and status = 'blocked';
select public.hostal_ical_record_failure(pg_temp.id('b1'), 'HTTP 503', 'cron');
select public.hostal_ical_record_failure(pg_temp.id('b1'), 'tiempo de espera agotado');
select pg_temp.ok((select last_status = 'error' and consecutive_failures = 2 and last_error = 'tiempo de espera agotado' from public.hostal_ical_calendars where id = pg_temp.id('b1')), 'un fallo registra estado error, contador y mensaje');
select pg_temp.ok((select count(*) = (select n from pg_temp.n2) from public.hostal_reservations where source = 'ical:booking' and status = 'blocked'), 'un fallo de descarga NO libera ninguna ocupación existente');
select pg_temp.ok((select count(*) = 2 from public.hostal_ical_sync_log where calendar_id = pg_temp.id('b1') and status = 'error'), 'los fallos quedan en el historial');
select pg_temp.apply('b1', jsonb_build_array(pg_temp.ev('bk-1', 10, 14), pg_temp.ev('bk-2', 20, 23)));
select pg_temp.ok((select last_status = 'ok' and consecutive_failures = 0 and last_error is null from public.hostal_ical_calendars where id = pg_temp.id('b1')), 'una sincronización exitosa limpia el error y el contador de fallos');
select pg_temp.fails($$select public.hostal_ical_record_failure('00000000-0000-4000-8000-0000000000ff', 'x')$$, 'CALENDARIO_INEXISTENTE', 'registrar fallo de un calendario inexistente → rechazado');

-- ── Exportación ──
create table pg_temp.tok as select k, id, (select export_token from public.hostal_ical_calendars c where c.id = pg_temp.cal.id) t from pg_temp.cal;
select pg_temp.ok((public.hostal_ical_export_events('no-es-un-token'))->>'found' = 'false', 'exportación: token con formato inválido → no encontrado');
select pg_temp.ok((public.hostal_ical_export_events(repeat('a', 64)))->>'found' = 'false', 'exportación: token inexistente → no encontrado');
select pg_temp.ok((public.hostal_ical_export_events(null))->>'found' = 'false', 'exportación: token nulo → no encontrado');
update public.hostal_ical_calendars set is_active = false where id = pg_temp.id('a1');
select pg_temp.ok((public.hostal_ical_export_events((select t from pg_temp.tok where k = 'a1')))->>'active' = 'false' and jsonb_array_length((public.hostal_ical_export_events((select t from pg_temp.tok where k = 'a1')))->'events') = 0, 'exportación: calendario inactivo → sin eventos');
update public.hostal_ical_calendars set is_active = true where id = pg_temp.id('a1');
insert into public.hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name, notes, hold_expires_at)
values ('EXP-1', 'confirmed', 'manual', pg_temp.d(60), pg_temp.d(63), 3, 2, 0, 1, 90000, 'INTERNAL', 'Nombre Privado Ficticio', 'nota privada ficticia 555-0100', null),
       ('EXP-2', 'cancelled', 'manual', pg_temp.d(65), pg_temp.d(66), 1, 2, 0, 1, 1, 'INTERNAL', 'Otro Nombre', null, null),
       ('EXP-3', 'pending', 'web', pg_temp.d(70), pg_temp.d(72), 2, 2, 0, 1, 0, 'INTERNAL', 'Solicitud Web', null, now() + interval '2 hours'),
       ('EXP-4', 'pending', 'web', pg_temp.d(75), pg_temp.d(77), 2, 2, 0, 1, 0, 'INTERNAL', 'Hold Vencido', null, now() - interval '2 hours'),
       ('EXP-5', 'confirmed', 'manual', pg_temp.d(80), pg_temp.d(82), 2, 2, 0, 2, 1, 'INTERNAL', 'Otra Habitación', null, null),
       ('EXP-6', 'confirmed', 'manual', pg_temp.d(-9), pg_temp.d(-7), 2, 2, 0, 1, 1, 'INTERNAL', 'Ya pasó', null, null),
       ('EXP-7', 'blocked', 'manual', pg_temp.d(85), pg_temp.d(86), 1, 1, 0, 1, 0, 'INTERNAL', null, 'bloqueo manual', null),
       ('EXP-8', 'checked_in', 'manual', pg_temp.d(-1), pg_temp.d(1), 2, 2, 0, 1, 1, 'INTERNAL', 'En casa', null, null);
create table pg_temp.exp_b as select public.hostal_ical_export_events((select t from pg_temp.tok where k = 'b1')) j;   -- Booking de la hab. 1
create table pg_temp.exp_a as select public.hostal_ical_export_events((select t from pg_temp.tok where k = 'a1')) j;   -- Airbnb de la hab. 1
select pg_temp.ok((select (j->>'found')::boolean and (j->>'active')::boolean and (j->>'room_id')::int = 1 from pg_temp.exp_b), 'exportación: calendario activo encontrado, de la habitación 1');
select pg_temp.ok((select count(*) = 1 from pg_temp.exp_b, jsonb_array_elements(j->'events') e where e->>'id' = (select id::text from public.hostal_reservations where code = 'EXP-1')), 'exportación: incluye la reserva confirmada propia');
select pg_temp.ok((select count(*) = 0 from pg_temp.exp_b, jsonb_array_elements(j->'events') e where e->>'id' in (select id::text from public.hostal_reservations where code in ('EXP-2', 'EXP-4', 'EXP-5', 'EXP-6'))), 'exportación: excluye canceladas, holds vencidos, otras habitaciones y estadías pasadas');
select pg_temp.ok((select count(*) = 3 from pg_temp.exp_b, jsonb_array_elements(j->'events') e where e->>'id' in (select id::text from public.hostal_reservations where code in ('EXP-3', 'EXP-7', 'EXP-8'))), 'exportación: incluye hold web vigente, bloqueo manual y estadía en curso');
select pg_temp.ok((select count(*) = 0 from pg_temp.exp_b, jsonb_array_elements(j->'events') e where e->>'id' in (select r.id::text from public.hostal_reservations r where r.source = 'ical:booking')), 'ciclo evitado: Booking NO recibe de vuelta sus propios bloqueos');
select pg_temp.ok((select count(*) >= 1 from pg_temp.exp_b, jsonb_array_elements(j->'events') e where e->>'id' in (select r.id::text from public.hostal_reservations r where r.source = 'ical:airbnb' and r.status = 'blocked')), 'propagación: Booking SÍ recibe los bloqueos que vinieron de Airbnb');
select pg_temp.ok((select count(*) >= 2 from pg_temp.exp_a, jsonb_array_elements(j->'events') e where e->>'id' in (select r.id::text from public.hostal_reservations r where r.source = 'ical:booking' and r.status = 'blocked')) and not exists (select 1 from pg_temp.exp_a, jsonb_array_elements(j->'events') e where e->>'id' in (select r.id::text from public.hostal_reservations r where r.source = 'ical:airbnb')), 'propagación: Airbnb recibe los de Booking y nunca los suyos');
select pg_temp.ok((select not exists (select 1 from pg_temp.exp_b, jsonb_array_elements(j->'events') e, jsonb_object_keys(e) k where k not in ('id', 'check_in', 'check_out'))), 'privacidad: cada evento exportable solo trae id y fechas');
select pg_temp.ok((select j::text !~* '(privad|ficticio|555|Nombre|Solicitud|En casa|Otra)' from pg_temp.exp_b), 'privacidad: el resultado no contiene nombres, notas ni teléfonos');

-- ── Privilegios y RLS ──
select pg_temp.ok((select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('hostal_ical_calendars', 'hostal_ical_events', 'hostal_ical_sync_log')), 'las 3 tablas tienen RLS activo');
select pg_temp.ok((select count(*) = 0 from pg_policies where tablename like 'hostal_ical_%'), 'sin políticas (solo service_role, que omite RLS)');
select pg_temp.ok((select not has_table_privilege(r, t, p) from unnest(array['anon', 'authenticated']) r, unnest(array['public.hostal_ical_calendars', 'public.hostal_ical_events', 'public.hostal_ical_sync_log']) t, unnest(array['select', 'insert', 'update', 'delete']) p limit 1), 'anon/authenticated sin privilegios de tabla (muestra)');
select pg_temp.ok((select count(*) = 0 from unnest(array['anon', 'authenticated']) r, unnest(array['public.hostal_ical_calendars', 'public.hostal_ical_events', 'public.hostal_ical_sync_log']) t, unnest(array['select', 'insert', 'update', 'delete']) p where has_table_privilege(r, t, p)), 'anon/authenticated sin NINGÚN privilegio sobre las 3 tablas');
select pg_temp.ok((select count(*) = 0 from pg_proc p, unnest(array['anon', 'authenticated']) r where p.proname like 'hostal_ical_%' and has_function_privilege(r, p.oid, 'execute')), 'ninguna de las 5 funciones es ejecutable por anon ni authenticated');
select pg_temp.ok((select count(*) = 0 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.proname like 'hostal_ical_%' and a.grantee = 0 and a.privilege_type = 'EXECUTE'), 'ninguna de las 5 funciones es ejecutable por PUBLIC');
select pg_temp.ok((select count(*) = 5 and bool_and(has_function_privilege('service_role', p.oid, 'execute')) and bool_and(p.prosecdef) and bool_and(p.proconfig::text like '%search_path=pg_catalog, public%') from pg_proc p where p.proname like 'hostal_ical_%'), 'las 5 funciones: service_role ejecuta, SECURITY DEFINER y search_path fijo');
select pg_temp.ok((select count(*) = 3 from public.hostal_reservations where code like 'PROPIA-%' and status = 'confirmed' and source = 'manual' and notes like 'reserva propia ficticia%' and total_price = 50000), 'la sincronización no tocó las reservas propias (estado, notas, importe)');

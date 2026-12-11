-- LB-37 — pruebas SECUENCIALES de hostal_move_reservation (base aislada, datos ficticios) junto con LB-35 aplicado.
-- La concurrencia, el alcance, los privilegios y el rollback los orquesta tests/db/run-lb37.mjs. Un FALLO lanza excepción (ON_ERROR_STOP=1).
create or replace function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$ begin if c then raise notice 'ok - %', m; else raise exception 'FALLO - %', m; end if; end $$;
create or replace function pg_temp.d(n int) returns date language sql as $$ select ((now() at time zone 'America/Punta_Arenas')::date + n) $$;
-- Mueve y devuelve el jsonb del resultado.
create or replace function pg_temp.mv(p_id bigint, p_to bigint, p_note text default 'Traslado de habitación: A → B por Ficticio') returns jsonb language sql as $$
  select public.hostal_move_reservation(p_id, p_to, null, null, null, p_note) $$;
create or replace function pg_temp.err(j jsonb) returns text language sql as $$ select case when (j->>'ok')::boolean then 'ok' else j->>'error' end $$;
create or replace function pg_temp.rsv(p_code text, p_room bigint, p_in int, p_out int, p_status text default 'confirmed', p_source text default 'manual',
    p_adults int default 2, p_children int default 0, p_notes text default null, p_hold timestamptz default null, p_ful text default 'INTERNAL') returns bigint language sql as $$
  insert into public.hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes, hold_expires_at, guest_name)
  values (p_code, p_status, p_source, pg_temp.d(p_in), pg_temp.d(p_out), p_out - p_in, p_adults, p_children, p_room, 120000, p_ful, p_notes, p_hold, 'Huésped Ficticio ' || p_code) returning id $$;
create or replace function pg_temp.room(p_id bigint) returns bigint language sql as $$ select room_id from public.hostal_reservations where id = p_id $$;
-- Huella de TODO lo que el traslado no debe tocar.
create or replace function pg_temp.fp(p_id bigint) returns text language sql as $$
  select md5((to_jsonb(r) - 'room_id' - 'notes' - 'updated_at')::text) from public.hostal_reservations r where id = p_id $$;

-- Habitaciones extra ficticias: archivada (columna), archivada (estado), mantenimiento, fuera de servicio, capacidad 1.
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order, is_archived) values
  ('A1','Hab Archivada Col','doble','disponible',2,1,50,true), ('A2','Hab Archivada Est','doble','archivada',2,1,51,false),
  ('M1','Hab Mantenimiento','doble','mantenimiento',2,1,52,false), ('F1','Hab Fuera Serv','doble','fuera_servicio',2,1,53,false),
  ('C1','Hab Capacidad 1','doble','disponible',1,0,54,false);
create table pg_temp.rm as select code, id from public.hostal_rooms;
create or replace function pg_temp.rid(c text) returns bigint language sql as $$ select id from pg_temp.rm where code = c $$;

-- ── Traslado válido ──
insert into public.hostal_guests (full_name) values ('Huésped Traslado');
create table pg_temp.ctx as select pg_temp.rsv('T1', 1, 10, 13, 'confirmed', 'web', 2, 0, 'Nota previa [Pago: efectivo]') id;
create table pg_temp.fp0 as select pg_temp.fp(id) h from pg_temp.ctx;
create table pg_temp.r1 as select pg_temp.mv((select id from pg_temp.ctx), 2) j;
select pg_temp.ok((select (j->>'ok')::boolean and (j->>'from_room_id')::int = 1 and (j->>'to_room_id')::int = 2 from pg_temp.r1), 'traslado válido: ok, de habitación 1 a 2');
select pg_temp.ok(pg_temp.room((select id from pg_temp.ctx)) = 2, 'traslado válido: room_id cambió');
select pg_temp.ok(pg_temp.fp((select id from pg_temp.ctx)) = (select h from pg_temp.fp0), 'traslado válido: fechas, tarifa, huésped, empresa, estado, pagos, documentos y servicios (todas las demás columnas) intactos');
select pg_temp.ok((select notes = E'Nota previa [Pago: efectivo]\nTraslado de habitación: A → B por Ficticio' from public.hostal_reservations where id = (select id from pg_temp.ctx)), 'traslado válido: la nota previa se conserva y se agrega la línea de auditoría');
select pg_temp.ok(not exists (select 1 from public.hostal_free_rooms(pg_temp.d(10), pg_temp.d(13)) where id = 2) and exists (select 1 from public.hostal_free_rooms(pg_temp.d(10), pg_temp.d(13)) where id = 1), 'disponibilidad pública: la habitación origen queda libre y la destino ocupada');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 1)) = 'ok' and pg_temp.room((select id from pg_temp.ctx)) = 1, 'ida y vuelta: puede volver a la habitación original');

-- ── Ocupación: solapamiento por cualquier día; el día de salida queda libre ──
create table pg_temp.o as select pg_temp.rsv('OC1', 2, 12, 15) id;
create table pg_temp.r2 as select pg_temp.mv((select id from pg_temp.ctx), 2) j;
select pg_temp.ok((select j->>'error' = 'habitacion_ocupada' and j->'conflicts'->0->>'code' = 'OC1' from pg_temp.r2) and pg_temp.room((select id from pg_temp.ctx)) = 1, 'ocupada por una reserva manual en un día de la estadía: rechazado, con el conflicto, sin escribir');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 3)) = 'ok', 'otra habitación libre: se traslada');
select pg_temp.mv((select id from pg_temp.ctx), 1);
update public.hostal_reservations set check_in = pg_temp.d(13), check_out = pg_temp.d(15) where id = (select id from pg_temp.o);
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 2)) = 'ok', 'reserva contigua (entra el día de salida): NO es conflicto');
select pg_temp.mv((select id from pg_temp.ctx), 1);
update public.hostal_reservations set check_in = pg_temp.d(7), check_out = pg_temp.d(10) where id = (select id from pg_temp.o);
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 2)) = 'ok', 'reserva contigua (sale el día de entrada): NO es conflicto');
select pg_temp.mv((select id from pg_temp.ctx), 1);

-- estados que no ocupan
create table pg_temp.o2 as select pg_temp.rsv('OC2', 3, 10, 13, 'cancelled') a, pg_temp.rsv('OC3', 3, 10, 13, 'rechazada') b, pg_temp.rsv('OC4', 3, 10, 13, 'checked_out') c,
    pg_temp.rsv('OC5', 3, 10, 13, 'salida') d, pg_temp.rsv('OC6', 3, 10, 13, 'cancelada') e, pg_temp.rsv('OC7', 3, 10, 13, 'pending', 'web', 2, 0, null, now() - interval '1 hour') f;
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 3)) = 'ok', 'canceladas, rechazadas, check-out, salida y solicitud web con hold VENCIDO no bloquean el destino');
select pg_temp.mv((select id from pg_temp.ctx), 1);
create table pg_temp.o3 as select pg_temp.rsv('OC8', 3, 11, 12, 'pending', 'web', 2, 0, null, now() + interval '1 hour') id;
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 3)) = 'habitacion_ocupada', 'solicitud web pendiente con hold VIGENTE sí bloquea el destino');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.o3), 6)) = 'ok', 'una solicitud web pendiente (hold vigente) se puede trasladar');

-- ── Bloqueos iCal (LB-35) y reservas externas ──
create table pg_temp.cal (k text primary key, id uuid);
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url, is_active) values (4, 'booking', 'https://ical.example.invalid/b4', true) returning id) insert into pg_temp.cal select 'b4', id from x;
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url, is_active) values (4, 'airbnb', 'https://ical.example.invalid/a4', true) returning id) insert into pg_temp.cal select 'a4', id from x;
select public.hostal_ical_apply_feed((select id from pg_temp.cal where k = 'b4'), jsonb_build_array(jsonb_build_object('uid','bk-x','start_date',pg_temp.d(10),'end_date',pg_temp.d(12))));
select pg_temp.ok((select count(*) = 1 from public.hostal_reservations where room_id = 4 and source = 'ical:booking' and status = 'blocked'), 'preparación: bloqueo de Booking importado en la habitación 4');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ctx), 4)) = 'habitacion_ocupada', 'un bloqueo iCal impide asignar esa habitación a una reserva (traslado rechazado)');
select pg_temp.ok((select pg_temp.mv((select id from pg_temp.ctx), 4)->'conflicts'->0->>'status' = 'blocked'), 'el conflicto informado es el bloqueo (status blocked)');
create table pg_temp.ic as select id from public.hostal_reservations where room_id = 4 and source = 'ical:booking';
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ic), 5)) = 'imported_channel' and pg_temp.room((select id from pg_temp.ic)) = 4, 'una reserva importada de un canal (ical:booking) NO se traslada');
-- LB-37B: un origen de canal solo lo crea la importación iCal (que marca su transacción); el fixture reproduce esa marca.
select set_config('hostal.ical_import', 'on', false);
create table pg_temp.ic2 as select pg_temp.rsv('ICMAN', 4, 30, 32, 'confirmed', 'ical:airbnb') id;
select set_config('hostal.ical_import', 'off', false);
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ic2), 5)) = 'imported_channel', 'una reserva de origen iCal que el personal confirmó a mano tampoco se traslada (source sigue siendo ical)');
create table pg_temp.ic3 as select pg_temp.rsv('ICLNK', 4, 40, 42, 'confirmed', 'manual') id;
insert into public.hostal_ical_events (calendar_id, uid, start_date, end_date, reservation_id) select id, 'vinculado-1', pg_temp.d(40), pg_temp.d(42), (select id from pg_temp.ic3) from pg_temp.cal where k = 'a4';
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.ic3), 5)) = 'imported_channel', 'una reserva vinculada a un evento externo en el libro (hostal_ical_events) NO se traslada aunque su source sea manual');
select pg_temp.ok(pg_temp.err(pg_temp.mv(pg_temp.rsv('BLK', 5, 50, 52, 'blocked', 'manual'), 6)) = 'reservation_not_movable', 'un bloqueo manual (status blocked) no se traslada');
select pg_temp.ok(pg_temp.err(pg_temp.mv(pg_temp.rsv('EXT', null, 50, 52, 'confirmed', 'manual', 2, 0, null, null, 'EXTERNAL'), 6)) = 'external', 'una derivación externa (sin habitación) no se traslada');
select pg_temp.ok(pg_temp.err(pg_temp.mv(pg_temp.rsv('CAN', 5, 50, 52, 'cancelled'), 6)) = 'reservation_not_movable'
    and pg_temp.err(pg_temp.mv(pg_temp.rsv('OUT', 5, 50, 52, 'checked_out'), 6)) = 'reservation_not_movable'
    and pg_temp.err(pg_temp.mv(pg_temp.rsv('REJ', 5, 50, 52, 'rechazada'), 6)) = 'reservation_not_movable', 'canceladas, finalizadas y rechazadas no se trasladan');
select pg_temp.ok(pg_temp.err(pg_temp.mv(pg_temp.rsv('CIN', 5, 60, 62, 'checked_in'), 6)) = 'ok', 'una estadía en curso (checked_in) sí se puede trasladar');

-- ── Destinos inválidos ──
create table pg_temp.v as select pg_temp.rsv('V1', 1, 70, 72, 'confirmed', 'manual', 2, 0) id;
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), pg_temp.rid('A1'))) = 'room_archived', 'destino archivado (is_archived = true, estado «disponible»): rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), pg_temp.rid('A2'))) = 'room_archived', 'destino con estado «archivada»: rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), pg_temp.rid('M1'))) = 'room_out_of_service' and pg_temp.err(pg_temp.mv((select id from pg_temp.v), pg_temp.rid('F1'))) = 'room_out_of_service', 'destino en mantenimiento o fuera de servicio: rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), pg_temp.rid('C1'))) = 'capacity', 'capacidad insuficiente (2 personas en capacidad 1): rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), 1)) = 'same_room', 'misma habitación: rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.v), 99999)) = 'room_not_found', 'habitación inexistente: rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv(99999999, 1)) = 'not_found', 'reserva inexistente: rechazado');
create table pg_temp.cap as select pg_temp.rsv('CAP', 1, 80, 82, 'confirmed', 'manual', 2, 2) id;
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.cap), 2)) = 'capacity', 'adultos + niños (2+2=4) cuentan contra la capacidad total (2+1=3): rechazado');
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.cap), 5)) = 'ok', '4 personas caben en capacidad total 5: permitido');
create table pg_temp.small as select pg_temp.rsv('SMALL', 1, 90, 92, 'confirmed', 'manual', 1, 0) id;
create table pg_temp.fp1 as select pg_temp.fp(id) h from pg_temp.small;
select pg_temp.ok(pg_temp.err(pg_temp.mv((select id from pg_temp.small), 5)) = 'ok' and pg_temp.fp((select id from pg_temp.small)) = (select h from pg_temp.fp1), 'ocupación menor en habitación mayor: permitido y la tarifa/datos acordados no cambian');

-- ── Estado esperado (lo que el usuario vio) ──
create table pg_temp.e as select pg_temp.rsv('EXP', 1, 100, 103) id;
select pg_temp.ok(public.hostal_move_reservation((select id from pg_temp.e), 2, 2, pg_temp.d(100), pg_temp.d(103), 'n')->>'error' = 'reserva_modificada', 'esperado: otra habitación -> reserva_modificada');
select pg_temp.ok(public.hostal_move_reservation((select id from pg_temp.e), 2, 1, pg_temp.d(100), pg_temp.d(104), 'n')->>'error' = 'reserva_modificada', 'esperado: otras fechas -> reserva_modificada');
select pg_temp.ok(pg_temp.room((select id from pg_temp.e)) = 1, 'esperado: ninguno de los dos rechazos escribió');
select pg_temp.ok((public.hostal_move_reservation((select id from pg_temp.e), 2, 1, pg_temp.d(100), pg_temp.d(103), 'n')->>'ok')::boolean, 'esperado coincidente: se traslada');

-- ── Notas ──
create table pg_temp.n as select pg_temp.rsv('NN', 1, 110, 112) id, pg_temp.rsv('NB', 5, 110, 112, 'confirmed', 'manual', 2, 0, '   ') idb, pg_temp.rsv('NT', 6, 110, 112, 'confirmed', 'manual', 2, 0, E'Linea 1  \n\n') idt;
select pg_temp.mv((select id from pg_temp.n), 2, 'NOTA'); select pg_temp.mv((select idb from pg_temp.n), 3, 'NOTA'); select pg_temp.mv((select idt from pg_temp.n), 4, 'NOTA');
select pg_temp.ok((select notes = 'NOTA' from public.hostal_reservations where id = (select id from pg_temp.n)) and (select notes = 'NOTA' from public.hostal_reservations where id = (select idb from pg_temp.n)), 'notas vacías o en blanco: queda solo la línea de traslado');
select pg_temp.ok((select notes = E'Linea 1\nNOTA' from public.hostal_reservations where id = (select idt from pg_temp.n)), 'notas con espacios/saltos finales: se normalizan igual que appendNote()');

-- ── Exportación iCal refleja los traslados internos ──
create table pg_temp.ex as select pg_temp.rsv('EXPORT', 1, 200, 203) id;
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url, is_active) values (1, 'booking', 'https://ical.example.invalid/b1', true) returning id, export_token) insert into pg_temp.cal select 'b1', id from x;
with x as (insert into public.hostal_ical_calendars (room_id, channel, import_url, is_active) values (2, 'airbnb', 'https://ical.example.invalid/a2', true) returning id, export_token) insert into pg_temp.cal select 'a2', id from x;
create or replace function pg_temp.exp_has(k text, rid bigint) returns boolean language sql as $$
  select exists (select 1 from jsonb_array_elements(public.hostal_ical_export_events((select export_token from public.hostal_ical_calendars where id = (select id from pg_temp.cal where k = $1)))->'events') e where (e->>'id')::bigint = $2) $$;
select pg_temp.ok(pg_temp.exp_has('b1', (select id from pg_temp.ex)) and not pg_temp.exp_has('a2', (select id from pg_temp.ex)), 'exportación: la reserva aparece solo en el calendario de su habitación (1)');
select pg_temp.mv((select id from pg_temp.ex), 2);
select pg_temp.ok(not pg_temp.exp_has('b1', (select id from pg_temp.ex)) and pg_temp.exp_has('a2', (select id from pg_temp.ex)), 'exportación tras el traslado: sale del calendario de la habitación 1 y entra al de la 2 (se libera en un canal y se bloquea en el otro)');
select pg_temp.ok(not exists (select 1 from jsonb_array_elements(public.hostal_ical_export_events((select export_token from public.hostal_ical_calendars where id = (select id from pg_temp.cal where k = 'a2')))->'events') e where e::text ~* 'Ficticio|Nota|notes|guest'), 'exportación: no contiene datos personales ni notas');
select pg_temp.ok(not pg_temp.exp_has('b4', (select id from pg_temp.ic)), 'exportación: el bloqueo importado de un canal no se reexporta al mismo canal (sin ciclo)');
select pg_temp.ok(pg_temp.exp_has('a4', (select id from pg_temp.ic)), 'exportación: el bloqueo de Booking sí se propaga al calendario de Airbnb de esa habitación');

-- ── Privilegios ──
select pg_temp.ok(not has_function_privilege('anon', 'public.hostal_move_reservation(bigint,bigint,bigint,date,date,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.hostal_move_reservation(bigint,bigint,bigint,date,date,text)', 'execute')
    and has_function_privilege('service_role', 'public.hostal_move_reservation(bigint,bigint,bigint,date,date,text)', 'execute'), 'privilegios: anon y authenticated NO pueden ejecutarla; service_role sí');
select pg_temp.ok((select prosecdef and proconfig::text like '%search_path=pg_catalog, public%' from pg_proc where proname = 'hostal_move_reservation'), 'SECURITY DEFINER con search_path fijo');

-- ── Diagnóstico de solapamientos históricos (solo lectura; informa si una restricción EXCLUDE sería viable) ──
select pg_temp.ok((select count(*) >= 0 from (
   select a.id from public.hostal_reservations a join public.hostal_reservations b on b.room_id = a.room_id and b.id > a.id
    where a.fulfillment_type = 'INTERNAL' and b.fulfillment_type = 'INTERNAL'
      and lower(a.status) not in ('cancelled','cancelada','rechazada','checked_out','salida') and lower(b.status) not in ('cancelled','cancelada','rechazada','checked_out','salida')
      and a.check_in < b.check_out and b.check_in < a.check_out) q), 'diagnóstico de solapamientos históricos: la consulta de solo lectura se ejecuta');

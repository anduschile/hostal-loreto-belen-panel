-- Migración 03: conversión transaccional (todo o nada), idempotencia, cuadre exacto, conflictos y trigger de inventario.
\set ON_ERROR_STOP on
create or replace function public.lb_accepted(p_in date, p_out date, p_lines jsonb, p_net int, p_total int) returns bigint language plpgsql as $$
declare q bigint := lb_quote('enviada', null, p_in, p_out, p_lines, p_net, p_total);
begin
  perform public.hostal_quote_issue_link(q, lb_h('c-'||q), lb_h('v-'||q), lb_h('x'), now() + interval '60 days');
  perform public.hostal_quote_record_decision(lb_h('c-'||q), lb_h('v-'||q), 'aceptar');
  return q;
end $$;
create or replace function public.lb_item(p_key text, p_room bigint, p_guest bigint, p_in date, p_out date, p_adults int, p_net numeric, p_total numeric) returns jsonb language sql as $$
  select jsonb_build_object('key',p_key,'room_id',p_room,'guest_id',p_guest,'check_in',p_in,'check_out',p_out,'adults',p_adults,'children',0,'net',p_net,'total',p_total,'label','Cotización ficticia '||p_key,
    'companions', coalesce((select jsonb_agg(jsonb_build_object('name','Acompañante ficticio '||g,'document','')) from generate_series(1, greatest(p_adults - 1, 0)) g), '[]'::jsonb)) $$;
create or replace function public.lb_room(p_code text) returns bigint language sql stable as $$ select id from public.hostal_rooms where code = p_code $$;
create or replace function public.lb_guest(p_doc text) returns bigint language sql stable as $$ select id from public.hostal_guests where document_number = p_doc $$;
create or replace function public.lb_count(p_q bigint) returns bigint language sql stable as $$ select count(*) from public.hostal_reservations where quote_id = p_q $$;
create or replace function public.lb_gen(p_q bigint, p_items jsonb) returns jsonb language sql as $$ select public.hostal_quote_generate_reservations(p_q, p_items, 'pending', 'user-2') $$;
create or replace function public.lb_d(p int) returns date language sql stable as $$ select current_date + p $$;

select lb_set('qc', lb_accepted(lb_d(30), lb_d(33), '[{"occupancy":"doble","rooms":2,"nights":3}]', 100000, 119000));
select lb_set('qe', lb_quote('enviada'));
set role service_role;

-- ---- No convertible --------------------------------------------------------------------------------------------------
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('q_legacy'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('101'), lb_guest('FICT-001'), lb_d(30), lb_d(33), 2, 100000, 119000)))) like 'P0001:NO_CONVERTIBLE%', 'cotización antigua (sin origen) NO se convierte retroactivamente');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qe'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('101'), lb_guest('FICT-001'), lb_d(30), lb_d(33), 2, 100000, 119000)))) like 'P0001:NO_CONVERTIBLE%', 'una cotización solo enviada no se convierte');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), '[]')) like 'P0001:PLAN_VACIO%', 'plan vacío rechazado');

-- ---- Validaciones: cada rechazo deja CERO reservas --------------------------------------------------------------------
reset role;
create or replace function public.lb_two(p_net1 numeric, p_tot1 numeric, p_net2 numeric, p_tot2 numeric, p_room2 text default '102', p_guest2 text default 'FICT-002', p_adults2 int default 2, p_in2 date default null, p_out2 date default null, p_key2 text default 'L0-R1-S0') returns jsonb language sql as $$
  select jsonb_build_array(lb_item('L0-R0-S0', lb_room('101'), lb_guest('FICT-001'), lb_d(30), lb_d(33), 2, p_net1, p_tot1),
                           lb_item(p_key2, lb_room(p_room2), lb_guest(p_guest2), coalesce(p_in2, lb_d(30)), coalesce(p_out2, lb_d(33)), p_adults2, p_net2, p_tot2)) $$;
set role service_role;
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59501))) like 'P0001:MONTOS_NO_CUADRAN%', 'importes que no cuadran EXACTO con la cotización -> rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('101'), lb_guest('FICT-001'), lb_d(30), lb_d(33), 2, 100000, 119000)))) like 'P0001:NOCHES_NO_CUADRAN%', 'un plan que omite una habitación -> rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-009'))) like 'P0001:HUESPED_INVALIDO%', 'huésped inactivo -> rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','NO-EXISTE'))) like 'P0001:HUESPED_INVALIDO%', 'huésped inexistente -> rechazado (nunca se inventa)');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-002',5))) like 'P0001:%OCUPACION_INVALIDA%' or lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-002',5))) like 'P0001:CAPACIDAD%', 'ocupación mayor a la capacidad -> rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-002',4))) like 'P0001:CAPACIDAD_EXCEDIDA%', '4 adultos en una doble (2+1) -> capacidad excedida');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-002',2,lb_d(29),lb_d(32)))) like 'P0001:FECHAS_FUERA_DE_COTIZACION%', 'fechas fuera de la cotización -> rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'102','FICT-002',2,null,null,'L0-R0-S0'))) like 'P0001:CLAVES_DUPLICADAS%', 'claves duplicadas -> rechazado');
select lb_assert(lb_err(format('select public.hostal_quote_generate_reservations(%s, %L::jsonb, %L)', lb_get('qc'), lb_two(50000,59500,50000,59500), 'checked_in')) like 'P0001:ESTADO_INICIAL_INVALIDO%', 'solo pending/confirmed como estado inicial');
update public.hostal_rooms set status = 'mantenimiento' where code = '103';
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500,'103'))) like 'P0001:HABITACION_INVALIDA%', 'habitación fuera de servicio -> rechazada');
update public.hostal_rooms set status = 'disponible' where code = '103';
select lb_assert(lb_count(lb_get('qc')) = 0 and (select conversion_status from public.hostal_quotes where id = lb_get('qc')) = 'pendiente_asignacion', 'tras todos los rechazos: cero reservas y la conversión sigue pendiente');

-- ---- Fallo A MITAD de la inserción: ninguna reserva parcial -----------------------------------------------------------
select lb_assert(lb_err(format('insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values (%L,%L,%L,%L,1,0,%s,%L)',
  'COT'||lpad((select number::text from public.hostal_quotes where id = lb_get('qc')),4,'0')||'-02','pending',lb_d(200),lb_d(201),lb_room('401'),'INTERNAL')) = '', 'sabotaje: ya existe una reserva con el código del 2.º ítem');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qc'), lb_two(50000,59500,50000,59500))) like '23505:%', 'el 2.º INSERT falla (código duplicado) a mitad de la conversión');
select lb_assert(lb_count(lb_get('qc')) = 0, 'TODO O NADA: la 1.ª reserva ya insertada fue revertida (0 reservas vinculadas)');
select lb_assert((select conversion_status from public.hostal_quotes where id = lb_get('qc')) = 'pendiente_asignacion', '...la conversión sigue pendiente');
select lb_assert((select count(*) from public.hostal_quote_events where quote_id = lb_get('qc') and type = 'conversion_completada') = 0, '...y no hay evento de conversión completada');
delete from public.hostal_reservations where code like 'COT%-02' and quote_id is null;

-- ---- Conversión correcta, cuadre exacto, idempotencia ----------------------------------------------------------------
select lb_set('conv', 0);
select lb_assert((lb_gen(lb_get('qc'), lb_two(50000,59500,50000,59500)))->>'result' = 'generadas', 'conversión de 2 habitaciones generada');
select lb_assert(lb_count(lb_get('qc')) = 2, 'se crearon 2 reservas (una por habitación y tramo)');
select lb_assert((select sum(total_price) from public.hostal_reservations where quote_id = lb_get('qc')) = (select total from public.hostal_quotes where id = lb_get('qc')), 'la suma de total_price = total aceptado EXACTO (119000)');
select lb_assert((select bool_and(status = 'pending' and quote_item_key is not null and source = 'cotizacion' and coalesce(amount_paid,0) = 0 and fulfillment_type = 'INTERNAL') from public.hostal_reservations where quote_id = lb_get('qc')), 'reservas pendientes, vinculadas, sin pago y sin overlap autorizado');
select lb_assert((select count(distinct room_id) from public.hostal_reservations where quote_id = lb_get('qc')) = 2, 'habitaciones distintas');
select lb_assert((select conversion_status from public.hostal_quotes where id = lb_get('qc')) = 'reservas_generadas', 'conversion_status = reservas_generadas');
select lb_assert((select count(*) from public.hostal_quote_events where quote_id = lb_get('qc') and type = 'conversion_completada') = 1, 'un evento conversion_completada con el detalle por reserva');
select lb_assert((select detail->'items'->0 ? 'net' from public.hostal_quote_events where quote_id = lb_get('qc') and type = 'conversion_completada'), '...incluye neto y total por reserva (reconciliación)');
create temp table lb_first as select array_agg(id order by id) ids from public.hostal_reservations where quote_id = lb_get('qc');
select lb_assert((lb_gen(lb_get('qc'), lb_two(50000,59500,50000,59500)))->>'result' = 'ya_generadas', 'conversión repetida: idempotente («ya generadas»)');
select lb_assert(lb_count(lb_get('qc')) = 2 and (select ids from lb_first) = (select array_agg(id order by id) from public.hostal_reservations where quote_id = lb_get('qc')), '...sin crear nada nuevo');
select lb_assert(lb_err(format('insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type,quote_id,quote_item_key) values (%L,%L,%L,%L,1,0,%s,%L,%s,%L)',
  'DUP-1','pending',lb_d(200),lb_d(201),lb_room('401'),'INTERNAL',lb_get('qc'),'L0-R0-S0')) like '23505:%', 'índice único (quote_id, clave): un duplicado es imposible incluso saltándose la RPC');

-- ---- Conflicto en una habitación de un grupo: no se crea ninguna ----------------------------------------------------------
reset role; select lb_set('qk', lb_accepted(lb_d(30), lb_d(33), '[{"occupancy":"doble","rooms":2,"nights":3}]', 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qk'), lb_two(50000,59500,50000,59500,'103') ))->>'result' = 'conflicto', 'la hab. 101 ya está ocupada por la conversión anterior -> conflicto de disponibilidad');
select lb_assert(lb_count(lb_get('qk')) = 0, 'NO se creó ni siquiera la reserva de la habitación 103 que sí estaba libre (grupo completo o nada)');
select lb_assert((select conversion_status from public.hostal_quotes where id = lb_get('qk')) = 'conflicto_disponibilidad', 'conversion_status = conflicto_disponibilidad');
select lb_assert((select count(*) from public.hostal_quote_events where quote_id = lb_get('qk') and type = 'conversion_conflicto') = 1, 'evento conversion_conflicto');
select lb_assert((select detail->'conflicts'->0->>'key' from public.hostal_quote_events where quote_id = lb_get('qk') and type = 'conversion_conflicto') = 'L0-R0-S0', '...identifica la reserva en conflicto');
-- resolver: recepción asigna otra habitación libre y reintenta
select lb_assert((lb_gen(lb_get('qk'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('103'), lb_guest('FICT-001'), lb_d(30), lb_d(33), 2, 50000, 59500), lb_item('L0-R1-S0', lb_room('201'), lb_guest('FICT-002'), lb_d(30), lb_d(33), 2, 50000, 59500))))->>'result' = 'generadas', 'resuelto el conflicto con otras habitaciones: se generan las reservas');
select lb_assert((select conversion_status from public.hostal_quotes where id = lb_get('qk')) = 'reservas_generadas', 'de conflicto_disponibilidad a reservas_generadas');

-- Solape dentro del propio plan
reset role; select lb_set('qp', lb_accepted(lb_d(60), lb_d(63), '[{"occupancy":"doble","rooms":2,"nights":3}]', 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qp'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('103'), lb_guest('FICT-001'), lb_d(60), lb_d(63), 2, 50000, 59500), lb_item('L0-R1-S0', lb_room('103'), lb_guest('FICT-002'), lb_d(60), lb_d(63), 2, 50000, 59500))))->>'result' = 'conflicto', 'dos ítems en la misma habitación y fechas -> conflicto en el propio plan');
-- el conversor no puede usar la excepción administrativa aunque la envíen en el plan
select lb_assert((lb_gen(lb_get('qp'), (select jsonb_agg(e || '{"overlap_authorized_by":"x"}'::jsonb) from jsonb_array_elements(jsonb_build_array(lb_item('L0-R0-S0', lb_room('103'), lb_guest('FICT-001'), lb_d(60), lb_d(63), 2, 50000, 59500), lb_item('L0-R1-S0', lb_room('103'), lb_guest('FICT-002'), lb_d(60), lb_d(63), 2, 50000, 59500))) e)))->>'result' = 'conflicto', 'el conversor ignora overlap_authorized_by: la excepción no existe para él');

-- Fechas discontinuas: dos tramos de una misma habitación
reset role; select lb_set('qd', lb_accepted(lb_d(100), lb_d(106), format('[{"occupancy":"doble","rooms":1,"dates":["%s","%s","%s","%s"]}]', lb_d(100), lb_d(101), lb_d(104), lb_d(105))::jsonb, 100001, 119001)); set role service_role;
select lb_assert((lb_gen(lb_get('qd'), jsonb_build_array(
    lb_item('L0-R0-S0', lb_room('401'), lb_guest('FICT-001'), lb_d(100), lb_d(102), 2, 50001, 59501),
    lb_item('L0-R0-S1', lb_room('401'), lb_guest('FICT-001'), lb_d(104), lb_d(106), 2, 50000, 59500))))->>'result' = 'generadas', 'fechas discontinuas: dos reservas separadas para la misma habitación');
select lb_assert((select sum(nights) from public.hostal_reservations where quote_id = lb_get('qd')) = 4 and (select sum(total_price) from public.hostal_reservations where quote_id = lb_get('qd')) = 119001, 'noches y montos reconcilian (4 noches, 119001)');

-- ---- Trigger de inventario: reservas manuales, públicas y excepción administrativa -------------------------------------------
reset role;
create or replace function public.lb_ins(p_code text, p_room text, p_in date, p_out date, p_status text default 'pending', p_auth text default null, p_hold timestamptz default null) returns text language sql as $$
  select lb_err(format('insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type,overlap_authorized_by,hold_expires_at) values (%L,%L,%L,%L,1,0,%s,%L,%L,%L)',
    p_code, p_status, p_in, p_out, lb_room(p_room), 'INTERNAL', p_auth, p_hold)) $$;
set role service_role;
select lb_assert(lb_ins('M-1','101',lb_d(31),lb_d(32)) like '23P01:HABITACION_OCUPADA%', 'reserva MANUAL que solapa con la reserva generada -> rechazada por la base');
select lb_assert(lb_ins('M-2','101',lb_d(33),lb_d(35)) = '', 'salida == entrada del siguiente NO solapa');
select lb_assert(lb_ins('M-3','101',lb_d(31),lb_d(32),'cancelled') = '', 'una reserva cancelada no ocupa la habitación');
select lb_assert(lb_ins('M-4','201',lb_d(300),lb_d(302),'pending',null,now() - interval '1 hour') = '' and lb_ins('M-5','201',lb_d(300),lb_d(302)) = '', 'un hold pendiente vencido no bloquea');
select lb_assert(lb_ins('M-6','101',lb_d(31),lb_d(32),'pending','super@example.invalid') = '', 'EXCEPCIÓN ADMINISTRATIVA preservada: solape autorizado por un superadmin (columna explícita)');
select lb_assert(lb_err('update public.hostal_reservations set notes = ''edición sin cambio de fechas'' where code = ''M-6''') = '', 'las reservas ya solapadas siguen siendo editables');
select lb_assert(lb_ins('M-7','102',lb_d(31),lb_d(32)) like '23P01:%', 'la hab. 102 también está ocupada por la conversión');
select lb_assert(lb_err('update public.hostal_reservations set check_in = current_date + 31, check_out = current_date + 32 where code = ''M-2''') like '23P01:%', 'editar fechas revalida el solape');
select lb_assert(lb_err('update public.hostal_reservations set status = ''pending'' where code = ''M-3''') like '23P01:%', 'reactivar una cancelada que solapa se rechaza');
select lb_assert((select count(*) from public.hostal_reservations where room_id = lb_room('301')) = 0, 'precondición: hab. 301 (única cuádruple) libre');
reset role; select lb_set('qcu', lb_accepted(lb_d(80), lb_d(82), '[{"occupancy":"cuadruple","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qcu'), jsonb_build_array(lb_item('L0-R0-S0', lb_room('301'), lb_guest('FICT-003'), lb_d(80), lb_d(82), 4, 100000, 119000))))->>'result' = 'generadas', 'conversión de la única cuádruple');
select lb_assert(lb_err(format('select * from public.hostal_public_create_request(%L,%L,%L,2,0,%L,%L,null,null)', lb_d(80), lb_d(82), 'cuadruple', 'Cliente Web Ficticio', 'web@example.invalid')) like 'P0001:NO_DISPONIBLE%', 'la solicitud pública ve la habitación ocupada por la conversión (misma regla)');
select lb_assert(lb_err(format('select * from public.hostal_public_create_request(%L,%L,%L,2,0,%L,%L,null,null)', lb_d(200), lb_d(201), 'cuadruple', 'Cliente Web Ficticio', 'web@example.invalid')) = '', 'la solicitud pública sigue funcionando en fechas libres (trigger compatible)');

-- ---- Autorización de solape: fresca, no heredada, no usable por la conversión ------------------------------------------------
set role service_role;
select lb_assert((select overlap_authorized_at is not null from public.hostal_reservations where code = 'M-6'), 'la autorización quedó fechada (overlap_authorized_at se rellena al insertar)');
select lb_assert(lb_err('update public.hostal_reservations set check_in = current_date + 31, check_out = current_date + 33 where code = ''M-6''') like '23P01:%', 'la autorización de M-6 NO se hereda: cambiar sus fechas se revalida');
select lb_assert(lb_err('update public.hostal_reservations set check_in = current_date + 31, check_out = current_date + 33, overlap_authorized_by = ''super@example.invalid'' where code = ''M-6''') like '23P01:%', 'enviar solo overlap_authorized_by (sin fecha nueva) no basta en un UPDATE');
select lb_assert(lb_err('update public.hostal_reservations set check_in = current_date + 31, check_out = current_date + 33, overlap_authorized_by = ''super@example.invalid'', overlap_authorized_at = now() where code = ''M-6''') = '', 'una autorización NUEVA (quién y cuándo) sí permite el cambio');
select lb_assert(lb_err('insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type,overlap_authorized_by,overlap_authorized_at) values (''M-8'',''pending'',current_date+31,current_date+32,1,0,(select id from public.hostal_rooms where code=''101''),''INTERNAL'',''x@example.invalid'',null)') = '', 'sin fecha explícita, la base fecha la autorización al insertar');
select lb_assert(lb_err('select set_config(''hostal.in_conversion'',''1'',false)') = '' and lb_err('insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type,overlap_authorized_by,overlap_authorized_at) values (''M-9'',''pending'',current_date+31,current_date+32,1,0,(select id from public.hostal_rooms where code=''101''),''INTERNAL'',''x@example.invalid'',now())') like '23P01:%', 'dentro de la conversión la autorización administrativa se DESCARTA: no puede forzar solapes');
select lb_err('select set_config(''hostal.in_conversion'','''',false)');
select lb_assert((select count(*) from public.hostal_reservations where quote_id is not null and overlap_authorized_by is not null) = 0, 'ninguna reserva generada por cotización tiene overlap_authorized_by');
reset role;

-- ---- Pasajeros y acompañantes (modelo existente: companions_json) · capacidad adultos/niños --------------------------------------
create or replace function public.lb_it(p_key text, p_room text, p_guest text, p_in date, p_out date, p_adults int, p_net numeric, p_total numeric, p_comp jsonb) returns jsonb language sql as $$
  select jsonb_build_object('key',p_key,'room_id',lb_room(p_room),'guest_id',lb_guest(p_guest),'check_in',p_in,'check_out',p_out,'adults',p_adults,'children',0,'net',p_net,'total',p_total,'label','Cotización ficticia','companions',p_comp) $$;
set role service_role;
select count(*) as g0 from public.hostal_guests \gset
-- Single: un pasajero, sin acompañantes
reset role; select lb_set('qa1', lb_accepted(lb_d(400), lb_d(402), '[{"occupancy":"single","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qa1'), jsonb_build_array(lb_it('L0-R0-S0','101','FICT-001',lb_d(400),lb_d(402),1,100000,119000,'[]'))))->>'result' = 'generadas', 'single: un pasajero, sin acompañantes, se genera');
select lb_assert((select companions_json = '[]'::jsonb and adults = 1 from public.hostal_reservations where quote_id = lb_get('qa1')), 'single: companions_json vacío (como una reserva manual sin acompañantes)');
-- Doble con dos pasajeros identificados: el segundo viaja en companions_json con el modelo existente (name, document)
reset role; select lb_set('qa2', lb_accepted(lb_d(410), lb_d(412), '[{"occupancy":"doble","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qa2'), jsonb_build_array(lb_it('L0-R0-S0','102','FICT-001',lb_d(410),lb_d(412),2,100000,119000,'[{"name":"Persona Ficticia B","document":"FICT-B1"}]'))))->>'result' = 'generadas', 'doble con dos pasajeros identificados: se genera');
select lb_assert((select companions_json = '[{"name":"Persona Ficticia B","document":"FICT-B1"}]'::jsonb and adults = 2 from public.hostal_reservations where quote_id = lb_get('qa2')), 'el acompañante quedó en companions_json (sin guest_id: nadie se vinculó por nombre) y adults = 2');
select lb_assert((select count(*) from public.hostal_guests) = :g0, 'no se crearon huéspedes durante las conversiones');
-- Doble con el acompañante PENDIENTE de identificar: la base lo impide y no crea nada
reset role; select lb_set('qa3', lb_accepted(lb_d(420), lb_d(422), '[{"occupancy":"doble","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,'[]')))) like 'P0001:ACOMPANANTES_INCOMPLETOS%', 'doble con acompañante pendiente de identificar: conversión impedida');
select lb_assert(lb_count(lb_get('qa3')) = 0 and (select conversion_status from public.hostal_quotes where id = lb_get('qa3')) = 'pendiente_asignacion', '...no se creó ninguna reserva y la cotización sigue pendiente de asignación');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,'[{"name":"A"},{"name":"B"}]')))) like 'P0001:ACOMPANANTES_INCOMPLETOS%', 'acompañantes de más tampoco (deben ser exactamente adultos − 1)');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,'[{"name":"  ","document":"x"}]')))) like 'P0001:ACOMPANANTE_SIN_NOMBRE%', 'un acompañante sin nombre no cuenta como identificado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,'{"name":"x"}')))) like 'P0001:ACOMPANANTES_INVALIDOS%', 'la estructura de acompañantes debe ser una lista');
-- Vínculos EXPLÍCITOS con huéspedes existentes: validados por la base
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,jsonb_build_array(jsonb_build_object('name','x','guest_id',lb_guest('FICT-001'))))))) like 'P0001:ACOMPANANTE_ES_TITULAR%', 'el titular no puede ser su propio acompañante');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,jsonb_build_array(jsonb_build_object('name','x','guest_id',lb_guest('FICT-009'))))))) like 'P0001:HUESPED_INVALIDO%', 'un acompañante vinculado a un huésped inactivo se rechaza');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa3'), jsonb_build_array(lb_it('L0-R0-S0','103','FICT-001',lb_d(420),lb_d(422),2,100000,119000,jsonb_build_array(jsonb_build_object('name','x','guest_id',999999)))))) like 'P0001:HUESPED_INVALIDO%', '...o inexistente');
-- Triple (3 adultos = titular + 2 acompañantes)
reset role; select lb_set('qa4', lb_accepted(lb_d(430), lb_d(432), '[{"occupancy":"triple","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa4'), jsonb_build_array(lb_it('L0-R0-S0','201','FICT-001',lb_d(430),lb_d(432),3,100000,119000,'[{"name":"B"}]')))) like 'P0001:ACOMPANANTES_INCOMPLETOS%', 'triple con un solo acompañante: incompleto');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa4'), jsonb_build_array(lb_it('L0-R0-S0','201','FICT-001',lb_d(430),lb_d(432),3,100000,119000,jsonb_build_array(jsonb_build_object('name','B','guest_id',lb_guest('FICT-002')),jsonb_build_object('name','C','guest_id',lb_guest('FICT-002'))))))) like 'P0001:ACOMPANANTE_REPETIDO%', 'el mismo huésped no puede ser dos acompañantes');
select lb_assert((lb_gen(lb_get('qa4'), jsonb_build_array(lb_it('L0-R0-S0','201','FICT-001',lb_d(430),lb_d(432),3,100000,119000,jsonb_build_array(jsonb_build_object('name','ignorado','document','x','guest_id',lb_guest('FICT-002')),jsonb_build_object('name','Persona Ficticia C','document','FICT-C1'))))))->>'result' = 'generadas', 'triple con titular + 2 acompañantes (uno vinculado explícitamente) se genera');
select lb_assert((select jsonb_array_length(companions_json) = 2 and (companions_json->0->>'guest_id')::bigint = lb_guest('FICT-002') and not (companions_json->1 ? 'guest_id') from public.hostal_reservations where quote_id = lb_get('qa4')), 'el vínculo existe solo donde recepción lo eligió; el otro acompañante queda sin guest_id');
-- Fechas discontinuas: la misma habitación en dos tramos; cada reserva conserva sus acompañantes
reset role; select lb_set('qa5', lb_accepted(lb_d(440), lb_d(446), jsonb_build_array(jsonb_build_object('occupancy','doble','rooms',1,'nights',4,'dates',jsonb_build_array(lb_d(440),lb_d(441),lb_d(444),lb_d(445)))), 100000, 119000)); set role service_role;
select lb_assert((lb_gen(lb_get('qa5'), jsonb_build_array(
    lb_it('L0-R0-S0','101','FICT-001',lb_d(440),lb_d(442),2,50000,59500,'[{"name":"Persona Ficticia B","document":""}]'),
    lb_it('L0-R0-S1','101','FICT-001',lb_d(444),lb_d(446),2,50000,59500,'[{"name":"Persona Ficticia B","document":""}]'))))->>'result' = 'generadas', 'fechas discontinuas: dos reservas, mismo titular y acompañante');
select lb_assert((select count(*) = 2 and bool_and(companions_json->0->>'name' = 'Persona Ficticia B') from public.hostal_reservations where quote_id = lb_get('qa5')), 'cada tramo conserva su acompañante en companions_json');
-- Capacidad: modelo adultos/niños por separado (una doble 2+1 NO admite 3 adultos)
reset role; select lb_set('qa6', lb_accepted(lb_d(450), lb_d(452), '[{"occupancy":"triple","rooms":1,"nights":2}]', 100000, 119000)); set role service_role;
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa6'), jsonb_build_array(lb_it('L0-R0-S0','101','FICT-001',lb_d(450),lb_d(452),3,100000,119000,'[{"name":"B"},{"name":"C"}]')))) like 'P0001:CAPACIDAD_EXCEDIDA%', 'una habitación de 2 adultos + 1 niño no admite 3 adultos');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa6'), (select jsonb_agg(jsonb_set(e, '{children}', '2')) from jsonb_array_elements(jsonb_build_array(lb_it('L0-R0-S0','201','FICT-001',lb_d(450),lb_d(452),3,100000,119000,'[{"name":"B"},{"name":"C"}]'))) e))) like 'P0001:CAPACIDAD_EXCEDIDA%', 'tampoco más niños que la capacidad de niños');

-- Noches exactas: la misma cantidad total de noches pero en OTRAS fechas se rechaza (no basta con la suma)
reset role; select lb_set('qa7', lb_accepted(lb_d(460), lb_d(466), jsonb_build_array(jsonb_build_object('occupancy','doble','rooms',1,'nights',2,'dates',jsonb_build_array(lb_d(460),lb_d(461)))), 100000, 119000)); set role service_role;
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa7'), jsonb_build_array(lb_it('L0-R0-S0','101','FICT-001',lb_d(464),lb_d(466),2,100000,119000,'[{"name":"B"}]')))) like 'P0001:NOCHES_DISTINTAS%', 'dos noches cotizadas (460-461) y un plan de dos noches en OTRAS fechas (464-465): rechazado');
select lb_assert(lb_err(format('select lb_gen(%s, %L::jsonb)', lb_get('qa7'), jsonb_build_array(lb_it('L0-R0-S0','101','FICT-001',lb_d(461),lb_d(463),2,100000,119000,'[{"name":"B"}]')))) like 'P0001:NOCHES_DISTINTAS%', 'un plan desplazado un día (461-462) tampoco cuadra con las noches contratadas');
select lb_assert((lb_gen(lb_get('qa7'), jsonb_build_array(lb_it('L0-R0-S0','101','FICT-001',lb_d(460),lb_d(462),2,100000,119000,'[{"name":"B"}]'))))->>'result' = 'generadas', 'el plan que cubre exactamente las noches contratadas se genera');
reset role;

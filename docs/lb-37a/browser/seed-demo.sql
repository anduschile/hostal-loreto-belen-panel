-- LB-37A / PANEL-48A — datos 100 % FICTICIOS para la verificación de navegador (base descartable lbtest_lb37_<id>).
-- Identificadores INEQUÍVOCOS: cada bloque del calendario tiene un nombre de huésped único (ya no hay dos reservas con «Canal Booking»).
truncate public.hostal_reservations, public.hostal_guests, public.hostal_rooms, public.hostal_companies restart identity cascade;
insert into public.hostal_companies (id, name) values (5, 'Minera Ficticia');
insert into public.hostal_rooms (id, code, name, room_type, status, capacity_adults, capacity_children, default_rate, sort_order, is_archived) values
 (1,'101','Hab 101','Doble','disponible',2,0,40000,1,false),
 (2,'102','Hab 102','Doble','disponible',2,0,40000,2,false),
 (3,'103','Hab 103','Triple','disponible',3,0,40000,3,false),
 (4,'104','Hab 104','Cuádruple','disponible',4,0,40000,4,false),
 (5,'105','Hab 105','Single','disponible',1,0,40000,5,false),
 (6,'106','Hab 106','Doble','mantenimiento',2,0,40000,6,false),
 (7,'107','Hab 107','Doble','fuera_servicio',2,0,40000,7,false),
 (8,'108','Hab 108','Doble','archivada',2,0,40000,8,true),
 (9,'109','Hab 109','Triple','disponible',3,0,40000,9,false),
 (10,'110','Hab 110 (libre, destino de 8e)','Doble','disponible',2,0,40000,10,false);
insert into public.hostal_guests (id, full_name) values
 (1,'Pedro Ficticio'),(2,'Ana Prueba'),(3,'Luis Demo'),(4,'Grupo Obra Demo'),
 (5,'Bloqueo Booking Importado'),      -- R105: importada de Booking (source ical:booking) -> NO trasladable
 (6,'Solicitud Web Pendiente'),        -- R107: reserva web normal -> trasladable (control positivo)
 (7,'Carlos Demo');
-- LB-37B: un origen de canal (ical:) solo lo crea la importación iCal, que marca su transacción; la semilla reproduce esa marca para R105.
select set_config('hostal.ical_import', 'on', false);
insert into public.hostal_reservations (id, code, room_id, guest_id, guest_name, company_id, company_name_snapshot, check_in, check_out, nights, status, adults, children, source, fulfillment_type, total_price, notes) values
 (101,'R101',1,1,'Pedro Ficticio',5,'Minera Ficticia','2026-12-08','2026-12-11',3,'confirmed',2,0,'web','INTERNAL',120000,'Nota original 101'),
 (102,'R102',2,2,'Ana Prueba',null,null,'2026-12-09','2026-12-12',3,'confirmed',1,0,'web','INTERNAL',90000,'Nota original 102'),
 (103,'R103',3,3,'Luis Demo',null,null,'2026-12-07','2026-12-10',3,'checked_in',2,0,'web','INTERNAL',110000,'Nota original 103'),
 (104,'R104',4,4,'Grupo Obra Demo',5,'Minera Ficticia','2026-12-08','2026-12-13',5,'confirmed',3,0,'web','INTERNAL',300000,'Nota original 104'),
 (105,'R105',5,5,'Bloqueo Booking Importado',null,null,'2026-12-09','2026-12-11',2,'blocked',1,0,'ical:booking','INTERNAL',0,'Nota original 105'),
 (106,'R106',6,3,'Luis Demo',null,null,'2026-12-10','2026-12-12',2,'confirmed',1,0,'web','INTERNAL',80000,'Nota original 106'),
 (107,'R107',7,6,'Solicitud Web Pendiente',null,null,'2026-12-12','2026-12-13',1,'pending',1,0,'web','INTERNAL',40000,'Nota original 107');
select set_config('hostal.ical_import', 'off', false);
select setval('hostal_rooms_id_seq',100); select setval('hostal_guests_id_seq',100); select setval('hostal_reservations_id_seq',1000); select setval('hostal_companies_id_seq',100);

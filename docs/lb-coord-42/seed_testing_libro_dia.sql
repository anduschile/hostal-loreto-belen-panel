-- LB-COORD-42A — datos SINTÉTICOS para validar el Libro del Día. SOLO proyecto de pruebas fswcpfscdanufxqlubut. NO aplicar en producción.
-- Día de la prueba: 2027-03-10 (/panel/libro-dia?date=2027-03-10). SOLO INSERT (sin DELETE): verificado 0 registros PRB42- previos.
-- No volver a ejecutar sin antes limpiar con limpieza_testing_libro_dia.sql (se autoriza aparte).
with g as (
  insert into hostal_guests (full_name)
  select 'Persona Ficticia 42-' || lpad(n::text, 2, '0') from generate_series(1, 12) n
  returning id, full_name
), gi as (select id, substr(full_name, length(full_name) - 1)::int n from g)
insert into hostal_reservations (code, status, check_in, check_out, adults, children, room_id, guest_id, total_price, companions_json, source, notes, company_id)
select v.code, v.status, v.ci::date, v.co::date, v.ad, v.ch, v.room, gi.id, v.price, v.comp::jsonb, 'manual', v.notes, v.company
from (values
 ('PRB42-01','confirmed','2027-03-10','2027-03-11',1,0,1,1,65000,'[]','Individual, llegada pendiente',null::bigint),
 ('PRB42-02','confirmed','2027-03-10','2027-03-11',2,0,2,2,110000,'[{"name":"Acompañante Ficticio 02A"}]','Doble coherente, llegada pendiente',null),
 ('PRB42-03','checked_in','2027-03-10','2027-03-12',3,0,3,3,330000,'[{"name":"Acompañante Ficticio 03A"},{"name":"Acompañante Ficticio 03B"}]','Triple, llegada realizada, 2 noches',null),
 ('PRB42-04','confirmed','2027-03-10','2027-03-13',2,2,4,4,420000,'[{"name":"Acompañante Ficticio 04A"},{"name":"Acompañante Ficticio 04B"},{"name":"Acompañante Ficticio 04C"}]','Cuádruple con 2 niños, 3 noches, empresa',1),
 ('PRB42-05','confirmed','2027-03-10','2027-03-11',2,0,5,5,110000,'[{"name":"Acompañante Ficticio 05A"},{"name":"Acompañante Ficticio 05B"}]','DISCREPANCIA: 2 declarados, 3 registrados (como la 3551)',null),
 ('PRB42-06','checked_in','2027-03-10','2027-03-11',3,0,6,6,165000,'[]','DISCREPANCIA: 3 declarados, sin acompañantes; llegada realizada',null),
 ('PRB42-07','checked_in','2027-03-08','2027-03-12',2,0,7,7,440000,'[{"name":"Acompañante Ficticio 07A"}]','Hospedado, varias noches (llegó hace 2 días)',2),
 ('PRB42-08','checked_in','2027-03-09','2027-03-10',1,0,8,8,65000,'[]','Salida pendiente',null),
 ('PRB42-09','checked_out','2027-03-08','2027-03-10',2,1,9,9,260000,'[{"name":"Acompañante Ficticio 09A"},{"name":"Acompañante Ficticio 09B"}]','Salida realizada (check-out hecho)',null),
 ('PRB42-10','pending','2027-03-10','2027-03-11',1,0,10,10,65000,'[]','Reserva pendiente de confirmar, llegada pendiente',null),
 ('PRB42-11','confirmed','2027-03-10','2027-03-11',1,0,8,11,65000,'[]','Cambio de turno: llega a la hab. 8 el mismo día que sale la PRB42-08',null),
 ('PRB42-12','cancelled','2027-03-10','2027-03-11',2,0,9,12,110000,'[]','Cancelada: NO debe aparecer ni contarse',null)
) as v(code,status,ci,co,ad,ch,room,n,price,comp,notes,company)
join gi on gi.n = v.n;

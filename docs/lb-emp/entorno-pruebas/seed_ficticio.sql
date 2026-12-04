-- LB-EMP — Datos 100 % FICTICIOS para el entorno integral de pruebas (NUNCA producción).
-- Se ejecuta en el SQL Editor (o psql) del proyecto/entorno de PRUEBAS, DESPUÉS de crear el esquema y de correr crear_usuarios_ficticios.mjs.
-- Guardas: aborta si la base parece real (muchas reservas) o si faltan los usuarios de prueba.
do $$ begin
  if (select count(*) from public.hostal_reservations) > 50 then raise exception 'ABORTADO: esta base parece real (más de 50 reservas). Use solo el entorno de pruebas.'; end if;
  if (select count(*) from auth.users where email like '%@prueba.invalid') < 3 then raise exception 'Faltan los 3 usuarios de prueba: ejecute primero crear_usuarios_ficticios.mjs.'; end if;
end $$;

-- Usuarios del panel (superadmin, recepción, housekeeping) enlazados a las cuentas de Auth de prueba
insert into public.hostal_users (id, full_name, email, role, is_active, supabase_user_id)
select v.id, v.nombre, u.email, v.rol, true, u.id
from (values (9001,'Superadmin Ficticio','superadmin@prueba.invalid','superadmin'),
             (9002,'Recepción Ficticia','recepcion@prueba.invalid','recepcion'),
             (9003,'Housekeeping Ficticio','housekeeping@prueba.invalid','housekeeping')) v(id, nombre, email, rol)
join auth.users u on u.email = v.email
on conflict (id) do update set supabase_user_id = excluded.supabase_user_id, is_active = true;

insert into public.hostal_companies (name) values ('Empresa Ficticia Norte S.A.'), ('Constructora Ficticia Sur Ltda.'), ('Servicios Ficticios del Este SpA');
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values
  ('101','Hab 101','doble','disponible',2,1,1), ('102','Hab 102','doble','disponible',2,1,2), ('103','Hab 103','doble','disponible',2,1,3),
  ('201','Hab 201','triple','disponible',3,1,4), ('202','Hab 202','triple','disponible',3,1,5), ('301','Hab 301','cuadruple','disponible',4,1,6);
insert into public.hostal_guests (full_name, document_number) values
  ('Persona Ficticia Uno','FICT-001'), ('Persona Ficticia Dos','FICT-002'), ('Persona Ficticia Tres','FICT-003'), ('Persona Ficticia Cuatro','FICT-004'), ('Persona Ficticia Cinco','FICT-005');

-- Reservas con fechas RELATIVAS a hoy (siempre vigentes al momento de probar)
create temp table _r(code text, estado text, ci int, co int, hab text, huesped text, empresa text, adultos int, fuente text);
insert into _r values
  ('PRB-001','checked_in', -2, 0, '101','FICT-001','Empresa Ficticia Norte S.A.',1,'manual'),          -- sale HOY (check-out con documentación)
  ('PRB-002','checked_in', -1, 1, '201','FICT-002','Constructora Ficticia Sur Ltda.',3,'manual'),      -- triple, CECO por pasajero
  ('PRB-003','confirmed',   1, 3, '102','FICT-003','Servicios Ficticios del Este SpA',1,'manual'),     -- futura
  ('PRB-004','checked_out',-9,-7, '103','FICT-004','Empresa Ficticia Norte S.A.',1,'manual'),          -- finalizada
  ('PRB-005','salida',    -12,-10,'202','FICT-005','Constructora Ficticia Sur Ltda.',1,'manual'),     -- estado heredado equivalente a checked_out
  ('PRB-006','pending',     0, 2, '301','FICT-001','Empresa Ficticia Norte S.A.',2,'web'),            -- solicitud web: fuera del control
  ('PRB-007','confirmed',   0, 4, '103','FICT-002',null,1,'manual'),                                   -- particular, sin empresa
  ('PRB-008','checked_in', -3, 1, '102','FICT-003','Servicios Ficticios del Este SpA',1,'manual'),     -- alojada, sale mañana (alerta de salida próxima)
  ('PRB-009','checked_in', -1, 2, '202','FICT-004','Empresa Ficticia Norte S.A.',2,'manual'),          -- alojada, sale en 2 días, 2 pasajeros
  ('PRB-010','confirmed',   5, 8, '301','FICT-005','Constructora Ficticia Sur Ltda.',4,'manual');      -- futura, 4 pasajeros
insert into public.hostal_reservations (code, status, check_in, check_out, adults, children, room_id, guest_id, company_id, fulfillment_type, source, invoice_status)
select r.code, r.estado, (timezone('America/Punta_Arenas', now())::date) + r.ci, (timezone('America/Punta_Arenas', now())::date) + r.co, r.adultos, 0,
       (select id from public.hostal_rooms where code = r.hab), (select id from public.hostal_guests where document_number = r.huesped),
       (select id from public.hostal_companies where name = r.empresa), 'INTERNAL', r.fuente, 'pending'
from _r r;

-- Acompañantes: uno identificado (guest_id) y uno pendiente (solo nombre), según el formato de companions_json
update public.hostal_reservations set companions_json = jsonb_build_array(
  jsonb_build_object('guest_id', (select id from public.hostal_guests where document_number='FICT-005'), 'name', 'Persona Ficticia Cinco'),
  jsonb_build_object('name', 'Acompañante Pendiente Ficticio'))
where code = 'PRB-002';
update public.hostal_reservations set companions_json = jsonb_build_array(
  jsonb_build_object('name', 'Acompañante Pendiente Dos Ficticio'))
where code = 'PRB-009';
update public.hostal_reservations set companions_json = jsonb_build_array(
  jsonb_build_object('guest_id', (select id from public.hostal_guests where document_number='FICT-002'), 'name', 'Persona Ficticia Dos'),
  jsonb_build_object('guest_id', (select id from public.hostal_guests where document_number='FICT-003'), 'name', 'Persona Ficticia Tres'),
  jsonb_build_object('name', 'Acompañante Pendiente Tres Ficticio'))
where code = 'PRB-010';

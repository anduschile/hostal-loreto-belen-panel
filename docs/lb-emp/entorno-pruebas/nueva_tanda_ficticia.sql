-- LB-EMP — NUEVA TANDA de datos 100 % FICTICIOS para repetir las pruebas SIN borrar el historial existente.
-- E01 conserva referencias, eventos y condiciones como historial inmutable: no se borra nada; cada tanda usa empresas, habitaciones y
-- reservas NUEVAS (códigos PRB-<tanda>-NN). Solo para el proyecto de PRUEBAS (anduschile-testing). Cambie v_t por una tanda no usada (T2, T3, ...).
do $$
declare
  v_t text := 'T2';
  v_hoy date := timezone('America/Punta_Arenas', now())::date;
  v_e1 bigint; v_e2 bigint;
begin
  if (select count(*) from public.hostal_reservations) > 200 then raise exception 'ABORTADO: esta base parece real (más de 200 reservas).'; end if;
  if (select count(*) from auth.users where email like '%@prueba.invalid') < 3 then raise exception 'Faltan los 3 usuarios de prueba (crear_usuarios_ficticios.mjs).'; end if;
  if exists (select 1 from public.hostal_companies where name = 'Empresa Ficticia ' || v_t || ' A') then raise exception 'La tanda % ya existe: use otro identificador.', v_t; end if;

  insert into public.hostal_companies (name) values ('Empresa Ficticia ' || v_t || ' A') returning id into v_e1;
  insert into public.hostal_companies (name) values ('Empresa Ficticia ' || v_t || ' B') returning id into v_e2;
  insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values
    (v_t || '-1', 'Hab ' || v_t || '-1', 'doble', 'disponible', 2, 1, 100), (v_t || '-2', 'Hab ' || v_t || '-2', 'triple', 'disponible', 3, 1, 101),
    (v_t || '-3', 'Hab ' || v_t || '-3', 'doble', 'disponible', 2, 1, 102), (v_t || '-4', 'Hab ' || v_t || '-4', 'cuadruple', 'disponible', 4, 1, 103);

  insert into public.hostal_reservations (code, status, check_in, check_out, adults, children, room_id, guest_id, company_id, fulfillment_type, source, invoice_status)
  select 'PRB-' || v_t || '-' || x.n, x.estado, v_hoy + x.ci, v_hoy + x.co, x.ad, 0,
         (select id from public.hostal_rooms where code = v_t || '-' || x.hab), (select id from public.hostal_guests where document_number = x.doc), x.emp, 'INTERNAL', 'manual', 'pending'
  from (values ('01','checked_in', -2, 0, '1', 'FICT-001', v_e1, 1),   -- sale HOY
               ('02','checked_in', -1, 1, '2', 'FICT-002', v_e2, 3),   -- sale mañana, acompañante pendiente (se agrega abajo)
               ('03','confirmed',   2, 4, '3', 'FICT-003', v_e1, 1),   -- futura
               ('04','checked_in', -1, 0, '4', 'FICT-004', v_e2, 2)    -- sale hoy, 2 pasajeros
       ) x(n, estado, ci, co, hab, doc, emp, ad);

  update public.hostal_reservations set companions_json = jsonb_build_array(
      jsonb_build_object('guest_id', (select id from public.hostal_guests where document_number = 'FICT-005'), 'name', 'Persona Ficticia Cinco'),
      jsonb_build_object('name', 'Acompañante Pendiente ' || v_t))
   where code = 'PRB-' || v_t || '-02';
  update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name', 'Acompañante Pendiente ' || v_t || ' B'))
   where code = 'PRB-' || v_t || '-04';
  raise notice 'Tanda % creada: empresas A y B, 4 habitaciones y 4 reservas PRB-%-01..04', v_t, v_t;
end $$;

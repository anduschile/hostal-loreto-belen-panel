-- Datos HISTÓRICOS ficticios sembrados con el esquema ACTUAL (antes de cualquier migración): estados que el código antiguo permitía
-- (incluida una cotización creada directamente como «aceptada»). Las migraciones posteriores no deben romperlos ni dejarlos ilegibles.
\set ON_ERROR_STOP on
insert into public.hostal_quotes (company_name, contact_email, check_in, check_out, lines, gross, net, iva, total, valid_until, status) values
 ('Histórica Borrador', 'h1@example.invalid', current_date+40, current_date+42, '[{"occupancy":"doble","rooms":1,"nights":2}]', 100000, 100000, 19000, 119000, current_date+10, 'borrador'),
 ('Histórica Enviada',  'h2@example.invalid', current_date+40, current_date+42, '[{"occupancy":"doble","rooms":1,"nights":2}]', 100000, 100000, 19000, 119000, current_date+10, 'enviada'),
 ('Histórica Aceptada', 'h3@example.invalid', current_date-60, current_date-58, '[{"occupancy":"single","rooms":1,"nights":2}]', 80000, 80000, 15200, 95200, current_date-50, 'aceptada'),
 ('Histórica Rechazada','h4@example.invalid', current_date-60, current_date-58, '[{"occupancy":"triple","rooms":1,"nights":2}]', 90000, 90000, 17100, 107100, current_date-50, 'rechazada'),
 ('Histórica Vencida',  'h5@example.invalid', current_date-60, current_date-58, '[{"occupancy":"doble","rooms":1,"nights":2}]', 100000, 100000, 19000, 119000, current_date-50, 'vencida');
insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values
 ('HIST-1','confirmed',current_date+300,current_date+302,1,0,(select id from public.hostal_rooms where code='101'),'INTERNAL'),
 ('HIST-2','confirmed',current_date+300,current_date+302,1,0,(select id from public.hostal_rooms where code='101'),'INTERNAL'); -- solape histórico (ya existía con el código antiguo)

-- Solo para destino aislado y vacío. ROLLBACK de datos; RPC consume dos secuencias.
BEGIN;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM auth.users) OR EXISTS (SELECT 1 FROM public.hostal_users) OR EXISTS (SELECT 1 FROM public.hostal_rooms) OR EXISTS (SELECT 1 FROM public.hostal_reservations) OR EXISTS (SELECT 1 FROM public.hostal_guests) THEN RAISE EXCEPTION 'ensayo exige destino vacío'; END IF;
END $$;
INSERT INTO public.hostal_users(id,full_name,email,role,supabase_user_id) VALUES
(90001,'LB34 Admin A','lb34-a@prueba.invalid','superadmin','10000000-0000-4000-8000-000000000001'),
(90002,'LB34 Admin B','lb34-b@prueba.invalid','superadmin','10000000-0000-4000-8000-000000000002'),
(90003,'LB34 Recepcion','lb34-r@prueba.invalid','recepcion','10000000-0000-4000-8000-000000000003'),
(90004,'LB34 Housekeeping','lb34-h@prueba.invalid','housekeeping','10000000-0000-4000-8000-000000000004');
INSERT INTO public.hostal_companies(id,name,updated_at) VALUES (90001,'LB34 Empresa ficticia','2000-01-01');
UPDATE public.hostal_companies SET name='LB34 Empresa actualizada' WHERE id=90001;
INSERT INTO public.hostal_rooms(id,code,name,room_type,status,capacity_adults,capacity_children) VALUES (90001,'LB34-R1','LB34 Habitación','doble','disponible',2,0);
INSERT INTO public.hostal_menus(id,nombre) VALUES (90001,'LB34 A'),(90002,'LB34 B');
INSERT INTO public.hostal_meal_services(id,fecha,tipo_servicio,menu_a_id,menu_b_id,created_by) VALUES (90001,CURRENT_DATE,'almuerzo',90001,90002,90001);
INSERT INTO public.hostal_quote_rates(occupancy,net_rate) VALUES ('doble',10000);
INSERT INTO public.hostal_quote_settings(id) VALUES (1);
INSERT INTO public.hostal_quotes(id,number,company_id,company_name,check_in,check_out) VALUES (90001,90001,90001,'LB34 Empresa ficticia',CURRENT_DATE+1,CURRENT_DATE+2);
DO $$ DECLARE a record; b record; BEGIN
 IF (SELECT updated_at FROM public.hostal_companies WHERE id=90001) <= '2000-01-01' THEN RAISE EXCEPTION 'trigger empresa'; END IF;
 IF (SELECT rooms_available FROM public.hostal_public_availability(CURRENT_DATE+10,CURRENT_DATE+11) WHERE room_type='doble') IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'disponibilidad'; END IF;
 SELECT * INTO a FROM public.hostal_public_create_request(CURRENT_DATE+10,CURRENT_DATE+11,'doble',2,0,'LB34 Huésped','lb34-guest@prueba.invalid',null,null,'lb34-test',48,'lb34-idempotencia');
 SELECT * INTO b FROM public.hostal_public_create_request(CURRENT_DATE+10,CURRENT_DATE+11,'doble',2,0,'LB34 Huésped','lb34-guest@prueba.invalid',null,null,'lb34-test',48,'lb34-idempotencia');
 IF a.out_reservation_id IS NULL OR a.out_reservation_id IS DISTINCT FROM b.out_reservation_id OR (SELECT count(*) FROM public.hostal_reservations)<>1 THEN RAISE EXCEPTION 'idempotencia'; END IF;
 IF EXISTS (SELECT 1 FROM public.hostal_public_availability(CURRENT_DATE+10,CURRENT_DATE+11) WHERE room_type='doble') THEN RAISE EXCEPTION 'solapamiento'; END IF;
 INSERT INTO public.hostal_payments(id,reservation_id,amount,method) VALUES (90001,a.out_reservation_id,10000,'transferencia');
 INSERT INTO public.hostal_meal_consumption(id,meal_service_id,guest_id,reservation_id,eleccion) SELECT 90001,90001,guest_id,id,'A' FROM public.hostal_reservations WHERE id=a.out_reservation_id;
 BEGIN INSERT INTO public.hostal_payments(id,reservation_id,amount,method) VALUES (90002,-100,1,'transferencia'); RAISE EXCEPTION 'FK no bloqueó'; EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN UPDATE public.hostal_meal_consumption SET eleccion='Z' WHERE id=90001; RAISE EXCEPTION 'CHECK no bloqueó'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO public.hostal_quotes(id,number,company_name,check_in,check_out) VALUES (90002,90002,'LB34 inválida',CURRENT_DATE+2,CURRENT_DATE+1); RAISE EXCEPTION 'CHECK fechas no bloqueó'; EXCEPTION WHEN check_violation THEN NULL; END;
 UPDATE public.hostal_users SET role='recepcion' WHERE id=90002;
 BEGIN UPDATE public.hostal_users SET role='recepcion' WHERE id=90001; RAISE EXCEPTION 'guard UPDATE no bloqueó'; EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM NOT LIKE 'ultimo_superadmin:%' THEN RAISE; END IF; END;
 BEGIN DELETE FROM public.hostal_users WHERE id=90001; RAISE EXCEPTION 'guard DELETE no bloqueó'; EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM NOT LIKE 'ultimo_superadmin:%' THEN RAISE; END IF; END;
 IF (SELECT count(*) FROM public.hostal_users WHERE role='superadmin' AND is_active)<>1 THEN RAISE EXCEPTION 'superadmin final incorrecto'; END IF;
END $$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',true);
DO $$ BEGIN
 IF NOT public.hostal_is_panel_user() OR NOT public.hostal_is_superadmin() THEN RAISE EXCEPTION 'rol superadmin'; END IF;
 IF (SELECT count(*) FROM public.hostal_guests)<>0 THEN RAISE EXCEPTION 'RLS filtración'; END IF;
 IF has_sequence_privilege(current_user,'public.hostal_quotes_id_seq','USAGE') OR has_function_privilege(current_user,'public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)','EXECUTE') THEN RAISE EXCEPTION 'ACL autenticado'; END IF;
END $$;
SELECT set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',true);
DO $$ BEGIN IF NOT public.hostal_is_panel_user() OR public.hostal_is_superadmin() THEN RAISE EXCEPTION 'rol recepción'; END IF; END $$;
SELECT set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000099',true);
DO $$ BEGIN IF public.hostal_is_panel_user() OR public.hostal_is_superadmin() THEN RAISE EXCEPTION 'identidad ajena'; END IF; END $$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN IF has_table_privilege(current_user,'public.hostal_guests','SELECT') OR has_sequence_privilege(current_user,'public.hostal_quotes_id_seq','USAGE') OR has_function_privilege(current_user,'public.hostal_is_panel_user()','EXECUTE') THEN RAISE EXCEPTION 'ACL anónimo'; END IF; END $$;
RESET ROLE;
ROLLBACK;
SELECT 'LB34 synthetic SQL assertions passed; rolled back' AS result;
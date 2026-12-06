-- Prompt 34B: manifiesto de integridad del hostal (solo lectura, sin PII ni credenciales).
-- Ejecutar con postgres en origen y destino, tras congelar escrituras del hostal.
-- Ejecutar la misma consulta completa; ausencia de objetos falla de forma segura.
-- Usar parámetros iguales en ambas sesiones: TimeZone=UTC, search_path=public (y pg_catalog implícito), DateStyle=ISO,YMD.
-- Con psql: BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL TIME ZONE 'UTC';
-- SET LOCAL search_path = public; SET LOCAL DateStyle = 'ISO, YMD'; ejecutar consulta y COMMIT.
-- En transacciones de comparación, usar READ ONLY y REPEATABLE READ; las secuencias
-- no son MVCC: no confiar en resultados si hay escrituras concurrentes.
-- MD5 es solo checksum operacional, no una medida criptográfica de protección.
WITH table_snapshot AS (
  SELECT 'hostal_audit' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_audit t
  UNION ALL
  SELECT 'hostal_audit_log' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_audit_log t
  UNION ALL
  SELECT 'hostal_companies' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_companies t
  UNION ALL
  SELECT 'hostal_guests' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_guests t
  UNION ALL
  SELECT 'hostal_housekeeping' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_housekeeping t
  UNION ALL
  SELECT 'hostal_housekeeping_tasks' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_housekeeping_tasks t
  UNION ALL
  SELECT 'hostal_meal_consumption' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_meal_consumption t
  UNION ALL
  SELECT 'hostal_meal_services' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_meal_services t
  UNION ALL
  SELECT 'hostal_menu_prices' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_menu_prices t
  UNION ALL
  SELECT 'hostal_menus' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_menus t
  UNION ALL
  SELECT 'hostal_payments' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_payments t
  UNION ALL
  SELECT 'hostal_quote_rates' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_quote_rates t
  UNION ALL
  SELECT 'hostal_quote_settings' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_quote_settings t
  UNION ALL
  SELECT 'hostal_quotes' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_quotes t
  UNION ALL
  SELECT 'hostal_rate_plans' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_rate_plans t
  UNION ALL
  SELECT 'hostal_reservation_guests' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_reservation_guests t
  UNION ALL
  SELECT 'hostal_reservation_notes' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_reservation_notes t
  UNION ALL
  SELECT 'hostal_reservations' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_reservations t
  UNION ALL
  SELECT 'hostal_rooms' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_rooms t
  UNION ALL
  SELECT 'hostal_users' AS name, count(*) AS rows, md5(coalesce(string_agg(to_jsonb(t)::text, E'\n' ORDER BY to_jsonb(t)::text COLLATE "C"),'')) AS row_hash FROM public.hostal_users t
), sequence_snapshot AS (
  SELECT 'hostal_audit_id_seq' AS name,last_value,is_called FROM public.hostal_audit_id_seq
  UNION ALL
  SELECT 'hostal_audit_log_id_seq' AS name,last_value,is_called FROM public.hostal_audit_log_id_seq
  UNION ALL
  SELECT 'hostal_companies_id_seq' AS name,last_value,is_called FROM public.hostal_companies_id_seq
  UNION ALL
  SELECT 'hostal_guests_id_seq' AS name,last_value,is_called FROM public.hostal_guests_id_seq
  UNION ALL
  SELECT 'hostal_housekeeping_id_seq' AS name,last_value,is_called FROM public.hostal_housekeeping_id_seq
  UNION ALL
  SELECT 'hostal_housekeeping_tasks_id_seq' AS name,last_value,is_called FROM public.hostal_housekeeping_tasks_id_seq
  UNION ALL
  SELECT 'hostal_meal_consumption_id_seq' AS name,last_value,is_called FROM public.hostal_meal_consumption_id_seq
  UNION ALL
  SELECT 'hostal_meal_services_id_seq' AS name,last_value,is_called FROM public.hostal_meal_services_id_seq
  UNION ALL
  SELECT 'hostal_menu_prices_id_seq' AS name,last_value,is_called FROM public.hostal_menu_prices_id_seq
  UNION ALL
  SELECT 'hostal_menus_id_seq' AS name,last_value,is_called FROM public.hostal_menus_id_seq
  UNION ALL
  SELECT 'hostal_payments_id_seq' AS name,last_value,is_called FROM public.hostal_payments_id_seq
  UNION ALL
  SELECT 'hostal_quote_number_seq' AS name,last_value,is_called FROM public.hostal_quote_number_seq
  UNION ALL
  SELECT 'hostal_quotes_id_seq' AS name,last_value,is_called FROM public.hostal_quotes_id_seq
  UNION ALL
  SELECT 'hostal_rate_plans_id_seq' AS name,last_value,is_called FROM public.hostal_rate_plans_id_seq
  UNION ALL
  SELECT 'hostal_reservation_guests_id_seq' AS name,last_value,is_called FROM public.hostal_reservation_guests_id_seq
  UNION ALL
  SELECT 'hostal_reservation_notes_id_seq' AS name,last_value,is_called FROM public.hostal_reservation_notes_id_seq
  UNION ALL
  SELECT 'hostal_reservations_id_seq' AS name,last_value,is_called FROM public.hostal_reservations_id_seq
  UNION ALL
  SELECT 'hostal_rooms_id_seq' AS name,last_value,is_called FROM public.hostal_rooms_id_seq
  UNION ALL
  SELECT 'hostal_users_id_seq' AS name,last_value,is_called FROM public.hostal_users_id_seq
), function_snapshot AS (
  SELECT p.oid::regprocedure::text AS name,md5(pg_get_functiondef(p.oid)) AS definition_hash,
    p.prosecdef AS security_definer,p.proconfig AS config,p.proacl::text AS acl
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND (p.proname LIKE 'hostal\_%' ESCAPE '\' OR p.proname='handle_updated_at') AND p.prokind IN ('f','p')
), trigger_snapshot AS (
  SELECT c.relname AS table_name,t.tgname AS name,t.tgenabled AS enabled,pg_get_triggerdef(t.oid) AS definition
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
  WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'hostal\_%' ESCAPE '\' AND NOT t.tgisinternal
), constraint_snapshot AS (
  SELECT c.relname AS table_name,k.conname AS name,k.contype AS type,k.convalidated AS validated,pg_get_constraintdef(k.oid) AS definition
  FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
  WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'hostal\_%' ESCAPE '\'
), relation_snapshot AS (
  SELECT c.relname AS name,c.relkind AS kind,c.relrowsecurity AS rls,c.relforcerowsecurity AS force_rls,c.relacl::text AS acl
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'hostal\_%' ESCAPE '\' AND c.relkind IN ('r','p','S','v','m')
), index_snapshot AS (
  SELECT c.relname AS table_name,i.relname AS name,pg_get_indexdef(i.oid) AS definition,x.indisvalid AS valid
  FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid JOIN pg_class i ON i.oid=x.indexrelid
  WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'hostal\_%' ESCAPE '\'
), column_snapshot AS (
  SELECT c.relname AS table_name,a.attnum AS ordinal,a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull AS not_null,a.attidentity AS identity,a.attgenerated AS generated,pg_get_expr(d.adbin,d.adrelid) AS default_expr
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
  WHERE c.relnamespace='public'::regnamespace AND c.relname LIKE 'hostal\_%' ESCAPE '\' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
), linked_auth AS (
  SELECT a.id,a.email,a.encrypted_password,a.email_confirmed_at FROM auth.users a
  WHERE EXISTS (SELECT 1 FROM public.hostal_users h WHERE h.supabase_user_id=a.id)
)
SELECT jsonb_build_object(
  'tables',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name) FROM table_snapshot t),
  'sequences',(SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name) FROM sequence_snapshot s),
  'functions',(SELECT jsonb_agg(to_jsonb(f) ORDER BY f.name) FROM function_snapshot f),
  'triggers',(SELECT jsonb_agg(to_jsonb(t) ORDER BY t.table_name,t.name) FROM trigger_snapshot t),
  'constraints',(SELECT jsonb_agg(to_jsonb(k) ORDER BY k.table_name,k.name) FROM constraint_snapshot k),
  'indexes',(SELECT jsonb_agg(to_jsonb(i) ORDER BY i.table_name,i.name) FROM index_snapshot i),
  'columns',(SELECT jsonb_agg(to_jsonb(c) ORDER BY c.table_name,c.ordinal) FROM column_snapshot c),
  'policies',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.tablename,p.policyname),'[]'::jsonb) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename LIKE 'hostal\_%' ESCAPE '\'),
  'relations',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.name) FROM relation_snapshot r),
  'auth',jsonb_build_object(
     'global_count',(SELECT count(*) FROM auth.users),
     'linked_count',(SELECT count(*) FROM linked_auth),
     'active_superadmins',(SELECT count(*) FROM public.hostal_users WHERE role='superadmin' AND is_active),
     'unlinked_members',(SELECT count(*) FROM public.hostal_users h WHERE NOT EXISTS(SELECT 1 FROM linked_auth a WHERE a.id=h.supabase_user_id)),
     'credential_checksum',(SELECT md5(coalesce(string_agg(jsonb_build_array(id,email,encrypted_password,email_confirmed_at)::text,E'\n' ORDER BY id),'')) FROM linked_auth)
  ),
  'menu_storage',jsonb_build_object(
     'bucket',(SELECT jsonb_build_object('public',public,'file_size_limit',file_size_limit,'allowed_mime_types',allowed_mime_types) FROM storage.buckets WHERE id='menu-photos'),
     'objects',(SELECT count(*) FROM storage.objects WHERE bucket_id='menu-photos'),
     'path_size_checksum',(SELECT md5(coalesce(string_agg(jsonb_build_array(name,metadata->>'size')::text,E'\n' ORDER BY name COLLATE "C"),'')) FROM storage.objects WHERE bucket_id='menu-photos')
  )
) AS manifest;

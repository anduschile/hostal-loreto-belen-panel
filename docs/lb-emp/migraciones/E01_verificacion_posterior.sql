-- LB-EMP E01 — VERIFICACIÓN POSTERIOR (EXCLUSIVAMENTE LECTURA).
-- Ejecutar en el SQL Editor del proyecto del hostal DESPUÉS de aplicar E01. Solo contiene SELECT: no modifica nada.
-- Resultado: una fila por comprobación con ok = true/false; la última fila resume. Todo debe ser true.
--
-- Línea base de las estructuras existentes (huellas md5 tomadas en SOLO LECTURA el 03/12/2026, antes de E01):
--   si otra migración ajena modificó esas tablas entre esa fecha y hoy, las filas «sin cambios» fallarán por una causa que NO es E01:
--   recalcular la huella ANTES de aplicar E01 con las consultas de la sección B y comparar contra la huella posterior.
-- Las huellas son sensibles a que existan EXACTAMENTE las mismas columnas/restricciones/índices de esas cuatro tablas.

with
tablas_e01(n) as (values ('hostal_company_terms'),('hostal_company_doc_groups'),('hostal_company_terms_log'),('hostal_reservation_doc_terms'),('hostal_doc_refs'),('hostal_emp_events')),
base(clave, esperado) as (values
  ('hostal_companies cols',    'fedd38893602af969f90d26001f487f5'),
  ('hostal_guests cols',       'e3efbb76076baa72b5fd903762199440'),
  ('hostal_reservations cols', 'c28f621dfecffdc6c9d42922e28ca551'),
  ('hostal_rooms cols',        'b2239801588f7d885df0b410d2aba659'),
  ('constraints md5',          '0d2b83a2e3b003c0a9576c15e1b75fe1'),
  ('indexes md5',              'b079b0f96dcd1846d3ca2c0c5e700736')),
cols as (
  select t.relname || ' cols' clave,
         md5(string_agg(a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull::text||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),''), ',' order by a.attnum)) actual
  from pg_class t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
  where t.relnamespace = 'public'::regnamespace and t.relname in ('hostal_reservations','hostal_companies','hostal_guests','hostal_rooms')
  group by t.relname),
estructura as (
  select * from cols
  union all select 'constraints md5', md5(string_agg(conrelid::regclass::text||conname||pg_get_constraintdef(oid), ',' order by conrelid::regclass::text, conname))
    from pg_constraint where conrelid in ('public.hostal_reservations'::regclass,'public.hostal_companies'::regclass,'public.hostal_guests'::regclass,'public.hostal_rooms'::regclass)
  union all select 'indexes md5', md5(string_agg(indexdef, ',' order by indexname))
    from pg_indexes where schemaname = 'public' and tablename in ('hostal_reservations','hostal_companies','hostal_guests','hostal_rooms')),
fn as (select p.oid, p.proname, p.prosecdef, p.proconfig, p.proacl, p.proowner from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'hostal\_emp\_%'),
c as (
  -- 1. Las seis tablas nuevas
  select 'A1 existen las 6 tablas nuevas' check_, '6' esperado, (select count(*) from pg_class c join tablas_e01 t on t.n = c.relname where c.relnamespace = 'public'::regnamespace and c.relkind = 'r')::text actual
  -- 2. RLS activa en las seis y sin políticas
  union all select 'A2 RLS activa en las 6 tablas', '6', (select count(*) from pg_class c join tablas_e01 t on t.n = c.relname where c.relnamespace = 'public'::regnamespace and c.relrowsecurity)::text
  union all select 'A3 las 6 tablas nuevas sin políticas (solo service_role por RPC)', '0', (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid join tablas_e01 t on t.n = c.relname where c.relnamespace = 'public'::regnamespace)::text
  -- 3. Privilegios efectivos de tabla: anon, authenticated y PUBLIC no tienen ninguno; service_role solo lee (las escrituras van por RPC)
  union all select 'A4 anon/authenticated sin privilegio alguno sobre las 6 tablas', '0',
    (select count(*) from tablas_e01 t cross join (values ('anon'),('authenticated')) r(rol) cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
      where has_table_privilege(r.rol, 'public.' || t.n, p.priv))::text
  union all select 'A5 PUBLIC sin privilegio alguno sobre las 6 tablas', '0',
    (select count(*) from pg_class c join tablas_e01 t on t.n = c.relname cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where c.relnamespace = 'public'::regnamespace and a.grantee = 0)::text
  union all select 'A6 service_role solo puede LEER las 6 tablas (sin insert/update/delete/truncate directo)', '0',
    (select count(*) from tablas_e01 t cross join (values ('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) p(priv) where has_table_privilege('service_role', 'public.' || t.n, p.priv))::text
  union all select 'A7 service_role puede leer las 6 tablas', '6', (select count(*) from tablas_e01 t where has_table_privilege('service_role', 'public.' || t.n, 'SELECT'))::text
  union all select 'A8 secuencias nuevas sin acceso para anon/authenticated', '0',
    (select count(*) from pg_class s cross join (values ('anon'),('authenticated')) r(rol) cross join (values ('USAGE'),('SELECT'),('UPDATE')) p(priv)
      where s.relnamespace = 'public'::regnamespace and s.relkind = 'S' and s.relname in ('hostal_company_terms_log_id_seq','hostal_doc_refs_id_seq','hostal_emp_events_id_seq') and has_sequence_privilege(r.rol, s.oid, p.priv))::text
  -- 4. Funciones: 26, SECURITY DEFINER con search_path fijo (salvo las 5 puras/auxiliares sin acceso a datos), sin ejecución para anon/authenticated/PUBLIC
  union all select 'B1 funciones hostal_emp_* creadas', '26', (select count(*) from fn)::text
  union all select 'B2 ninguna función ejecutable por anon, authenticated ni PUBLIC', '0',
    (select count(*) from fn where has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute')
        or exists (select 1 from aclexplode(coalesce(proacl, acldefault('f', proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))::text
  union all select 'B3 funciones ejecutables por service_role (RPC + 3 de solo lectura/puras)', '18', (select count(*) from fn where has_function_privilege('service_role', oid, 'execute'))::text
  union all select 'B4 SECURITY DEFINER sin search_path fijo', '0',
    (select count(*) from fn where prosecdef and not exists (select 1 from unnest(coalesce(proconfig, '{}')) x where x like 'search_path=%'))::text
  -- 5. Triggers
  union all select 'C1 triggers de E01 sobre hostal_reservations (alta, cambio de empresa, borrado)', '3',
    (select count(*) from pg_trigger where tgrelid = 'public.hostal_reservations'::regclass and not tgisinternal and tgname in ('hostal_emp_snapshot_ins','hostal_emp_snapshot_upd','hostal_emp_archive_del'))::text
  union all select 'C2 NINGÚN otro trigger sobre hostal_reservations (antes no había ninguno)', '0',
    (select count(*) from pg_trigger where tgrelid = 'public.hostal_reservations'::regclass and not tgisinternal and tgname not in ('hostal_emp_snapshot_ins','hostal_emp_snapshot_upd','hostal_emp_archive_del'))::text
  union all select 'C3 historial de eventos append-only (trigger de bloqueo de update/delete)', '>=1',
    (select case when count(*) >= 1 then '>=1' else count(*)::text end from pg_trigger where tgrelid = 'public.hostal_emp_events'::regclass and not tgisinternal)
  -- 6. Estructuras existentes sin cambios (huellas contra la línea base)
  union all select 'D ' || b.clave || ' sin cambios', b.esperado, coalesce(e.actual, '(no existe)') from base b left join estructura e on e.clave = b.clave
  union all select 'D7 no se agregaron tablas hostal_* ajenas a E01 (antes: 20; ahora 26)', '26', (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'hostal\_%')::text
  union all select 'D8 funciones hostal_* previas intactas (antes 5; ahora 5 + 26)', '31', (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'hostal\_%')::text
  union all select 'D9 hostal_reservations sin políticas (RLS sin políticas, como antes)', '0', (select count(*) from pg_policy where polrelid = 'public.hostal_reservations'::regclass)::text
  union all select 'D10 hostal_reservations: RLS sigue activa', 'true', (select relrowsecurity::text from pg_class where oid = 'public.hostal_reservations'::regclass)
  union all select 'D11 anon sin privilegios sobre hostal_reservations (como antes)', 'false', (has_table_privilege('anon', 'public.hostal_reservations', 'SELECT') or has_table_privilege('anon', 'public.hostal_reservations', 'UPDATE'))::text
  -- 7. Estado inicial: sin empresas configuradas ni datos documentales
  union all select 'E1 hostal_company_terms vacía (ninguna empresa configurada)', '0', (select count(*) from public.hostal_company_terms)::text
  union all select 'E2 hostal_company_doc_groups vacía', '0', (select count(*) from public.hostal_company_doc_groups)::text
  union all select 'E3 hostal_company_terms_log vacía', '0', (select count(*) from public.hostal_company_terms_log)::text
  union all select 'E4 hostal_reservation_doc_terms vacía (nada bajo seguimiento)', '0', (select count(*) from public.hostal_reservation_doc_terms)::text
  union all select 'E5 hostal_doc_refs vacía', '0', (select count(*) from public.hostal_doc_refs)::text
  union all select 'E6 hostal_emp_events vacía', '0', (select count(*) from public.hostal_emp_events)::text
  union all select 'E7 cobertura inicial: 0 empresas, 0 reservas bajo seguimiento', '0/0/0',
    (select (v->>'companies_tracking') || '/' || (v->>'reservations_open') || '/' || (v->>'reservations_total') from (select public.hostal_emp_coverage() v) z)
  -- 8. SEG-03B conservada
  union all select 'F1 SEG-03B: hostal_quotes, hostal_quote_rates y hostal_quote_settings con RLS', '3',
    (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relname in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings') and relrowsecurity)::text
  union all select 'F2 SEG-03B: sin políticas en las tablas de cotizaciones', '0',
    (select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace and c.relname in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings'))::text
  union all select 'F3 SEG-03B: anon/authenticated sin privilegios sobre cotizaciones', '0',
    (select count(*) from (values ('hostal_quotes'),('hostal_quote_rates'),('hostal_quote_settings')) t(n) cross join (values ('anon'),('authenticated')) r(rol)
      cross join (values ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) p(priv) where has_table_privilege(r.rol, 'public.' || t.n, p.priv))::text
  union all select 'F4 SEG-03B: service_role conserva el acceso a cotizaciones', '3',
    (select count(*) from (values ('hostal_quotes'),('hostal_quote_rates'),('hostal_quote_settings')) t(n) where has_table_privilege('service_role', 'public.' || t.n, 'SELECT') and has_table_privilege('service_role', 'public.' || t.n, 'UPDATE'))::text
)
select check_ as comprobacion, esperado, actual, (actual = esperado) as ok from c
union all select 'RESUMEN: ' || count(*) filter (where actual <> esperado) || ' comprobaciones fallidas de ' || count(*), 'todas true', case when count(*) filter (where actual <> esperado) = 0 then 'todas true' else 'HAY FALLAS' end, count(*) filter (where actual <> esperado) = 0 from c
order by 1;

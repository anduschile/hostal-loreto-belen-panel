-- SEG-01 / H-01: consultas de comprobación. Solo SELECT; no invocan ninguna función del hostal.
-- Ejecutar ANTES y DESPUÉS de la migración y comparar.

-- 1) Firma, propietario y ACL (sobrecargas: debe haber exactamente 1 fila de hostal_public_create_request).
select p.oid::regprocedure::text as firma,
       pg_get_userbyid(p.proowner) as propietario,
       p.prosecdef as security_definer,
       p.proconfig::text as config,
       coalesce(p.proacl::text, 'NULL (EXECUTE por defecto a PUBLIC)') as acl,
       (select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a) as acl_ordenada,
       md5(pg_get_functiondef(p.oid)) as definicion_md5
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname = 'hostal_public_create_request';
-- ANTES:   {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--          definicion_md5 = 76603a59cbc24b2b83689004474a0159
-- DESPUÉS: {postgres=X/postgres,service_role=X/postgres}  (mismo definicion_md5: la lógica no cambia)
-- Compare acl_ordenada, no el texto de acl: tras una reversión el orden de los elementos puede variar.

-- 2) Privilegios efectivos (incluye herencia de PUBLIC).
select r.rol,
       has_function_privilege(r.rol, 'public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)'::regprocedure, 'execute') as puede_ejecutar
from (values ('anon'), ('authenticated'), ('service_role'), ('postgres'), ('authenticator')) as r(rol);
-- ANTES:   anon=t, authenticated=t, service_role=t, postgres=t, authenticator=t
-- DESPUÉS: anon=f, authenticated=f, service_role=t, postgres=t, authenticator=f (no lo necesita: PostgREST cambia de rol)

-- 3) Funciones vecinas: deben quedar IDÉNTICAS antes y después (la migración no las toca).
select p.oid::regprocedure::text as firma, coalesce(p.proacl::text, 'NULL') as acl
from pg_proc p
where p.pronamespace = 'public'::regnamespace and p.proname like 'hostal%'
order by 1;
-- Esperado en ambos momentos para el resto:
--   hostal_free_rooms(date,date)              {postgres=X/postgres,service_role=X/postgres}
--   hostal_public_availability(date,date)     {postgres=X/postgres,service_role=X/postgres}
--   hostal_is_panel_user()                    {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--   hostal_is_superadmin()                    {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}

-- 4) Las políticas RLS que dependen de hostal_is_* siguen presentes (5 filas esperadas).
select tablename, policyname from pg_policies
where schemaname = 'public' and (qual ~* 'hostal_is_' or with_check ~* 'hostal_is_')
order by 1, 2;

-- 5) Continuidad sin escribir datos: lectura de volúmenes (referencia, no igualdad estricta).
select (select count(*) from public.hostal_reservations) as reservas,
       (select count(*) from public.hostal_reservations where source = 'web') as solicitudes_web,
       (select count(*) from public.hostal_guests) as huespedes;
-- Los volúmenes pueden cambiar legítimamente por la actividad del hostal entre una lectura y otra.
-- La migración no modifica datos: no interprete una diferencia pequeña como efecto del cambio.

-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | PASO 5: SOLO LECTURA
-- Todas las columnas de control deben ser true y "resultado" debe decir APTO.
with f as (select p.oid, p.proname, p.prosecdef, p.proconfig, md5(replace(pg_get_functiondef(p.oid),chr(13),'')) as md5
           from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
           ('hostal_public_create_request','hostal_public_rate_clp','hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate')),
c as (select
  (select count(*)=4 and bool_and(prosecdef and proconfig @> array['search_path=public']) from f) as funciones,
  to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text,integer)') is not null and to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null as firma_unica_13,
  (select md5(string_agg(md5,',' order by proname)) from f)='708d7429d0ca1d714d8dadebd4af99bf' as definiciones,
  (select bool_and(has_function_privilege('service_role',oid,'execute') and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute')) from f) as permisos,
  (select string_agg(room_type||':'||nightly_rate_clp||':'||currency,',' order by room_type) from public.hostal_public_rates)='cuadruple:188000:CLP,doble:108000:CLP,matrimonial:108000:CLP,triple:148000:CLP' as tarifas,
  (select count(*)=2 and bool_and(relrowsecurity and not has_table_privilege('anon',oid,'select,insert,update,delete') and not has_table_privilege('authenticated',oid,'select,insert,update,delete')) from pg_class where relnamespace='public'::regnamespace and relname in ('hostal_public_rates','hostal_public_rates_history')) as tablas_protegidas,
  not exists(select 1 from pg_policies where schemaname='public' and tablename like 'hostal_public_rates%') as sin_politicas)
select case when funciones and firma_unica_13 and definiciones and permisos and tarifas and tablas_protegidas and sin_politicas then 'APTO' else 'STOP' end as resultado,
       c.*, (select count(*) from public.hostal_reservations) as reservas, (select count(*) from public.hostal_guests) as huespedes
from c;

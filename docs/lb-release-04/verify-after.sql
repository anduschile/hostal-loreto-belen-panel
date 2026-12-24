-- SOLO LECTURA. Usar en la sesión autorizada del proyecto confirmado; no crea reservas.
begin read only;
select current_database(), current_user;
select p.oid::regprocedure as signature, p.pronargs, p.prosecdef, p.proconfig,
       pg_get_userbyid(p.proowner) as owner, p.proacl,
       md5(pg_get_functiondef(p.oid)) as definition_md5,
       has_function_privilege('anon', p.oid, 'execute') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'execute') as service_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('hostal_public_create_request','hostal_public_rate_clp',
  'hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate')
order by p.proname, p.oid;
select room_type, nightly_rate_clp, currency from public.hostal_public_rates order by room_type;
select c.relname, c.relrowsecurity, c.relacl
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('hostal_public_rates','hostal_public_rates_history');
select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies where schemaname='public' and tablename in ('hostal_public_rates','hostal_public_rates_history');
rollback;

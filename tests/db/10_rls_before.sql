-- ESTADO ACTUAL DE PRODUCCIÓN (réplica): demuestra el hueco que cierra la migración 01.
\set ON_ERROR_STOP on
select lb_set('q_before', lb_quote('borrador'));
-- housekeeping (rol SIN permisos de cotizaciones en la matriz H-03) con su JWT, directo contra PostgREST
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', false);
set role authenticated;
select lb_assert(public.hostal_is_panel_user(), 'housekeeping es «usuario del panel» según la función helper');
select lb_assert(lb_err(format('update public.hostal_quotes set status = %L where id = %s', 'aceptada', lb_get('q_before'))) = '',
  'HUECO: housekeeping PUEDE saltar borrador -> aceptada directamente (sin envío, sin historial, sin permisos H-03)');
select lb_assert(lb_err(format('update public.hostal_quotes set total = 1 where id = %s', lb_get('q_before'))) = '', 'HUECO: puede reescribir importes de una cotización');
select lb_assert(lb_err(format('delete from public.hostal_quotes where id = %s', lb_get('q_before'))) = '', 'HUECO: puede borrar cotizaciones');
reset role;
select lb_assert(has_table_privilege('authenticated','public.hostal_quotes','TRUNCATE'), 'authenticated tiene TRUNCATE (no sujeto a RLS)');
select lb_assert(has_table_privilege('authenticated','public.hostal_quotes','DELETE'), 'authenticated tiene DELETE');
select lb_assert(not has_table_privilege('anon','public.hostal_quotes','SELECT'), 'anon no tiene privilegios (como en producción)');
select lb_assert((select count(*) from pg_policies where tablename='hostal_quotes' and policyname='quotes_all') = 1, 'existe la política quotes_all');

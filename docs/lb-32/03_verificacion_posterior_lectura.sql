-- LB-32 · VERIFICACIÓN POSTERIOR (solo lectura). Ejecutar justo después de aplicar la migración.
-- Esperado: fn_lb32=2 · tablas_lb32=2 · rls=2 · historial_cotizador=0 · auditoria_precio=0 · tarifas idénticas a la foto del preflight.
select
  (select count(*) from pg_proc where proname in ('hostal_admin_save_quote_rates','hostal_admin_set_public_rate_checked')) as fn_lb32,
  (select count(*) from information_schema.tables where table_name in ('hostal_quote_rates_history','hostal_reservation_price_audit')) as tablas_lb32,
  (select count(*) from pg_class where relname in ('hostal_quote_rates_history','hostal_reservation_price_audit') and relrowsecurity) as rls,
  (select count(*) from public.hostal_quote_rates_history)      as historial_cotizador,
  (select count(*) from public.hostal_reservation_price_audit)  as auditoria_precio;
-- Permisos de las dos funciones: solo service_role puede ejecutar (esperado: anon=f, authenticated=f, service_role=t en ambas filas).
select p.oid::regprocedure as funcion,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role
from pg_proc p where proname in ('hostal_admin_save_quote_rates','hostal_admin_set_public_rate_checked');
-- Tablas nuevas: esperado anon=f, authenticated=f en todo; service_role: historial SELECT, auditoría SELECT+INSERT.
select t.relname,
  has_table_privilege('anon', t.oid, 'select') as anon_sel, has_table_privilege('authenticated', t.oid, 'select') as auth_sel,
  has_table_privilege('service_role', t.oid, 'select') as sr_sel, has_table_privilege('service_role', t.oid, 'insert') as sr_ins,
  has_table_privilege('service_role', t.oid, 'update') as sr_upd, has_table_privilege('service_role', t.oid, 'delete') as sr_del
from pg_class t where t.relname in ('hostal_quote_rates_history','hostal_reservation_price_audit');
-- Tarifas: comparar con la foto del preflight (idénticas).
select 'oficial' as origen, room_type as clave, nightly_rate_clp::numeric as valor from public.hostal_public_rates
union all select 'cotizador', occupancy, net_rate from public.hostal_quote_rates order by 1, 2;

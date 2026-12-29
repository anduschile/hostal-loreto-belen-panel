-- LB-32 · PREFLIGHT (solo lectura). Ejecutar en el proyecto de PRODUCCIÓN antes de migrar. No escribe nada.
-- Esperado: migraciones=14 · ultima=20261228140000 · fn_lb32=0 · tablas_lb32=0 · checks_users=0 · tarifa_oficial_filas>=1 · cotizador_filas=4
select
  (select count(*) from supabase_migrations.schema_migrations)                                         as migraciones,
  (select max(version) from supabase_migrations.schema_migrations)                                     as ultima,
  (select count(*) from pg_proc where proname in ('hostal_admin_save_quote_rates','hostal_admin_set_public_rate_checked')) as fn_lb32,
  (select count(*) from information_schema.tables where table_name in ('hostal_quote_rates_history','hostal_reservation_price_audit')) as tablas_lb32,
  (select count(*) from pg_constraint where conrelid='public.hostal_users'::regclass and contype='c') as checks_users,
  (select count(*) from public.hostal_public_rates)                                                    as tarifa_oficial_filas,
  (select count(*) from public.hostal_quote_rates)                                                     as cotizador_filas,
  (select count(*) from pg_proc where proname='hostal_admin_upsert_public_rate')                       as fn_previa_tarifa,
  (select count(*) from public.hostal_reservations)                                                    as reservas,
  (select string_agg(role||':'||n, ', ') from (select role, count(*) n from public.hostal_users group by 1) t) as roles;
-- Foto de tarifas para comparar después (deben quedar IDÉNTICAS):
select 'oficial' as origen, room_type as clave, nightly_rate_clp::numeric as valor from public.hostal_public_rates
union all select 'cotizador', occupancy, net_rate from public.hostal_quote_rates order by 1, 2;

-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | PASO 6: registrar las 4 migraciones en el historial
-- El SQL Editor no las registra solo. Ejecutar unicamente despues de que el paso 5 diga APTO.
begin;
set local lock_timeout = '5s';
do $guarda$ begin
  if to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text,integer)') is null or to_regclass('public.hostal_public_rates') is null then raise exception 'STOP: las 4 migraciones no estan aplicadas'; end if;
  if exists(select 1 from supabase_migrations.schema_migrations where version in ('20261216120000','20261216130000','20261216210000','20261216220000')) then raise exception 'STOP: el historial ya contiene estas versiones'; end if;
end $guarda$;
insert into supabase_migrations.schema_migrations(version, name) values
('20261216120000', 'lb_tar_01_tarifas_publicas'),
  ('20261216130000', 'lb_tar_01_web67a_total_price'),
  ('20261216210000', 'web67a_fase5f_candado_tarifa_administrativa'),
  ('20261216220000', 'web67a_fase5d_5e_tarifa_congelada');
commit;
select 'HISTORIAL: OK' as resultado, count(*) as total from supabase_migrations.schema_migrations;

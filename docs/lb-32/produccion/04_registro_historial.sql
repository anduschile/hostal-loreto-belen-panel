-- LB-32 · 04 · REGISTRO EN EL HISTORIAL (mismo patrón que LB-RELEASE-04: las migraciones anteriores quedaron con version y name, sin sentencias).
-- Ejecutar SOLO después de 02 y de la verificación posterior (03).
begin;
do $g$
begin
  if exists (select 1 from supabase_migrations.schema_migrations where version = '20261229120000') then raise exception 'STOP: ya registrada.'; end if;
  if not exists (select 1 from pg_proc where proname = 'hostal_admin_save_quote_rates') then raise exception 'STOP: la migración LB-32 no está aplicada.'; end if;
end $g$;
insert into supabase_migrations.schema_migrations (version, name) values ('20261229120000', 'lb32_tarifas_supervisor');
commit;
select 'HISTORIAL: OK' as resultado, count(*) as total from supabase_migrations.schema_migrations;

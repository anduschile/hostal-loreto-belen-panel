-- LB-32 · 05 · REVERSIÓN. Ejecutar SOLO después de volver el código al despliegue anterior (Vercel: promover el anterior a a2ea25e).
-- Conserva las tablas de auditoría (hostal_quote_rates_history y hostal_reservation_price_audit): son registro y el código anterior las ignora.
begin;
drop function if exists public.hostal_admin_set_public_rate_checked(text, integer, text, text, integer);
drop function if exists public.hostal_admin_save_quote_rates(jsonb, jsonb, text);
delete from supabase_migrations.schema_migrations where version = '20261229120000';
commit;
select 'LB-32: REVERTIDA (tablas de auditoría conservadas)' as resultado;

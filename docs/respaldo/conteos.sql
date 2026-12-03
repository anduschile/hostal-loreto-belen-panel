-- Conteo de filas para comparar origen vs. restauración. Solo lectura.
-- Uso: psql "<conexión>" -At -F ' | ' -f docs/respaldo/conteos.sql
select 'public.' || c.relname as tabla,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', c.relname), false, true, '')))[1]::text as filas
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'hostal\_%'
union all select 'auth.users', count(*)::text from auth.users
union all select 'storage.objects (menu-photos)', count(*)::text from storage.objects where bucket_id = 'menu-photos'
union all select 'storage.objects (todos)', count(*)::text from storage.objects
union all select 'supabase_migrations.schema_migrations', count(*)::text from supabase_migrations.schema_migrations
order by 1;

-- Réplica de los privilegios POR DEFECTO de Supabase en el esquema public (verificados en testing y producción):
-- toda función/tabla/secuencia nueva creada por postgres se concede a anon, authenticated y service_role.
-- Sin esto la base aislada es más estricta que Supabase y no detecta permisos heredados (hallazgo B3 de E01: 26 en vez de 18).
-- Debe correr después de 00_base.sql y antes de cualquier migración nueva.
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;

-- Reversión de LB-32. Ejecutar solo DESPUÉS de volver el código a la versión anterior.
-- Las dos tablas de historial se CONSERVAN (son registro de auditoría y el código anterior las ignora).
begin;
drop function if exists public.hostal_admin_set_public_rate_checked(text, integer, text, text, integer);
drop function if exists public.hostal_admin_save_quote_rates(jsonb, jsonb, text);
commit;

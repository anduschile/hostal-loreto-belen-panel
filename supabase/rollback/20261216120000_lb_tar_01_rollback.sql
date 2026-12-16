-- Reversión de 20261216120000_lb_tar_01_tarifas_publicas.sql.
-- Elimina por completo la tarifa pública centralizada (tablas, historial y funciones) creada para
-- LB-TAR-01 / WEB-67A. ADVERTENCIA: esto borra cualquier tarifa e historial cargados desde que se
-- aplicó la migración — no hay forma de recuperarlos después de este rollback salvo un respaldo
-- previo. No afecta hostal_quote_rates, hostal_companies ni ninguna reserva existente: esta
-- migración nunca las tocó.
-- Desplegar también el código anterior de la aplicación: sin hostal_public_rate_clp(),
-- GET /api/public/availability debe volver a su versión sin `nightly_rate_clp`, y
-- POST /api/reservations no debe invocar applyParticularPricing (que depende de estas funciones).

begin;

drop function if exists public.hostal_admin_clear_public_rate(text, text, text);
drop function if exists public.hostal_admin_upsert_public_rate(text, integer, text, text);
drop function if exists public.hostal_public_rate_clp(text);
drop table if exists public.hostal_public_rates_history;
drop table if exists public.hostal_public_rates;

commit;

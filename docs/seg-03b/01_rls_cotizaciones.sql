-- ============================================================================
-- SEG-03B · Protección de acceso directo a cotizaciones (INDEPENDIENTE de LB-COT-02): cerrar el acceso directo por PostgREST a las tablas del cotizador.
-- ESTADO: PREPARADA, probada solo en una base aislada. NO aplicada en producción.
--
-- Hallazgo (consulta de solo lectura a producción, 3-dic-2026):
--   · hostal_quotes tiene la política `quotes_all` (FOR ALL, authenticated, using/with check hostal_is_panel_user()).
--     Cualquier usuario ACTIVO del panel —también housekeeping— puede leer, insertar, actualizar y borrar cotizaciones
--     directamente contra PostgREST con su JWT, saltándose: la matriz de permisos H-03, la máquina de estados y el historial.
--   · `authenticated` tiene todos los privilegios de tabla (incluido TRUNCATE) sobre las tres tablas.
--   · `anon` NO tiene privilegios; RLS está activo en las tres; las funciones helper son SECURITY DEFINER.
--   · Ningún componente del repositorio consulta estas tablas con un cliente autenticado: el único acceso es
--     src/lib/quotes/repository.ts con el cliente de SERVIDOR (service_role). El cliente de navegador (AuthContext)
--     solo usa supabase.auth.* y llama a /api/me. Por eso retirar el acceso de `authenticated` no cambia ninguna pantalla.
--
-- Alcance: SOLO hostal_quotes, hostal_quote_rates, hostal_quote_settings. No toca privilegios globales, esquema por
-- defecto ni tablas/políticas de otras aplicaciones. Las funciones hostal_is_panel_user / hostal_is_superadmin NO se tocan
-- (otras políticas de otras tablas pueden depender de ellas).
--
-- Decisión: las operaciones sensibles pasan SIEMPRE por el servidor autorizado (rutas /api con requireUser + matriz H-03).
-- Por eso no se deja ninguna política para `authenticated` (ni siquiera lectura): RLS activo + sin políticas = denegado.
--
-- Rollback: ver el final del archivo.
-- ============================================================================
begin;

-- 1) Quitar las políticas permisivas (idempotente)
drop policy if exists quotes_all           on public.hostal_quotes;
drop policy if exists quote_rates_read     on public.hostal_quote_rates;
drop policy if exists quote_rates_write    on public.hostal_quote_rates;
drop policy if exists quote_settings_read  on public.hostal_quote_settings;
drop policy if exists quote_settings_write on public.hostal_quote_settings;

-- 2) Retirar privilegios de tabla a los roles de cliente (defensa en profundidad: aunque alguien recree una política,
--    sin GRANT el acceso sigue denegado; TRUNCATE no está sujeto a RLS y por eso importa revocarlo).
revoke all on table public.hostal_quotes, public.hostal_quote_rates, public.hostal_quote_settings from anon, authenticated, public;
revoke all on sequence public.hostal_quote_number_seq from anon, authenticated, public;

-- 3) service_role conserva el acceso (el servidor Next.js lo usa y además omite RLS)
grant select, insert, update, delete on table public.hostal_quotes, public.hostal_quote_rates, public.hostal_quote_settings to service_role;
grant usage, select on sequence public.hostal_quote_number_seq to service_role;
-- (service_role no recibe TRUNCATE de este script; si hoy lo tiene por defecto de Supabase, no se cambia aquí)

-- 4) RLS sigue activo y forzado a no tener políticas para clientes
alter table public.hostal_quotes         enable row level security;
alter table public.hostal_quote_rates    enable row level security;
alter table public.hostal_quote_settings enable row level security;

commit;

-- ============================================================================
-- ROLLBACK — NO EJECUTAR salvo una incidencia verificada y con aprobación expresa: REABRE el hueco de seguridad (cualquier usuario
-- activo del panel, también housekeeping, vuelve a poder leer y escribir cotizaciones directo contra PostgREST). Ante una incidencia,
-- lo normal es corregir hacia adelante; esta protección no se revierte automáticamente ni como parte de ningún otro rollback.
--   begin;
--   grant all on table public.hostal_quotes, public.hostal_quote_rates, public.hostal_quote_settings to authenticated;
--   grant usage, select on sequence public.hostal_quote_number_seq to authenticated;
--   create policy quotes_all on public.hostal_quotes for all to authenticated using (public.hostal_is_panel_user()) with check (public.hostal_is_panel_user());
--   create policy quote_rates_read on public.hostal_quote_rates for select to authenticated using (public.hostal_is_panel_user());
--   create policy quote_rates_write on public.hostal_quote_rates for all to authenticated using (public.hostal_is_superadmin()) with check (public.hostal_is_superadmin());
--   create policy quote_settings_read on public.hostal_quote_settings for select to authenticated using (public.hostal_is_panel_user());
--   create policy quote_settings_write on public.hostal_quote_settings for all to authenticated using (public.hostal_is_superadmin()) with check (public.hostal_is_superadmin());
--   commit;
-- ============================================================================

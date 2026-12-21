-- WEB-67A Fase 5F — candado consultivo por tipo de habitación en las funciones
-- administrativas de tarifa (16-12-2026).
--
-- MIGRACIÓN INCREMENTAL, NO retroactiva: 20261216120000_lb_tar_01_tarifas_publicas.sql
-- (aplicada en testing el 16-12-2026 con el timestamp real 20261216202509) instaló
-- hostal_admin_upsert_public_rate y hostal_admin_clear_public_rate SIN ningún candado. Ese
-- archivo ya instalado NO se modifica retroactivamente (mala práctica y, además, no reflejaría
-- lo que ya corre en testing). Esta migración nueva toma las dos funciones tal como están HOY
-- (confirmado por pg_get_functiondef en vivo el 16-12-2026) y las reemplaza con CREATE OR
-- REPLACE, agregando únicamente el candado. El resto del cuerpo de ambas funciones queda
-- idéntico al instalado.
--
-- Candado agregado: pg_advisory_xact_lock(hashtext('hostal_public_rate:' || tipo)). El MISMO
-- candado lo toma hostal_public_create_request en 20261216220000_web67a_fase5d_5e_tarifa_
-- congelada.sql, justo antes de leer la tarifa vigente. Together: una escritura administrativa
-- (alta, modificación o retiro de tarifa) y la lectura-comparación-congelamiento de una
-- solicitud pública para el mismo tipo quedan serializadas entre sí.
--
-- Por qué un candado por clave lógica y no un bloqueo de fila (SELECT ... FOR SHARE/UPDATE):
-- un bloqueo de fila no puede proteger el ALTA de una tarifa que todavía no tiene fila. El
-- candado por clave (hashtext('hostal_public_rate:' || tipo)) existe independientemente de si
-- la fila está presente, así que cubre alta, modificación y retiro por igual.
--
-- Sin riesgo de interbloqueo: estas dos funciones SOLO toman este candado por tipo, nunca el
-- candado global 'hostal_public_booking' que toma hostal_public_create_request. Esta última
-- siempre toma el candado global primero y el candado por tipo después, en ese orden fijo.
-- Como ningún proceso puede estar esperando el candado global mientras otro espera el candado
-- por tipo en sentido inverso, no puede formarse un ciclo de espera.
--
-- Orden de aplicación: esta migración debe aplicarse DESPUÉS de 20261216120000 (ya aplicada) y
-- puede aplicarse antes o después de 20261216220000 (no hay dependencia funcional entre ambas,
-- solo comparten el nombre del candado por convención). Permisos: sin cambios — ambas funciones
-- siguen revocadas para public/anon/authenticated, otorgadas solo a service_role.
--
-- Esta migración queda PREPARADA pero su aplicación en testing está autorizada explícitamente
-- en WEB-67A Fase 5F (16-12-2026), sujeta a las verificaciones previas de esa fase (respaldo,
-- destino, guarda comercial cerrada, ausencia de datos modificados).

begin;

create or replace function public.hostal_admin_upsert_public_rate(
  p_room_type text,
  p_rate_clp integer,
  p_actor text,
  p_reason text default null
)
returns public.hostal_public_rates
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_type text := lower(trim(coalesce(p_room_type, '')));
  v_old integer;
  v_row public.hostal_public_rates%rowtype;
begin
  if v_type not in ('matrimonial', 'doble', 'triple', 'cuadruple') then
    raise exception 'TIPO_INVALIDO';
  end if;
  if p_rate_clp is null or p_rate_clp <= 0 then
    raise exception 'TARIFA_INVALIDA';
  end if;
  if coalesce(trim(p_actor), '') = '' then
    raise exception 'ACTOR_REQUERIDO';
  end if;

  -- WEB-67A Fase 5F: candado consultivo por tipo, compartido con hostal_admin_clear_public_rate
  -- y con la lectura de tarifa dentro de hostal_public_create_request. Ver nota de cabecera.
  perform pg_advisory_xact_lock(hashtext('hostal_public_rate:' || v_type));

  select nightly_rate_clp into v_old from public.hostal_public_rates where room_type = v_type;

  insert into public.hostal_public_rates (room_type, nightly_rate_clp, updated_at, updated_by)
  values (v_type, p_rate_clp, now(), p_actor)
  on conflict (room_type) do update
    set nightly_rate_clp = excluded.nightly_rate_clp,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
  returning * into v_row;

  insert into public.hostal_public_rates_history (room_type, old_rate_clp, new_rate_clp, actor, reason)
  values (v_type, v_old, p_rate_clp, p_actor, p_reason);

  return v_row;
end
$function$;

create or replace function public.hostal_admin_clear_public_rate(
  p_room_type text,
  p_actor text,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_type text := lower(trim(coalesce(p_room_type, '')));
  v_old integer;
begin
  if coalesce(trim(p_actor), '') = '' then
    raise exception 'ACTOR_REQUERIDO';
  end if;

  -- WEB-67A Fase 5F: mismo candado por tipo que hostal_admin_upsert_public_rate y que la
  -- lectura de tarifa dentro de hostal_public_create_request. Ver nota de cabecera.
  perform pg_advisory_xact_lock(hashtext('hostal_public_rate:' || v_type));

  select nightly_rate_clp into v_old from public.hostal_public_rates where room_type = v_type;
  delete from public.hostal_public_rates where room_type = v_type;
  if found then
    insert into public.hostal_public_rates_history (room_type, old_rate_clp, new_rate_clp, actor, reason)
    values (v_type, v_old, null, p_actor, p_reason);
  end if;
end
$function$;

-- Re-afirmación explícita (sin cambio real de permisos: CREATE OR REPLACE con la misma firma
-- conserva los privilegios ya otorgados, pero se deja explícito sin depender de eso).
revoke all on function public.hostal_admin_upsert_public_rate(text, integer, text, text) from public, anon, authenticated;
grant execute on function public.hostal_admin_upsert_public_rate(text, integer, text, text) to service_role;
revoke all on function public.hostal_admin_clear_public_rate(text, text, text) from public, anon, authenticated;
grant execute on function public.hostal_admin_clear_public_rate(text, text, text) to service_role;

commit;

-- ============================================================================
-- ROLLBACK — restaura exactamente las dos funciones tal como estaban instaladas por
-- 20261216120000 (versión 20261216202509), sin el candado por tipo. No toca la tabla
-- hostal_public_rates, su historial ni ninguna fila de datos.
-- ============================================================================
-- begin;
--
-- create or replace function public.hostal_admin_upsert_public_rate(
--   p_room_type text,
--   p_rate_clp integer,
--   p_actor text,
--   p_reason text default null
-- )
-- returns public.hostal_public_rates
-- language plpgsql
-- security definer
-- set search_path to 'public'
-- as $function$
-- declare
--   v_type text := lower(trim(coalesce(p_room_type, '')));
--   v_old integer;
--   v_row public.hostal_public_rates%rowtype;
-- begin
--   if v_type not in ('matrimonial', 'doble', 'triple', 'cuadruple') then
--     raise exception 'TIPO_INVALIDO';
--   end if;
--   if p_rate_clp is null or p_rate_clp <= 0 then
--     raise exception 'TARIFA_INVALIDA';
--   end if;
--   if coalesce(trim(p_actor), '') = '' then
--     raise exception 'ACTOR_REQUERIDO';
--   end if;
--
--   select nightly_rate_clp into v_old from public.hostal_public_rates where room_type = v_type;
--
--   insert into public.hostal_public_rates (room_type, nightly_rate_clp, updated_at, updated_by)
--   values (v_type, p_rate_clp, now(), p_actor)
--   on conflict (room_type) do update
--     set nightly_rate_clp = excluded.nightly_rate_clp,
--         updated_at = excluded.updated_at,
--         updated_by = excluded.updated_by
--   returning * into v_row;
--
--   insert into public.hostal_public_rates_history (room_type, old_rate_clp, new_rate_clp, actor, reason)
--   values (v_type, v_old, p_rate_clp, p_actor, p_reason);
--
--   return v_row;
-- end
-- $function$;
--
-- create or replace function public.hostal_admin_clear_public_rate(
--   p_room_type text,
--   p_actor text,
--   p_reason text default null
-- )
-- returns void
-- language plpgsql
-- security definer
-- set search_path to 'public'
-- as $function$
-- declare
--   v_type text := lower(trim(coalesce(p_room_type, '')));
--   v_old integer;
-- begin
--   if coalesce(trim(p_actor), '') = '' then
--     raise exception 'ACTOR_REQUERIDO';
--   end if;
--
--   select nightly_rate_clp into v_old from public.hostal_public_rates where room_type = v_type;
--   delete from public.hostal_public_rates where room_type = v_type;
--   if found then
--     insert into public.hostal_public_rates_history (room_type, old_rate_clp, new_rate_clp, actor, reason)
--     values (v_type, v_old, null, p_actor, p_reason);
--   end if;
-- end
-- $function$;
--
-- revoke all on function public.hostal_admin_upsert_public_rate(text, integer, text, text) from public, anon, authenticated;
-- grant execute on function public.hostal_admin_upsert_public_rate(text, integer, text, text) to service_role;
-- revoke all on function public.hostal_admin_clear_public_rate(text, text, text) from public, anon, authenticated;
-- grant execute on function public.hostal_admin_clear_public_rate(text, text, text) to service_role;
--
-- commit;

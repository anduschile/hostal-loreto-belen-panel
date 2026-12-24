-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | MIGRACION 3 DE 4
-- Origen: supabase/migrations/20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql (cuerpo sin cambios).
-- Ejecutar el archivo COMPLETO, una sola vez. Si aparece un error, no se aplica nada: detenerse y avisar.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $guarda$ begin
  if to_regclass('public.hostal_public_rates') is null then raise exception 'STOP: falta la migracion 1'; end if;
  if (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request')<>1 or to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null or (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request') not like '%hostal_public_rate_clp%' then raise exception 'STOP: falta la migracion 2'; end if;
  if (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_admin_upsert_public_rate') like '%pg_advisory%' then raise exception 'STOP: la migracion 3 ya esta aplicada'; end if;
end $guarda$;

-- ===== inicio del cuerpo original =====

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

-- ===== fin del cuerpo original =====

do $guarda$ begin
  if (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_admin_upsert_public_rate') not like '%pg_advisory%' or (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_admin_clear_public_rate') not like '%pg_advisory%' then raise exception 'STOP: falta el candado administrativo'; end if;
  if exists(select 1 from pg_proc p, unnest(array['anon','authenticated']) r where p.pronamespace='public'::regnamespace and p.proname in ('hostal_public_create_request','hostal_public_rate_clp','hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate') and has_function_privilege(r,p.oid,'execute')) then raise exception 'STOP: permiso publico inesperado'; end if;
end $guarda$;
commit;
select 'MIGRACION 3 DE 4: OK' as resultado;

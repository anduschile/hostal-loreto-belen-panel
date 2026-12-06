-- SEG-05 / H-06: garantía ATÓMICA de que siempre quede al menos un superadministrador activo en public.hostal_users.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase.
--
-- ALCANCE EXCLUSIVO: la tabla public.hostal_users. NO toca auth.users ni ningún objeto del esquema auth/storage, ni
-- tablas, políticas, privilegios por defecto, funciones o triggers de otras aplicaciones de la instancia compartida.
-- Crea 2 funciones y 2 triggers, todos con prefijo hostal_ y sobre hostal_users.
--
-- Problema: /api/users comprueba "¿hay otro superadmin activo?" y luego escribe; dos solicitudes simultáneas
-- (retirar a cada uno de los dos últimos) pasan ambas la comprobación. Solo la base puede cerrar la carrera.
--
-- Mecanismo (BEFORE UPDATE OR DELETE, por fila): si la operación retira a un superadmin ACTIVO del recuento
-- (borrado, cambio de rol, desactivación) toma un candado consultivo transaccional (serializa estas operaciones), vuelve
-- a contar y, si no queda otro superadmin activo, aborta con «ultimo_superadmin» (la API lo traduce a 409).
-- AISLAMIENTO DE TRANSACCIÓN: la relectura tras el candado solo ve lo confirmado por la transacción anterior en
-- READ COMMITTED (instantánea por sentencia). En REPEATABLE READ / SERIALIZABLE la instantánea es anterior al candado y
-- la garantía no se sostiene, así que esas operaciones se RECHAZAN (fallo seguro: «ultimo_superadmin_aislamiento_no_soportado»).
-- PostgREST/Supabase usa READ COMMITTED; los usos normales no se ven afectados.
-- TRUNCATE: se rechaza INCONDICIONALMENTE (no depende de ninguna instantánea ni recuento).
-- Las funciones son SECURITY DEFINER (propietario postgres) para que el recuento ignore RLS del invocador, con
-- search_path fijo; EXECUTE revocado a public/anon/authenticated (los triggers no requieren EXECUTE al dispararse).
-- Efecto aceptado: no se puede vaciar de superadmins ni con SQL directo; para mantenimiento excepcional deshabilitar el
-- trigger de forma deliberada (`alter table public.hostal_users disable trigger hostal_users_guard_last_superadmin`,
-- y `hostal_users_guard_truncate` si se necesita TRUNCATE).
--
-- INSTALACIÓN SEGURA: la migración corre en READ COMMITTED (explícito), con lock_timeout de 5 s, y toma un bloqueo
-- SHARE ROW EXCLUSIVE sobre public.hostal_users ANTES de comprobar la precondición: ninguna escritura concurrente puede
-- colarse entre la comprobación del superadmin activo y la instalación del trigger (las lecturas siguen siendo posibles).
-- Si hay contención más de 5 s la migración aborta sin cambios (reintentar en un momento de baja actividad).
--
-- ORDEN DE DESPLIEGUE (ver docs/seg-05/SEG-05_plan_aplicacion.md): 1) respaldo; 2) esta migración; 3) comprobar; 4) recién
-- entonces desplegar la API nueva. La API antigua con el trigger activo no se rompe (recibiría un error de base al
-- intentar retirar al último superadmin, que es el comportamiento deseado).
--
-- Reversión: supabase/rollback/20261205120000_seg05_h06_rollback.sql
-- Verificación: tests/db/run-seg05.mjs (base aislada; concurrencia real de dos sesiones; RC/RR/SERIALIZABLE)

begin isolation level read committed;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.hostal_users') is null then
    raise exception 'SEG-05 H-06: no existe public.hostal_users; no se cambia nada.';
  end if;
end $$;

-- Bloqueo de escrituras (permite SELECT) hasta el commit; entra en conflicto consigo mismo y con cualquier escritura.
lock table public.hostal_users in share row exclusive mode;

do $$
begin
  -- Precondición: no se instala la protección sobre un sistema que ya está sin superadministrador activo.
  if not exists (select 1 from public.hostal_users where role = 'superadmin' and is_active is true) then
    raise exception 'SEG-05 H-06: precondición no cumplida: no hay ningún superadministrador activo en hostal_users; no se cambia nada.';
  end if;
end $$;

create or replace function public.hostal_guard_last_superadmin()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  leaving boolean;
begin
  if tg_op = 'DELETE' then
    leaving := old.role = 'superadmin' and old.is_active is true;
  else
    leaving := old.role = 'superadmin' and old.is_active is true
               and (new.role is distinct from 'superadmin' or new.is_active is not true);
  end if;
  if not leaving then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'ultimo_superadmin_aislamiento_no_soportado: retirar un superadministrador exige READ COMMITTED (nivel actual: %)', current_setting('transaction_isolation')
      using errcode = 'P0001';
  end if;

  -- Serializa las operaciones que retiran superadmins (se libera al terminar la transacción).
  perform pg_advisory_xact_lock(hashtextextended('hostal_users:last_superadmin', 0));

  -- En READ COMMITTED cada sentencia usa una instantánea nueva: ve lo confirmado por la transacción que nos precedió.
  if not exists (
    select 1 from public.hostal_users u
    where u.role = 'superadmin' and u.is_active is true and u.id <> old.id
  ) then
    raise exception 'ultimo_superadmin: no se puede eliminar, desactivar ni degradar al último superadministrador activo'
      using errcode = 'P0001';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create or replace function public.hostal_guard_truncate_superadmin()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- Incondicional: ningún recuento ni instantánea; vaciar la tabla de membresías nunca es una operación ordinaria.
  raise exception 'ultimo_superadmin: TRUNCATE de hostal_users no permitido (deshabilitar el trigger hostal_users_guard_truncate de forma deliberada para mantenimiento)'
    using errcode = 'P0001';
  return null;
end;
$$;

revoke all on function public.hostal_guard_last_superadmin() from public, anon, authenticated;
revoke all on function public.hostal_guard_truncate_superadmin() from public, anon, authenticated;

drop trigger if exists hostal_users_guard_last_superadmin on public.hostal_users;
create trigger hostal_users_guard_last_superadmin
  before update or delete on public.hostal_users
  for each row execute function public.hostal_guard_last_superadmin();

drop trigger if exists hostal_users_guard_truncate on public.hostal_users;
create trigger hostal_users_guard_truncate
  before truncate on public.hostal_users
  for each statement execute function public.hostal_guard_truncate_superadmin();

commit;

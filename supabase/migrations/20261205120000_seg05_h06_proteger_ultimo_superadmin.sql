-- SEG-05 / H-06: garantía ATÓMICA de que siempre quede al menos un superadministrador activo.
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase.
--
-- Problema: la API (/api/users) comprueba "¿hay otro superadmin activo?" y luego escribe; dos solicitudes simultáneas
-- (degradar/eliminar a cada uno de los dos últimos superadmins) pasan ambas la comprobación. La API añade una
-- verificación posterior con reversión, pero solo la base puede cerrar la carrera de forma atómica.
--
-- Qué hace: trigger BEFORE UPDATE OR DELETE en public.hostal_users. Si la operación deja de contar a un superadmin
-- activo (borrado, cambio de rol, desactivación), toma un candado consultivo transaccional (serializa estas
-- operaciones), vuelve a contar con una instantánea nueva y, si no queda otro superadmin activo, aborta con el
-- mensaje «ultimo_superadmin» (la API lo traduce a 409).
-- Alcance: solo esta tabla. No cambia datos, columnas, RLS, privilegios ni otras funciones. service_role NO evita
-- los triggers. Efecto colateral aceptado: no se puede vaciar la tabla de superadmins ni con SQL directo; para
-- operaciones de mantenimiento excepcionales usar `alter table ... disable trigger` de forma deliberada.
--
-- Reversión: supabase/rollback/20261205120000_seg05_h06_rollback.sql
-- Verificación: tests/db/run-seg05.mjs (base aislada, con concurrencia real de dos sesiones)

begin;

do $$
begin
  if to_regclass('public.hostal_users') is null then
    raise exception 'SEG-05 H-06: no existe public.hostal_users; no se cambia nada.';
  end if;
end $$;

create or replace function public.hostal_guard_last_superadmin()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  leaving boolean;
begin
  -- ¿Esta operación retira a un superadmin ACTIVO del recuento?
  if tg_op = 'DELETE' then
    leaving := old.role = 'superadmin' and old.is_active is true;
  else
    leaving := old.role = 'superadmin' and old.is_active is true
               and (new.role is distinct from 'superadmin' or new.is_active is not true);
  end if;
  if not leaving then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- Serializa las operaciones que retiran superadmins (se libera al terminar la transacción).
  perform pg_advisory_xact_lock(hashtextextended('hostal_users:last_superadmin', 0));

  -- Instantánea nueva tras el candado: ve lo confirmado por la transacción que nos precedió.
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

revoke all on function public.hostal_guard_last_superadmin() from public, anon, authenticated;

drop trigger if exists hostal_users_guard_last_superadmin on public.hostal_users;
create trigger hostal_users_guard_last_superadmin
  before update or delete on public.hostal_users
  for each row execute function public.hostal_guard_last_superadmin();

commit;

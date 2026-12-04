-- E01 — ajuste de permisos de funciones para una base donde E01 YA está aplicada (ejecutado en testing: fswcpfscdanufxqlubut).
-- Causa: en Supabase, los privilegios por defecto del esquema public conceden EXECUTE a service_role sobre las funciones nuevas;
-- la sección 9 de E01 revocaba a PUBLIC/anon/authenticated pero no a service_role. Resultado: B3 daba 26 en vez de 18.
-- Efecto: service_role solo conserva EXECUTE sobre las 18 funciones autorizadas (15 RPC + 3 de solo lectura/puras).
-- No toca tablas, datos, triggers, anon/authenticated ni los privilegios por defecto globales. Transaccional e idempotente.
-- Las nuevas instalaciones de E01 ya incluyen este paso en la sección 9; este archivo NO es necesario allí (es inocuo si se ejecuta).
begin;

do $$
begin
  if to_regprocedure('public.hostal_emp_resolve_verification(bigint,bigint,jsonb,text)') is null then
    raise exception 'E01_NO_APLICADA: este ajuste solo corresponde a una base donde E01 ya está instalada';
  end if;
end $$;

revoke all on function public.hostal_emp_events_append_only(), public.hostal_emp_snapshot_trg(), public.hostal_emp_archive_on_delete_trg(), public.hostal_emp_snapshot_reservation(bigint,text,text),
  public.hostal_emp_company_groups(bigint), public.hostal_emp_clean_groups(jsonb), public.hostal_emp_ver_state(bigint), public.hostal_emp_resolve_verification(bigint,bigint,jsonb,text)
  from service_role;

-- Comprobación dentro de la transacción: si no queda exactamente en 18 / 0, se deshace todo.
do $$
declare v_svc int; v_otros int;
begin
  select count(*) filter (where has_function_privilege('service_role', p.oid, 'execute')),
         count(*) filter (where has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                            or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
    into v_svc, v_otros
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'hostal\_emp\_%';
  if v_svc <> 18 or v_otros <> 0 then
    raise exception 'AJUSTE_INCORRECTO: service_role=% (esperado 18), anon/authenticated/PUBLIC=% (esperado 0)', v_svc, v_otros;
  end if;
end $$;

commit;

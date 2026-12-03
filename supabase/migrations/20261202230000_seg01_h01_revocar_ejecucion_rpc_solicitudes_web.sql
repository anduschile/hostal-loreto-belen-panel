-- SEG-01 / H-01: la función que crea solicitudes web solo debe ejecutarla el backend (service_role).
--
-- Problema: public.hostal_public_create_request es SECURITY DEFINER y tenía EXECUTE para PUBLIC, anon
-- y authenticated. Con la clave anon (pública en el JS del panel) cualquiera podía llamarla por
-- /rest/v1/rpc/ saltándose Turnstile, el honeypot y CORS de /api/public/reservation-requests.
--
-- Alcance: SOLO esta función, con su firma exacta (no existen sobrecargas). No cambia su lógica,
-- ni datos, ni tablas, ni políticas RLS, ni privilegios por defecto, ni otras funciones.
-- Único consumidor legítimo: src/app/api/public/reservation-requests/route.ts (cliente service_role).
--
-- Estado previo (proacl): {=X/postgres, postgres=X/postgres, anon=X/postgres,
--                          authenticated=X/postgres, service_role=X/postgres}
-- Estado esperado:        {postgres=X/postgres, service_role=X/postgres}
--
-- Reversión: supabase/rollback/20261202230000_seg01_h01_rollback.sql
-- Verificación: supabase/validation/seg01_h01_validacion.sql

begin;

-- Falla (y revierte todo) si la firma no existe tal cual: evita revocar sobre una función distinta.
do $$
begin
  if to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null then
    raise exception 'SEG-01 H-01: no existe public.hostal_public_create_request con la firma esperada; no se cambia nada.';
  end if;
end $$;

-- PUBLIC se revoca primero: anon y authenticated heredan de PUBLIC aunque se les revoque aparte.
revoke execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) from public;
revoke execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) from anon;
revoke execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) from authenticated;

-- Se deja explícito lo que debe conservarse (idempotente). El propietario (postgres) no se toca.
grant execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) to service_role;

-- Comprobación dentro de la misma transacción: si no queda como se espera, se revierte.
do $$
declare
  f oid := to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)');
begin
  if has_function_privilege('anon', f, 'execute') then
    raise exception 'SEG-01 H-01: anon aún puede ejecutar la función';
  end if;
  if has_function_privilege('authenticated', f, 'execute') then
    raise exception 'SEG-01 H-01: authenticated aún puede ejecutar la función';
  end if;
  if not has_function_privilege('service_role', f, 'execute') then
    raise exception 'SEG-01 H-01: service_role perdió el permiso de ejecución';
  end if;
end $$;

commit;

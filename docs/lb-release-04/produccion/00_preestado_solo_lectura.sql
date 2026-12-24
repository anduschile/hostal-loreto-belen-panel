-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | PASO 0: SOLO LECTURA
-- Continuar solo si "resultado" dice APTO. Guardar la fila completa: es la captura previa.
select case when x.n=1 and x.md5='76603a59cbc24b2b83689004474a0159' and x.acl='{postgres=X/postgres}'
             and to_regclass('public.hostal_public_rates') is null and to_regclass('public.hostal_public_rates_history') is null
            then 'APTO' else 'STOP: preestado distinto' end as resultado,
       x.n as firmas, x.md5, x.acl,
       (select count(*) from public.hostal_reservations) as reservas,
       (select count(*) from public.hostal_guests) as huespedes,
       (select count(*) from public.hostal_rooms) as habitaciones,
       x.definicion
from (select count(*) as n, min(md5(pg_get_functiondef(oid))) as md5, min(proacl::text) as acl, min(pg_get_functiondef(oid)) as definicion
      from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request') x;

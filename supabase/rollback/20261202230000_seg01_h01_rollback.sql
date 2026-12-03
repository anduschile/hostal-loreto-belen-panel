-- Reversión de SEG-01 / H-01. NO es una migración: no se aplica automáticamente.
-- Restaura el proacl observado el 02/12/2026 antes del cambio:
--   {=X/postgres, postgres=X/postgres, anon=X/postgres, authenticated=X/postgres, service_role=X/postgres}
-- ADVERTENCIA: ejecutar esta reversión VUELVE A HABILITAR la ejecución anónima de la función
-- (hallazgo H-01: crear solicitudes sin Turnstile ni CORS usando la clave anon pública).
-- NO usar de forma automática ante cualquier incidencia: la API pública usa service_role y no
-- depende de estos permisos, así que un fallo del flujo web casi seguro tiene otra causa.
-- Úsese solo tras descartar otras causas y con decisión expresa; dejarla activa el mínimo tiempo.
-- Reproduce los mismos permisos efectivos; el ORDEN de los elementos de proacl puede diferir del original.

begin;

grant execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) to public;
grant execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) to anon;
grant execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) to authenticated;
grant execute on function public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text) to service_role;

commit;

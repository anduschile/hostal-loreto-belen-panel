-- Compatibilidad del ENVÍO de cotizaciones (reserva por versión) en todas las etapas A–D. Archivo propio de LB-COT-02.
\set ON_ERROR_STOP on
begin;
set local role service_role;
-- Envío con reserva por versión (UPDATE ... WHERE status AND updated_at): válido en TODAS las etapas, también sin ninguna migración
select lb_set('c5', lb_quote('borrador'));
select updated_at::text as cv0 from public.hostal_quotes where id = lb_get('c5') \gset
with u as (update public.hostal_quotes set updated_at = now() where id = lb_get('c5') and status = 'borrador' and updated_at = :'cv0'::timestamptz returning updated_at::text as v) select count(*) as cn, max(v) as cv1 from u \gset
select lb_assert(:cn = 1, 'reserva del envío por versión: se concede sobre la versión leída');
with u as (update public.hostal_quotes set status = 'enviada', valid_until = current_date + 7, sent_at = now() where id = lb_get('c5') and status = 'borrador' and updated_at = :'cv1'::timestamptz returning 1) select count(*) as cn2 from u \gset
select lb_assert(:cn2 = 1, 'confirmación del primer envío (misma versión y estado)');
with u as (update public.hostal_quotes set sent_at = now() where id = lb_get('c5') and status = 'borrador' and updated_at = :'cv1'::timestamptz returning 1) select count(*) as cn3 from u \gset
select lb_assert(:cn3 = 0, 'un segundo envío sobre la misma versión no escribe');
rollback;

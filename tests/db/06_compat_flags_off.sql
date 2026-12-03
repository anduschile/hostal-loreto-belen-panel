-- COMPATIBILIDAD: las consultas y escrituras que el código (nuevo con banderas apagadas, y el actualmente desplegado) hace contra la base,
-- con el rol del servidor, deben funcionar con CUALQUIER esquema: actual (A), +01 (B), +01+02 (C), +01+02+03 (D).
-- Solo usa columnas, tablas y funciones del esquema actual. Se ejecuta dentro de una transacción que se revierte.
\set ON_ERROR_STOP on
begin;
set local role service_role;
select lb_assert((select count(*) from (select * from public.hostal_quotes order by created_at desc limit 200) s) >= 5, 'listado de cotizaciones (select *) funciona');
select lb_assert((select count(*) from public.hostal_quotes) >= 5, 'conteo total de cotizaciones funciona');
select lb_assert((select count(*) from public.hostal_quotes where created_at >= now() - interval '90 days') >= 5
  and (select count(*) from public.hostal_quotes where status='enviada' and valid_until >= current_date) >= 1
  and (select count(*) from public.hostal_quotes where status='vencida' or (status='enviada' and valid_until < current_date)) >= 1, 'consultas de indicadores (solo created_at, status y valid_until)');
select lb_assert((select count(*) from public.hostal_quote_rates) >= 0 and (select count(*) from public.hostal_quote_settings) >= 0, 'tarifas y ajustes del cotizador legibles');
select lb_assert((select status from public.hostal_quotes where company_name='Histórica Aceptada') = 'aceptada', 'cotización histórica «aceptada» sigue legible');
select lb_assert(lb_err($$update public.hostal_quotes set notes = 'nota' where company_name = 'Histórica Aceptada'$$) = '', 'una cotización histórica aceptada admite cambios no comerciales (notas)');
select lb_set('c1', lb_quote('borrador'));
select lb_assert(lb_err(format($$update public.hostal_quotes set total = total, notes = 'x', updated_at = now() where id = %s$$, lb_get('c1'))) = '', 'editar un borrador');
select lb_assert(lb_err(format($$update public.hostal_quotes set status='enviada', valid_until=current_date+7, sent_at=now() where id=%s$$, lb_get('c1'))) = '', 'primer envío (status, valid_until, sent_at)');
select lb_assert(lb_err(format($$update public.hostal_quotes set sent_at=now(), contact_email='otro@example.invalid' where id=%s$$, lb_get('c1'))) = '', 'reenvío (sent_at, contact_email)');
select lb_assert(lb_err(format($$update public.hostal_quotes set status='aceptada' where id=%s$$, lb_get('c1'))) = '', 'aceptación manual (cambio de estado existente) sigue permitida');
select lb_set('c2', lb_quote('enviada'));
select lb_assert(lb_err(format($$update public.hostal_quotes set status='rechazada' where id=%s$$, lb_get('c2'))) = '', 'rechazo manual');
select lb_set('c3', lb_quote('enviada'));
select lb_assert(lb_err(format($$update public.hostal_quotes set status='vencida' where id=%s$$, lb_get('c3'))) = '', 'vencimiento manual');
select lb_set('c4', lb_quote('borrador'));
select lb_assert(lb_err(format($$delete from public.hostal_quotes where id=%s$$, lb_get('c4'))) = '', 'eliminar un borrador');
-- Reservas: lecturas y escrituras SIN las columnas nuevas
select lb_assert((select count(*) from (select * from public.hostal_reservations limit 1000) s) >= 2, 'reservas legibles (select *)');
select lb_assert(lb_err($$insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('CMP-1','pending',current_date+400,current_date+402,1,0,(select id from public.hostal_rooms where code='102'),'INTERNAL')$$) = '', 'crear reserva manual sin columnas nuevas');
select lb_assert(lb_err($$update public.hostal_reservations set check_in=current_date+410, check_out=current_date+412 where code='CMP-1'$$) = '', 'editar fechas de una reserva manual');
select lb_assert(lb_err($$update public.hostal_reservations set status='cancelled' where code='CMP-1'$$) = '', 'cancelar una reserva');
select lb_assert(lb_err($$update public.hostal_reservations set notes='histórica editada' where code='HIST-2'$$) = '', 'una reserva histórica ya solapada sigue siendo editable (sin cambiar sala ni fechas)');
select lb_assert(lb_err($$update public.hostal_rooms set status='mantenimiento' where code='103'$$) = '' and lb_err($$update public.hostal_rooms set status='disponible' where code='103'$$) = '', 'cambiar el estado de una habitación');
select lb_assert((select count(*) from public.hostal_free_rooms(current_date+500, current_date+502)) > 0, 'consulta pública de disponibilidad');
select lb_assert(lb_err($$select * from public.hostal_public_create_request(current_date+520, current_date+522, 'doble', 2, 0, 'Cliente Web Ficticio', 'web@example.invalid', null, null)$$) = '', 'solicitud pública de reserva sigue funcionando');
rollback;

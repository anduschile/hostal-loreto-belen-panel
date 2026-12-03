-- Migración 02: máquina de estados en la base, inmutabilidad, historial append-only y decisión del cliente.
\set ON_ERROR_STOP on
set role service_role;   -- todo lo siguiente ocurre como el servidor (el peor caso: debe ser seguro incluso con service_role)

-- ---- Máquina de estados (vale incluso para service_role) ------------------------------------------------------------
select lb_set('qa', lb_quote('borrador'));
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L where id=%s','aceptada',lb_get('qa'))) like 'P0001:TRANSICION_INVALIDA%', 'borrador -> aceptada rechazado por la base');
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L where id=%s','vencida',lb_get('qa'))) like 'P0001:TRANSICION_INVALIDA%', 'borrador -> vencida rechazado');
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L where id=%s','enviada',lb_get('qa'))) = '', 'borrador -> enviada permitido');
select lb_assert((select first_sent_at is not null from public.hostal_quotes where id=lb_get('qa')), 'first_sent_at se fija al primer envío');
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L where id=%s','borrador',lb_get('qa'))) like 'P0001:TRANSICION_INVALIDA%', 'enviada -> borrador rechazado');
select lb_assert(lb_err(format('update public.hostal_quotes set total=5 where id=%s',lb_get('qa'))) like 'P0001:CONTENIDO_CONGELADO%', 'importes congelados tras el envío');
select lb_assert(lb_err(format('update public.hostal_quotes set lines=%L::jsonb where id=%s','[]',lb_get('qa'))) like 'P0001:CONTENIDO_CONGELADO%', 'líneas congeladas');
select lb_assert(lb_err(format('update public.hostal_quotes set valid_until=current_date+99 where id=%s',lb_get('qa'))) like 'P0001:CONTENIDO_CONGELADO%', 'vigencia congelada (solo se renueva en el primer envío)');
select lb_assert(lb_err(format('update public.hostal_quotes set sent_at=now(), contact_email=%L where id=%s','otro@example.invalid',lb_get('qa'))) = '', 'reenvío: sent_at y destinatario sí cambian');
select lb_assert(lb_err(format('delete from public.hostal_quotes where id=%s',lb_get('qa'))) like 'P0001:ESTADO_INVALIDO%', 'una cotización enviada no se borra');
select lb_assert(lb_err('insert into public.hostal_quotes (company_name, check_in, check_out, status) values (''x'', current_date, current_date+1, ''aceptada'')') like 'P0001:ESTADO_INVALIDO%', 'no se puede insertar ya aceptada');
select lb_assert(lb_err(format('update public.hostal_quotes set conversion_status=%L where id=%s','reservas_generadas',lb_get('qa'))) like 'P0001:CONVERSION_INVALIDA%', 'no se salta la conversión sin aceptación');
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L, accepted_via=%L where id=%s','aceptada','cliente',lb_get('qa'))) = '', 'aceptación (aquí registrada por el servidor)');
select lb_assert((select accepted_via from public.hostal_quotes where id=lb_get('qa')) = 'recepcion', 'sin contexto de cliente, el origen queda «recepcion» (no se puede falsificar «cliente» con un UPDATE)')
  ;
select lb_assert((select conversion_status from public.hostal_quotes where id=lb_get('qa')) = 'pendiente_asignacion', 'aceptar deja la conversión pendiente de asignación');
select lb_assert(lb_err(format('update public.hostal_quotes set status=%L where id=%s','rechazada',lb_get('qa'))) like 'P0001:TRANSICION_INVALIDA%', 'aceptada es terminal');
select lb_assert(lb_err(format('update public.hostal_quotes set accepted_via=%L where id=%s','cliente',lb_get('qa'))) like 'P0001:RESPUESTA_INMUTABLE%', 'el origen de la aceptación no se reescribe');
select lb_assert((select count(*) from public.hostal_quote_events where quote_id=lb_get('qa') and type='aceptada_recepcion') = 1, 'el historial registró la aceptación de recepción (trigger, no omisible)');

-- ---- Historial append-only ---------------------------------------------------------------------------------------------
select lb_assert(lb_err('update public.hostal_quote_events set detail = ''{}''') like '42501:%', 'service_role no tiene UPDATE sobre el historial');
reset role;
select lb_assert(lb_err('update public.hostal_quote_events set detail = ''{}''') like '42501:HISTORIAL_INMUTABLE%', 'ni siquiera el dueño: trigger append-only (UPDATE)');
select lb_assert(lb_err('delete from public.hostal_quote_events') like '42501:HISTORIAL_INMUTABLE%', 'trigger append-only (DELETE)');
select lb_assert(lb_err('truncate public.hostal_quote_events') like '42501:HISTORIAL_INMUTABLE%', 'trigger append-only (TRUNCATE)');

-- ---- Decisión del cliente por enlace -------------------------------------------------------------------------------------
-- datos: tokens ligados a versión y destinatario
select lb_set('q1', lb_quote('enviada'));
select lb_set('t1', (select public.hostal_quote_issue_link(lb_get('q1'), lb_h('tok-1'), lb_h('v1'), lb_h('ana@example.invalid'), now() + interval '30 days', 'user-2')));
select lb_assert(lb_err(format('select public.hostal_quote_issue_link(%s, ''abc'', ''x'', ''y'', now()+interval ''1 day'')', lb_get('q1'))) like '23514:%', 'un hash mal formado no se almacena');
-- el token jamás se almacena: solo su hash
select lb_assert(not exists (select 1 from public.hostal_quote_access_tokens where token_hash = 'tok-1'), 'no existe el token en claro');
-- GET equivalente: leer no cambia nada
select lb_assert((select status from public.hostal_quotes where id=lb_get('q1')) = 'enviada' and (select used_at is null from public.hostal_quote_access_tokens where id=lb_get('t1')), 'consultar la cotización no consume el token ni cambia el estado');

select lb_assert(public.hostal_quote_record_decision(lb_h('tok-inexistente'), lb_h('v1'), 'aceptar') = '{"result":"invalida"}', 'token desconocido -> inválida (respuesta genérica)');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-1'), lb_h('v1'), 'borrar') = '{"result":"invalida"}', 'decisión arbitraria -> inválida');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-1'), lb_h('OTRA-VERSION'), 'aceptar') = '{"result":"conflicto"}', 'versión distinta (la cotización cambió) -> conflicto');
select lb_assert((select status from public.hostal_quotes where id=lb_get('q1')) = 'enviada', '...y no se decidió nada');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-1'), lb_h('v1'), 'aceptar', null, '{"ip_hash":"abc","ua_hash":"def","email":"secreto@example.invalid"}') = '{"result":"registrada","decision":"aceptar","conversion":"pendiente_asignacion"}', 'aceptación válida registrada');
select lb_assert((select status||'/'||accepted_via||'/'||conversion_status from public.hostal_quotes where id=lb_get('q1')) = 'aceptada/cliente/pendiente_asignacion', 'estado, origen «cliente» y conversión pendiente');
select lb_assert((select used_at is not null from public.hostal_quote_access_tokens where id=lb_get('t1')), 'el token queda usado');
select lb_assert((select detail ? 'email' from public.hostal_quote_events where quote_id=lb_get('q1') and type='aceptada_cliente') is false, 'el evento NO conserva claves no permitidas (sin datos personales)');
select lb_assert((select detail->>'firma_electronica_certificada' from public.hostal_quote_events where quote_id=lb_get('q1') and type='aceptada_cliente') = 'false', 'el evento declara que NO es firma electrónica certificada');
select lb_assert((select actor from public.hostal_quote_events where quote_id=lb_get('q1') and type='aceptada_cliente') = 'cliente', 'actor = cliente');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-1'), lb_h('v1'), 'aceptar') = '{"result":"ya_respondida","decision":"aceptar"}', 'doble aceptación: idempotente («ya respondida»)');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-1'), lb_h('v1'), 'rechazar', 'cambié de idea') = '{"result":"ya_respondida","decision":"aceptar"}', 'rechazar después de aceptar no cambia nada');
select lb_assert((select count(*) from public.hostal_quote_events where quote_id=lb_get('q1') and type like 'aceptada%') = 1, 'un solo evento de aceptación');

-- rechazo con motivo saneado y recortado
select lb_set('q2', lb_quote('enviada'));
select public.hostal_quote_issue_link(lb_get('q2'), lb_h('tok-2'), lb_h('v2'), lb_h('x'), now() + interval '30 days');
select lb_assert((public.hostal_quote_record_decision(lb_h('tok-2'), lb_h('v2'), 'rechazar', E'  precio\u0007 alto  '||repeat('x',600)))->>'result' = 'registrada', 'rechazo registrado');
select lb_assert((select status||'/'||coalesce(accepted_via,'-')||'/'||conversion_status||'/'||char_length(rejection_reason) from public.hostal_quotes where id=lb_get('q2')) = 'rechazada/-/sin_reservas/500', 'rechazo: sin origen de aceptación, sin conversión, motivo recortado a 500');
select lb_assert((select rejection_reason not like '%'||chr(7)||'%' and rejection_reason like 'precio alto%' from public.hostal_quotes where id=lb_get('q2')), 'motivo sin caracteres de control');

-- revocado, vencido, estadía pasada, versión
select lb_set('q3', lb_quote('enviada'));
select lb_set('t3', public.hostal_quote_issue_link(lb_get('q3'), lb_h('tok-3'), lb_h('v3'), lb_h('x'), now() + interval '30 days'));
select public.hostal_quote_revoke_link(lb_get('t3'));
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-3'), lb_h('v3'), 'aceptar') = '{"result":"invalida"}', 'token revocado -> inválida');
select lb_set('q4', lb_quote('enviada'));
select public.hostal_quote_issue_link(lb_get('q4'), lb_h('tok-4'), lb_h('v4'), lb_h('x'), now() + interval '2 days');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-4'), lb_h('v4'), 'aceptar', null, '{}', now() + interval '3 days') = '{"result":"invalida"}', 'token expirado -> inválida');
select lb_set('q5', lb_quote('enviada', current_date + 2));
select public.hostal_quote_issue_link(lb_get('q5'), lb_h('tok-5'), lb_h('v5'), lb_h('x'), now() + interval '30 days');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-5'), lb_h('v5'), 'aceptar', null, '{}', now() + interval '5 days') = '{"result":"vencida"}', 'vigencia superada (hora de Chile) -> vencida');
select lb_assert((select status from public.hostal_quotes where id=lb_get('q5')) = 'enviada', '...y la base no cambió (vencimiento perezoso)');
select lb_set('q6', lb_quote('enviada', current_date + 60));
select public.hostal_quote_issue_link(lb_get('q6'), lb_h('tok-6'), lb_h('v6'), lb_h('x'), now() + interval '90 days');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-6'), lb_h('v6'), 'aceptar', null, '{}', now() + interval '40 days') = '{"result":"vencida"}', 'estadía ya iniciada -> no se acepta');
select lb_assert(lb_err(format('select public.hostal_quote_issue_link(%s, %L, %L, %L, now()+interval ''1 day'')', lb_get('q1'), lb_h('t-x'), lb_h('v'), lb_h('x'))) like 'P0001:ESTADO_INVALIDO%', 'no se emiten enlaces para una cotización aceptada');
select lb_assert(lb_err(format('select public.hostal_quote_issue_link(%s, %L, %L, %L, now()+interval ''1 day'')', lb_get('q2'), lb_h('t-y'), lb_h('v'), lb_h('x'))) like 'P0001:ESTADO_INVALIDO%', 'ni para una rechazada');

-- reemplazo de enlaces
select lb_set('q7', lb_quote('enviada'));
select lb_set('t7a', public.hostal_quote_issue_link(lb_get('q7'), lb_h('tok-7a'), lb_h('v7'), lb_h('x'), now() + interval '30 days'));
select lb_set('t7b', public.hostal_quote_issue_link(lb_get('q7'), lb_h('tok-7b'), lb_h('v7'), lb_h('x'), now() + interval '30 days'));
select lb_assert(public.hostal_quote_replace_links(lb_get('q7'), lb_get('t7b')) = 1, 'el reenvío revoca el enlace anterior');
select lb_assert(public.hostal_quote_record_decision(lb_h('tok-7a'), lb_h('v7'), 'aceptar') = '{"result":"invalida"}', 'el enlace reemplazado ya no sirve');
select lb_assert((public.hostal_quote_record_decision(lb_h('tok-7b'), lb_h('v7'), 'aceptar'))->>'result' = 'registrada', 'el enlace nuevo sí');

-- cotización antigua aceptada ANTES del flujo: nunca convertible (origen NULL)
alter table public.hostal_quotes disable trigger hostal_quotes_guard_trg;
alter table public.hostal_quotes disable trigger hostal_quotes_log_decision_trg;
insert into public.hostal_quotes (company_name, check_in, check_out, lines, net, iva, total, valid_until, status)
  values ('Antigua Ficticia', current_date+30, current_date+33, '[{"occupancy":"doble","rooms":1,"nights":3}]', 100000, 19000, 119000, current_date+5, 'aceptada');
select lb_set('q_legacy', (select max(id) from public.hostal_quotes));
alter table public.hostal_quotes enable trigger hostal_quotes_guard_trg;
alter table public.hostal_quotes enable trigger hostal_quotes_log_decision_trg;
select lb_assert((select accepted_via is null and conversion_status = 'sin_reservas' from public.hostal_quotes where id=lb_get('q_legacy')), 'la cotización antigua quedó sin origen y sin conversión');
select lb_assert(lb_err(format('update public.hostal_quotes set conversion_status=%L where id=%s','pendiente_asignacion',lb_get('q_legacy'))) like 'P0001:CONVERSION_INVALIDA%', 'la antigua no puede iniciar conversión');

-- permisos de las RPC: solo service_role
set role authenticated;
select lb_assert(lb_err(format('select public.hostal_quote_record_decision(%L,%L,%L)', lb_h('tok-1'), lb_h('v1'), 'aceptar')) like '42501:%', 'authenticated NO puede ejecutar la RPC de decisión');
select lb_assert(lb_err('select public.hostal_quote_issue_link(1, ''a'', ''b'', ''c'', now())') like '42501:%', 'authenticated NO puede emitir enlaces');
select lb_assert(lb_err('select * from public.hostal_quote_access_tokens') like '42501:%', 'authenticated NO lee tokens');
select lb_assert(lb_err('select * from public.hostal_quote_events') like '42501:%', 'authenticated NO lee el historial');
reset role;
set role anon;
select lb_assert(lb_err(format('select public.hostal_quote_record_decision(%L,%L,%L)', lb_h('tok-1'), lb_h('v1'), 'aceptar')) like '42501:%', 'anon NO puede ejecutar la RPC de decisión');
reset role;

-- ---- Avisos por correo: reclamo atómico (una vez por cotización y tipo) y permisos -------------------------------------------
select lb_set('qn', lb_quote('enviada'));
set role service_role;
select lb_assert(public.hostal_quote_notification_claim(lb_get('qn'), 'aceptacion_cliente') = true, 'el primer reclamo de un aviso se concede');
select lb_assert(public.hostal_quote_notification_claim(lb_get('qn'), 'aceptacion_cliente') = false, 'el segundo reclamo del MISMO aviso se niega (sin duplicados)');
select lb_assert(public.hostal_quote_notification_claim(lb_get('qn'), 'aceptacion_interna') = true, 'otro tipo de aviso para la misma cotización sí se concede');
select lb_assert(lb_err(format('select public.hostal_quote_notification_claim(%s, %L)', lb_get('qn'), 'tipo_inventado')) like 'P0001:TIPO_INVALIDO%', 'solo tipos de aviso conocidos');
select lb_assert(lb_err(format('select public.hostal_quote_notification_result(%s, %L, %L)', lb_get('qn'), 'aceptacion_cliente', 'inventado')) like 'P0001:RESULTADO_INVALIDO%', 'solo resultados conocidos');
select public.hostal_quote_notification_result(lb_get('qn'), 'aceptacion_cliente', 'fallido', null, 'Resend caído');
select lb_assert((select detail->>'result' from public.hostal_quote_events where quote_id = lb_get('qn') and type = 'notificacion_resultado') = 'fallido', 'el resultado queda en el historial append-only');
select lb_assert(lb_err(format('update public.hostal_quote_events set detail = ''{}'' where quote_id = %s', lb_get('qn'))) like 'P0001:%' or lb_err(format('update public.hostal_quote_events set detail = ''{}'' where quote_id = %s', lb_get('qn'))) like '%:%', 'el historial de avisos no se puede modificar');
reset role;
set role authenticated;
select lb_assert(lb_err(format('select public.hostal_quote_notification_claim(%s, %L)', lb_get('qn'), 'rechazo_interna')) like '42501:%', 'authenticated NO puede reclamar avisos');
reset role;
set role anon;
select lb_assert(lb_err(format('select public.hostal_quote_notification_result(%s, %L, %L)', lb_get('qn'), 'rechazo_interna', 'enviado')) like '42501:%', 'anon NO puede registrar resultados de avisos');
reset role;

-- LB-EMP-01A / LB-EMP-02A en BASE AISLADA, con datos FICTICIOS. Se ejecuta con el esquema de producción actual + E01 (SIN las migraciones 02/03 de LB-COT-02).
-- Cubre: condiciones por empresa, copia por operación, referencias, tablero, check-out, históricas, roles y privilegios.
\set ON_ERROR_STOP on
set role service_role;

-- Empresas ficticias (por id; los nombres nunca se usan para decidir nada)
insert into public.hostal_companies (name) values ('Emp A sin OC'), ('Emp B con OC'), ('Emp C OC o HES'), ('Emp D OC y HES'), ('Emp E con CECO'), ('Emp F sin config'), ('Emp G seguimiento solo');
create or replace function pg_temp.cid(p text) returns bigint language sql as $$ select id from public.hostal_companies where name = p $$;

-- Configuración (RPC): A seguimiento sin requisitos; B [oc]; C [oc|hes]; D [oc],[hes]; E ceco; F nada; G seguimiento + ceco + oc
select lb_assert((public.hostal_emp_set_company_terms(pg_temp.cid('Emp A sin OC'), '{"doc_tracking":true}', '[]', 'test')->>'version')::int = 1, 'A: seguimiento sin documentos requeridos (no se asume OC)');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp B con OC'), '{"doc_tracking":true}', '[["oc"]]', 'test');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp C OC o HES'), '{"doc_tracking":true}', '[["oc","hes"]]', 'test');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp D OC y HES'), '{"doc_tracking":true}', '[["oc"],["hes"]]', 'test');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp E con CECO'), '{"doc_tracking":true,"ceco_required":true}', '[]', 'test');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp G seguimiento solo'), '{"doc_tracking":true,"ceco_required":true,"internal_quote":true,"direct_booking":true,"pending_roster_allowed":true}', '[["oc"]]', 'test');
select lb_assert((select count(*) from public.hostal_company_terms where company_id = pg_temp.cid('Emp F sin config')) = 0, 'una empresa sin configuración no tiene fila: ningún tratamiento especial por omisión');
select lb_assert((select count(*) from public.hostal_company_terms where pending_roster_allowed) = 1, 'la nómina pendiente solo está activa donde se configuró explícitamente');

-- Validaciones de la configuración
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(999999, '{}', '[]', 'x')$$) like 'P0002:EMPRESA_NO_EXISTE%', 'empresa inexistente: rechazada');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"nombre":"x"}', '[]', 'x')$$) like '22023:TERMINOS_INVALIDOS%', 'clave desconocida en términos: rechazada');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":"si"}', '[]', 'x')$$) like '22023:TERMINOS_INVALIDOS%', 'booleano mal tipado: rechazado');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":false}', '[["oc"]]', 'x')$$) like '22023:REQUISITOS_SIN_SEGUIMIENTO%', 'requisitos sin seguimiento activo: rechazado');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":true}', '[["factura"]]', 'x')$$) like '22023:GRUPOS_INVALIDOS%', 'una factura no es un requisito comercial configurable');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":true}', '[["oc","oc"]]', 'x')$$) like '22023:GRUPOS_INVALIDOS%', 'alternativas repetidas: rechazadas');
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":true}', '[["oc"],["hes"],["otro_respaldo"],["oc"],["hes"],["oc"]]', 'x')$$) like '22023:GRUPOS_INVALIDOS%', 'más de 5 grupos: rechazado');
select lb_assert((select count(*) from public.hostal_company_terms_log) = 6, 'cada cambio de configuración queda en el historial');
select lb_assert((select count(distinct group_no) from public.hostal_company_doc_groups where company_id = pg_temp.cid('Emp D OC y HES')) = 2, 'D: dos grupos conjuntos');

-- Reservas ficticias. Salidas lejanas; una habitación por reserva de prueba para no chocar con la guarda de inventario.
create or replace function pg_temp.res(p_code text, p_company text, p_status text, p_in int, p_out int, p_room text, p_guest text default 'FICT-001', p_ful text default 'INTERNAL') returns bigint language sql as $$
  insert into public.hostal_reservations (code, status, check_in, check_out, adults, children, room_id, guest_id, company_id, fulfillment_type)
  values (p_code, p_status, current_date + p_in, current_date + p_out, 1, 0, (select id from public.hostal_rooms where code = p_room),
          (select id from public.hostal_guests where document_number = p_guest), pg_temp.cid(p_company), p_ful) returning id $$;
select lb_set('rA', pg_temp.res('E-A', 'Emp A sin OC', 'confirmed', 900, 902, '101'));
select lb_set('rB', pg_temp.res('E-B', 'Emp B con OC', 'confirmed', 900, 902, '102'));
select lb_set('rC', pg_temp.res('E-C', 'Emp C OC o HES', 'confirmed', 900, 902, '103'));
select lb_set('rD', pg_temp.res('E-D', 'Emp D OC y HES', 'confirmed', 900, 902, '201'));
select lb_set('rE', pg_temp.res('E-E', 'Emp E con CECO', 'confirmed', 900, 902, '301'));
select lb_set('rF', pg_temp.res('E-F', 'Emp F sin config', 'confirmed', 900, 902, '401'));
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where reservation_id in (lb_get('rA'),lb_get('rB'),lb_get('rC'),lb_get('rD'),lb_get('rE'))) = 5, 'las 5 reservas de empresas con seguimiento reciben su copia de condiciones al crearse (origen «alta»)');
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where reservation_id = lb_get('rF')) = 0, 'empresa sin configuración: la reserva no tiene copia');
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where origin <> 'alta' ) = 0, 'todas las copias automáticas son de origen «alta»');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rA'))), 'A (no requiere OC): sin pendientes');
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rB'))), 'B (requiere OC): pendiente');
select lb_assert(not (public.hostal_emp_missing(lb_get('rF'))->>'tracked')::boolean, 'F: sin seguimiento (no controlada)');

-- Las condiciones de la operación se conservan aunque cambie la empresa después
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp A sin OC'), '{"doc_tracking":true,"ceco_required":true}', '[["oc"]]', 'test');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rA'))), 'cambiar la configuración de A NO altera la operación ya acordada');
select lb_set('rA2', pg_temp.res('E-A2', 'Emp A sin OC', 'confirmed', 910, 912, '101'));
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rA2'))), 'la operación nueva sí usa las condiciones nuevas (OC + CECO)');
select lb_assert((select company_terms_version from public.hostal_reservation_doc_terms where reservation_id = lb_get('rA')) = 1
  and (select company_terms_version from public.hostal_reservation_doc_terms where reservation_id = lb_get('rA2')) = 2, 'cada copia recuerda la versión de la empresa con que se acordó');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp A sin OC'), '{"doc_tracking":true}', '[]', 'test');   -- vuelve a la configuración inicial (versión 3)

-- Registro de documentos: B requiere OC
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', 'OC-FICT-100', current_date, null, null, null, 'tester')->>'result' = 'creada', 'B: se registra la OC');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rB'))), 'B: registrar la OC elimina el pendiente');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', '  oc-fict-100 ', current_date, null, null, null, 'tester')->>'result' = 'duplicada', 'B: misma OC (mayúsculas/espacios) no se duplica');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rB')) = 1, 'B: un solo registro');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', 'OC-FICT-101', current_date, null, null, null, 'tester')->>'result' = 'creada', 'B: pueden existir varias OC distintas');
-- invalidar reactiva el pendiente solo cuando ya no queda ninguna vigente
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rB') and status = 'vigente') = 2, 'B: dos OC vigentes');
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reference = 'OC-FICT-100'), 'Número mal digitado', 'tester');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rB'))), 'B: invalidar una OC con otra vigente no reactiva la alerta');
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reference = 'OC-FICT-101'), 'Documento anulado por la empresa', 'tester');
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rB'))), 'B: invalidar la última OC vigente reactiva el pendiente');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', 'OC-FICT-100', current_date, null, null, null, 'tester')->>'result' = 'creada', 'B: tras invalidar, la misma referencia puede registrarse de nuevo (índice parcial sobre vigentes)');
select lb_assert(public.lb_err($$select public.hostal_emp_invalidate_doc_ref(1, 'ok', 'x')$$) like '22023:MOTIVO_INVALIDO%', 'invalidar exige motivo (≥5 caracteres)');
select lb_assert(public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reference = 'OC-FICT-101'), 'Documento anulado por la empresa', 'tester')->>'result' = 'ya_invalidado', 'invalidar dos veces es idempotente');

-- C: OC o HES (alternativos)
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rC'))), 'C: sin documentos, pendiente');
select public.hostal_emp_add_doc_ref(lb_get('rC'), 'hes', 'HES-FICT-1', null, null, null, null, 'tester');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rC'))), 'C: la HES basta (alternativa a la OC)');
select lb_assert((select doc_date from public.hostal_doc_refs where reference = 'HES-FICT-1') = current_date, 'sin fecha informada: se usa la de recepción (hoy)');

-- D: OC y HES (conjuntos)
select public.hostal_emp_add_doc_ref(lb_get('rD'), 'oc', 'OC-FICT-D', null, null, null, null, 'tester');
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rD'))) and (public.hostal_emp_missing(lb_get('rD'))->'commercial_missing') = '[["hes"]]'::jsonb, 'D: con solo la OC sigue faltando la HES (y solo ella)');
select public.hostal_emp_add_doc_ref(lb_get('rD'), 'hes', 'HES-FICT-D', null, null, null, null, 'tester');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rD'))), 'D: con OC y HES queda completo');

-- E: CECO por pasajero (el CECO no es un documento de autorización)
select lb_assert((public.hostal_emp_missing(lb_get('rE'))->>'ceco_missing')::boolean and jsonb_array_length(public.hostal_emp_missing(lb_get('rE'))->'commercial_missing') = 0, 'E: falta el CECO y no hay documentos comerciales requeridos');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'ceco','CC-100',null,null,%s,null,'x')$$, lb_get('rE'), (select id from public.hostal_guests where document_number='FICT-002'))) like '22023:PASAJERO_NO_PERTENECE%', 'CECO de un pasajero que no pertenece a la reserva: rechazado');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rE'), 'ceco', 'CC-100', null, null, (select id from public.hostal_guests where document_number='FICT-001'), null, 'tester')->>'result' = 'creada', 'E: CECO registrado para el titular');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rE'))), 'E: el CECO cubre su requisito');
-- acompañante identificado de la reserva: puede tener su propio CECO
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Huesped Ficticio Dos','document','FICT-002','guest_id',(select id from public.hostal_guests where document_number='FICT-002'))) where id = lb_get('rE');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rE'), 'ceco', 'CC-200', null, null, (select id from public.hostal_guests where document_number='FICT-002'), null, 'tester')->>'result' = 'creada', 'E: CECO por pasajero (acompañante identificado) con otro valor');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rE') and kind = 'ceco') = 2, 'E: dos CECO, uno por pasajero');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rE'), 'ceco', 'CC-100', null, null, (select id from public.hostal_guests where document_number='FICT-002'), null, 'tester')->>'result' = 'creada', 'E: el mismo CECO en otro pasajero es otro registro (alcance distinto)');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rE'), 'ceco', 'CC-100', null, null, (select id from public.hostal_guests where document_number='FICT-001'), null, 'tester')->>'result' = 'duplicada', 'E: el mismo CECO en el mismo pasajero es duplicado');

-- Diferenciación de categorías y procedencias
select lb_assert((select category from public.hostal_doc_refs where reference = 'OC-FICT-100' limit 1) = 'autorizacion_comercial' and (select category from public.hostal_doc_refs where reference = 'CC-200') = 'centro_costo', 'el CECO es de categoría distinta a un documento de autorización comercial');
select public.hostal_emp_add_doc_ref(lb_get('rB'), 'factura', 'F-FICT-1', null, null, null, null, 'tester');
select public.hostal_emp_add_doc_ref(lb_get('rB'), 'constancia_alojamiento', 'CONST-1', null, null, null, null, 'tester');
select lb_assert((select category from public.hostal_doc_refs where reference = 'F-FICT-1') = 'tributario' and (select origin from public.hostal_doc_refs where reference = 'F-FICT-1') = 'tributario_externo', 'la factura registrada es respaldo TRIBUTARIO de procedencia externa');
select lb_assert((select category from public.hostal_doc_refs where reference = 'CONST-1') = 'respaldo_administrativo' and (select origin from public.hostal_doc_refs where reference = 'CONST-1') = 'hostal', 'la constancia es respaldo ADMINISTRATIVO del hostal');
select lb_assert((select invoice_status from public.hostal_reservations where id = lb_get('rB')) = 'pending', 'registrar una factura/OC/constancia NO marca la reserva como facturada');
select lb_assert((public.hostal_emp_missing(lb_get('rB'))->>'tax_pending')::boolean, 'la situación tributaria sigue pendiente y se informa APARTE de los pendientes comerciales');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','OC-X',null,'tributario_externo',null,null,'x')$$, lb_get('rB'))) like '22023:PROCEDENCIA_INVALIDA%', 'una OC no puede declararse de procedencia tributaria');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'factura','F-2',null,'empresa',null,null,'x')$$, lb_get('rB'))) like '22023:PROCEDENCIA_INVALIDA%', 'una factura no puede declararse de procedencia «empresa»');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'cotizacion','Q-1',null,null,null,null,'x')$$, lb_get('rB'))) like '22023:TIPO_INVALIDO%', 'una cotización NO es un tipo de documento: no puede satisfacer un requisito');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'guia_despacho_externa','G-1',null,null,null,null,'x')$$, lb_get('rB'))) = '', 'la guía de despacho solo se registra como referencia externa (sin emisión)');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','',null,null,null,null,'x')$$, lb_get('rB'))) like '22023:REFERENCIA_INVALIDA%', 'referencia vacía: rechazada');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','%s',null,null,null,null,'x')$$, lb_get('rB'), repeat('A', 81))) like '22023:REFERENCIA_INVALIDA%', 'referencia de más de 80 caracteres: rechazada');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','OC-F',current_date+30,null,null,null,'x')$$, lb_get('rB'))) like '22023:FECHA_INVALIDA%', 'fecha futura lejana: rechazada');

-- Una cotización interna (aceptada, de la misma empresa) tampoco satisface un requisito documental
select lb_set('rQ', pg_temp.res('E-Q', 'Emp B con OC', 'confirmed', 920, 922, '101'));
select lb_set('q1', lb_quote('aceptada'));
-- (la vinculación quote_id llega con la migración 03 de LB-COT-02; esta rama no la exige: solo se vincula si la columna existe)
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'hostal_reservations' and column_name = 'quote_id') then
    execute format('update public.hostal_reservations set quote_id = %s, quote_item_key = %L where id = %s', lb_get('q1'), 'L0-R0-S0', lb_get('rQ'));
  end if;
end $$;
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rQ'))), 'reserva con cotización aceptada de la empresa (vinculada si existe quote_id): el documento recibido de la empresa sigue pendiente');

-- Reservas que no son servicio efectivo
select lb_set('rX1', pg_temp.res('E-X1', 'Emp B con OC', 'cancelled', 930, 932, '101'));
select lb_set('rX2', pg_temp.res('E-X2', 'Emp B con OC', 'pending',   930, 932, '102'));
select lb_set('rX3', pg_temp.res('E-X3', 'Emp B con OC', 'rechazada', 930, 932, '103'));
select lb_set('rX4', pg_temp.res('E-X4', 'Emp B con OC', 'blocked',   930, 932, '201'));
insert into public.hostal_reservations (code,status,check_in,check_out,adults,children,room_id,guest_id,company_id,fulfillment_type,external_lodging_name) values
  ('E-X5','confirmed',current_date+930,current_date+932,1,0,null,(select id from public.hostal_guests where document_number='FICT-001'),pg_temp.cid('Emp B con OC'),'EXTERNAL','Hostal Externo Ficticio');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where code in ('E-X1','E-X2','E-X3','E-X4','E-X5')) = 0, 'canceladas, pendientes, rechazadas, bloqueadas y derivaciones externas quedan fuera del tablero');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','OC-Z',null,null,null,null,'x')$$, lb_get('rX1'))) like '22023:RESERVA_NO_APLICA%', 'no se registran documentos en una reserva cancelada');

-- Tablero: horizonte, cambio de fecha de salida y reservas ya retiradas (B queda otra vez sin OC vigente)
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reservation_id = lb_get('rB') and kind = 'oc' and status = 'vigente' limit 1), 'Documento reemplazado por la empresa', 'tester');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'E-B') = 0, 'salida en más de 48 h: fuera del horizonte del tablero');
update public.hostal_reservations set check_out = current_date + 2, check_in = current_date where id = lb_get('rB');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'E-B') = 1, 'cambio de fecha de salida: la reserva entra al horizonte (se recalcula, sin tareas programadas)');
update public.hostal_reservations set check_out = current_date + 40, check_in = current_date + 38 where id = lb_get('rB');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'E-B') = 0, 'y vuelve a salir si la salida se aplaza');
select public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', 'OC-FICT-RES', null, null, null, null, 'tester');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where code = 'E-B') = 0, 'registrar la OC saca la reserva del tablero');
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reference = 'OC-FICT-RES'), 'Se registró en la reserva equivocada', 'tester');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where code = 'E-B') = 1, 'invalidar reactiva la alerta');
select lb_assert((select tax_pending from public.hostal_emp_doc_control(current_date + 2000) where code = 'E-B'), 'el tablero informa la situación tributaria por separado');

-- Check-out
select lb_assert(public.hostal_emp_checkout_review(lb_get('rA'), false, null, 'tester')->>'result' = 'completo', 'check-out con documentación completa (A no requiere nada): continúa sin observación');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rF'), false, null, 'tester')->>'result' = 'completo', 'check-out de empresa sin seguimiento: continúa sin observación');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rB'), false, null, 'tester')->>'result' = 'requiere_revision', 'check-out con pendientes y sin revisión: se exige revisar');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rB'), true, 'corto', 'tester')->>'result' = 'requiere_revision', 'revisión sin observación suficiente (≥10 caracteres): se exige');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rB'), false, 'La empresa enviará la OC después', 'tester')->>'result' = 'requiere_revision', 'observación sin marcar la revisión: se exige');
select lb_assert((select count(*) from public.hostal_emp_events where event = 'checkout_review') = 0, 'los intentos rechazados no registran revisión');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rB'), true, 'La empresa enviará la OC mañana', 'tester')->>'result' = 'revisado', 'check-out con pendientes + revisión + observación: continúa');
select lb_assert((select detail->>'justification' from public.hostal_emp_events where event = 'checkout_review' and reservation_id = lb_get('rB')) = 'La empresa enviará la OC mañana'
  and (select actor_ref from public.hostal_emp_events where event = 'checkout_review' and reservation_id = lb_get('rB')) = 'tester'
  and (select jsonb_array_length(detail->'missing'->'commercial_missing') from public.hostal_emp_events where event = 'checkout_review' and reservation_id = lb_get('rB')) = 1, 'se registran usuario, documentación faltante y justificación');
update public.hostal_reservations set status = 'checked_out', check_in = current_date - 3, check_out = current_date - 1 where id = lb_get('rB');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where code = 'E-B' and status = 'checked_out') = 1, 'la reserva retirada (checked_out) conserva su alerta hasta regularizarse');
select public.hostal_emp_add_doc_ref(lb_get('rB'), 'oc', 'OC-TARDIA', null, null, null, null, 'tester');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where code = 'E-B' and (jsonb_array_length(commercial_missing) > 0 or ceco_missing or company_review)) = 0, 'registrar la OC después del check-out regulariza el pendiente documental (la facturación sigue su propio seguimiento)');

-- Ajuste justificado de requisitos (por operación)
select lb_assert(public.lb_err(format($$select public.hostal_emp_adjust_reservation_terms(%s,true,false,'[]','corto','x')$$, lb_get('rD'))) like '22023:MOTIVO_INVALIDO%', 'ajustar requisitos exige motivo (≥10 caracteres)');
select lb_set('rD2', pg_temp.res('E-D2', 'Emp D OC y HES', 'confirmed', 940, 942, '101'));
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rD2'))), 'D2: pendiente OC y HES');
select public.hostal_emp_adjust_reservation_terms(lb_get('rD2'), true, false, '[["oc"]]', 'Convenio de excepción para este evento', 'tester');
select lb_assert(public.hostal_emp_missing(lb_get('rD2'))->'commercial_missing' = '[["oc"]]'::jsonb, 'el ajuste cambia solo esa operación (ahora solo OC)');
select lb_assert((select count(*) from public.hostal_company_doc_groups where company_id = pg_temp.cid('Emp D OC y HES')) = 2, 'la configuración de la empresa no cambió');
select lb_assert((select detail->>'reason' from public.hostal_emp_events where event = 'terms_adjusted' and reservation_id = lb_get('rD2')) = 'Convenio de excepción para este evento', 'el ajuste queda en el historial con su motivo');

-- Revisión histórica: reservas anteriores a la activación no tienen copia y no alertan
select lb_set('rH', pg_temp.res('E-H', 'Emp F sin config', 'confirmed', 950, 952, '101'));   -- empresa F aún sin seguimiento: sin copia
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp F sin config'), '{"doc_tracking":true}', '[["oc"]]', 'test');
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where reservation_id = lb_get('rH')) = 0, 'activar seguimiento después NO crea copia retroactiva (no hay alertas masivas sobre lo anterior)');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where code = 'E-H') = 0, 'la reserva histórica sin revisar no aparece en el tablero');
select lb_assert(public.hostal_emp_incorporate_historical(lb_get('rH'), 'tester')->>'result' = 'incorporada', 'la revisión histórica explícita la incorpora');
select lb_assert((select origin from public.hostal_reservation_doc_terms where reservation_id = lb_get('rH')) = 'revision_historica', 'con origen «revision_historica»');
select lb_assert(public.hostal_emp_incorporate_historical(lb_get('rH'), 'tester')->>'result' = 'ya_incorporada', 'incorporar dos veces es idempotente');
insert into public.hostal_companies (name) values ('Emp H sin config');
select lb_set('rHX', pg_temp.res('E-HX', 'Emp H sin config', 'cancelled', 970, 972, '101'));
select lb_assert(public.lb_err(format($$select public.hostal_emp_incorporate_historical(%s,'x')$$, lb_get('rHX'))) like '22023:RESERVA_NO_APLICA%', 'no se incorpora una reserva cancelada');
select lb_set('rHY', pg_temp.res('E-HY', 'Emp H sin config', 'confirmed', 975, 977, '101'));
select lb_assert(public.hostal_emp_incorporate_historical(lb_get('rHY'), 'tester')->>'result' = 'empresa_sin_seguimiento', 'incorporar una reserva de empresa sin seguimiento: no hace nada y lo informa');
-- Reservas históricas sembradas antes (sin empresa): sin copia y sin efecto
select lb_assert((select count(*) from public.hostal_reservation_doc_terms t join public.hostal_reservations r on r.id = t.reservation_id where r.code like 'HIST-%') = 0, 'las reservas históricas ficticias no tienen copia ni se alteran');
select lb_assert((select count(*) from public.hostal_reservations where code like 'HIST-%') = 2, 'las reservas históricas siguen intactas');

-- Cambio de empresa (trigger): sin documentos vigentes se rehace la copia con la nueva empresa
select lb_set('rM', pg_temp.res('E-M', 'Emp C OC o HES', 'confirmed', 960, 962, '102'));
select lb_assert((select company_id from public.hostal_reservation_doc_terms where reservation_id = lb_get('rM')) = pg_temp.cid('Emp C OC o HES'), 'M: copia de la empresa original');
update public.hostal_reservations set company_id = pg_temp.cid('Emp D OC y HES') where id = lb_get('rM');
select lb_assert((select company_id from public.hostal_reservation_doc_terms where reservation_id = lb_get('rM')) = pg_temp.cid('Emp D OC y HES') and (select origin from public.hostal_reservation_doc_terms where reservation_id = lb_get('rM')) = 'cambio_empresa', 'M: cambio de empresa sin documentos => condiciones de la nueva empresa');
select public.hostal_emp_add_doc_ref(lb_get('rM'), 'oc', 'OC-M', null, null, null, null, 'tester');
update public.hostal_reservations set company_id = pg_temp.cid('Emp C OC o HES') where id = lb_get('rM');
select lb_assert((select company_id from public.hostal_reservation_doc_terms where reservation_id = lb_get('rM')) = pg_temp.cid('Emp D OC y HES'), 'M: con documentos vigentes, el cambio de empresa NO reescribe las condiciones (requiere ajuste justificado)');

-- Historial append-only
select lb_assert(public.lb_err($$update public.hostal_emp_events set actor_ref = 'x'$$) like '42501:%', 'service_role no modifica el historial (sin privilegio)');
reset role;
select lb_assert(public.lb_err($$update public.hostal_emp_events set actor_ref = 'x'$$) like '42501:hostal_emp_events es append-only%', 'ni siquiera el propietario modifica el historial (trigger)');
select lb_assert(public.lb_err($$delete from public.hostal_emp_events$$) like '42501:hostal_emp_events es append-only%', 'ni lo borra');
select lb_assert(public.lb_err($$truncate public.hostal_emp_events$$) like '42501:hostal_emp_events es append-only%', 'ni lo trunca');

-- Privilegios: clientes y service_role
select lb_assert(not has_table_privilege('anon', t, 'SELECT') and not has_table_privilege('authenticated', t, 'SELECT') and not has_table_privilege('authenticated', t, 'INSERT') and not has_table_privilege('authenticated', t, 'UPDATE') and not has_table_privilege('authenticated', t, 'DELETE'),
  'sin acceso directo para anon/authenticated: ' || t)
  from unnest(array['public.hostal_company_terms','public.hostal_company_doc_groups','public.hostal_company_terms_log','public.hostal_reservation_doc_terms','public.hostal_doc_refs','public.hostal_emp_events']) t;
select lb_assert(has_table_privilege('service_role', t, 'SELECT') and not has_table_privilege('service_role', t, 'INSERT') and not has_table_privilege('service_role', t, 'UPDATE') and not has_table_privilege('service_role', t, 'DELETE'),
  'service_role solo LEE; escribe únicamente por RPC: ' || t)
  from unnest(array['public.hostal_company_terms','public.hostal_company_doc_groups','public.hostal_company_terms_log','public.hostal_reservation_doc_terms','public.hostal_doc_refs','public.hostal_emp_events']) t;
select lb_assert((select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('hostal_company_terms','hostal_company_doc_groups','hostal_company_terms_log','hostal_reservation_doc_terms','hostal_doc_refs','hostal_emp_events') and c.relrowsecurity) = 6, 'las 6 tablas nuevas tienen RLS activo');
select lb_assert((select count(*) from pg_policies where tablename in ('hostal_company_terms','hostal_company_doc_groups','hostal_company_terms_log','hostal_reservation_doc_terms','hostal_doc_refs','hostal_emp_events')) = 0, 'sin políticas: la única vía es el servidor');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'hostal\_emp\_%') = 26, 'se revisan las 26 funciones de LB-EMP');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname like 'hostal\_emp\_%'
     and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))) = 0,
  'ninguna función LB-EMP es ejecutable por PUBLIC, anon ni authenticated');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('hostal_emp_set_company_terms','hostal_emp_add_doc_ref','hostal_emp_invalidate_doc_ref','hostal_emp_adjust_reservation_terms','hostal_emp_incorporate_historical','hostal_emp_checkout_review','hostal_emp_mark_verification_pending','hostal_emp_verify_pending','hostal_emp_pending_verifications','hostal_emp_doc_control','hostal_emp_missing','hostal_emp_resolve_company_change','hostal_emp_incorporation_scope','hostal_emp_incorporate_current','hostal_emp_record_historical_entry','hostal_emp_coverage')
     and has_function_privilege('service_role', p.oid, 'EXECUTE')) = 16, 'las 16 RPC quedan ejecutables por service_role (y por nadie más: ver comprobación anterior)');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'hostal\_emp\_%' and has_function_privilege('service_role', p.oid, 'EXECUTE')) = 18, 'service_role ejecuta solo las 16 RPC y 2 funciones puras; las demás son internas');
set role authenticated;
select lb_assert(public.lb_err($$select * from public.hostal_doc_refs$$) like '42501:%', 'authenticated no lee referencias');
select lb_assert(public.lb_err($$select public.hostal_emp_add_doc_ref(1,'oc','X',null,null,null,null,'x')$$) like '42501:%', 'authenticated no ejecuta las RPC');
set role anon;
select lb_assert(public.lb_err($$select * from public.hostal_company_terms$$) like '42501:%', 'anon no lee la configuración de empresas');
reset role;

-- La ficha de la empresa no depende del nombre: renombrar no cambia nada
update public.hostal_companies set name = 'Emp D RENOMBRADA' where id = pg_temp.cid('Emp D OC y HES');
select lb_assert(jsonb_array_length(public.hostal_emp_company_groups((select id from public.hostal_companies where name = 'Emp D RENOMBRADA'))) = 2, 'la configuración está atada al id de la empresa, no a su nombre');

-- Compatibilidad con el flujo existente: ninguna reserva creada por el flujo antiguo se rompe y las columnas existentes no cambian
select lb_assert(not exists (select 1 from information_schema.columns where table_name = 'hostal_reservations' and table_schema='public' and column_name in ('ceco','oc','hes','doc_terms')), 'E01 no agrega columnas a hostal_reservations (solo tablas nuevas y un trigger)');

-- =========================================================================================================================
-- Prompt 25: documentos COMPARTIDOS entre reservas, VERIFICACIÓN PENDIENTE tras un fallo técnico y trazabilidad
-- =========================================================================================================================
set role service_role;

-- Una misma OC / HES / factura puede respaldar VARIAS reservas: el duplicado indebido es solo dentro del MISMO alcance
select lb_set('rS1', pg_temp.res('E-S1', 'Emp B con OC', 'confirmed', 970, 972, '102'));
select lb_set('rS2', pg_temp.res('E-S2', 'Emp B con OC', 'confirmed', 980, 982, '102'));
select lb_set('rS3', pg_temp.res('E-S3', 'Emp C OC o HES', 'confirmed', 970, 972, '103'));
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rS1'), 'oc', 'OC-COMPARTIDA-9', current_date, null, null, null, 'tester')->>'result' = 'creada', 'compartida: la OC se registra en la reserva 1');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rS2'), 'oc', 'OC-COMPARTIDA-9', current_date, null, null, null, 'tester')->>'result' = 'creada', 'compartida: la MISMA OC se registra legítimamente en la reserva 2');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rS3'), 'oc', 'oc-compartida-9', current_date, null, null, null, 'tester')->>'result' = 'creada', 'compartida: también en una reserva de OTRA empresa (misma referencia, otro alcance)');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rS1'), 'oc', ' OC-COMPARTIDA-9 ', current_date, null, null, null, 'tester')->>'result' = 'duplicada', 'compartida: repetirla DENTRO de la misma reserva sí es duplicado');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rS1'), 'factura', 'F-777', current_date, null, null, null, 'tester')->>'result' = 'creada'
  and public.hostal_emp_add_doc_ref(lb_get('rS2'), 'factura', 'F-777', current_date, null, null, null, 'tester')->>'result' = 'creada', 'compartida: una factura agrupada puede referenciarse en varias reservas (solo referencia; no marca nada como facturado)');
select lb_assert((select count(*) from public.hostal_doc_refs where lower(reference) = 'oc-compartida-9' and status = 'vigente') = 3, 'compartida: tres referencias vigentes, una por reserva');
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reservation_id = lb_get('rS1') and reference = 'OC-COMPARTIDA-9'), 'Se registró en la reserva equivocada', 'tester');
select lb_assert(not public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rS2'))), 'compartida: invalidar la referencia de una reserva NO afecta a las demás');
select lb_assert(public.hostal_emp_has_missing(public.hostal_emp_missing(lb_get('rS1'))), 'compartida: la reserva afectada recupera su alerta');
select lb_assert((select invalidated_by from public.hostal_doc_refs where reservation_id = lb_get('rS1') and reference = 'OC-COMPARTIDA-9') = 'tester'
  and (select invalid_reason from public.hostal_doc_refs where reservation_id = lb_get('rS1') and reference = 'OC-COMPARTIDA-9') like 'Se registró%'
  and (select invalidated_at from public.hostal_doc_refs where reservation_id = lb_get('rS1') and reference = 'OC-COMPARTIDA-9') is not null, 'la invalidación guarda usuario, fecha y motivo');
select lb_assert((select count(*) from public.hostal_emp_events where event = 'ref_invalidated' and reservation_id = lb_get('rS1') and detail->>'reason' like 'Se registró%' and actor_ref = 'tester') = 1, 'y queda en el historial append-only');

-- Verificación pendiente: un fallo técnico NO es documentación completa
select lb_set('rV1', pg_temp.res('E-V1', 'Emp B con OC', 'checked_out', -40, -38, '102'));
insert into public.hostal_companies (name) values ('Emp Z nunca configurada');
select lb_set('rV2', pg_temp.res('E-V2', 'Emp Z nunca configurada', 'checked_out', -40, -38, '401'));
select lb_assert(public.hostal_emp_mark_verification_pending(lb_get('rV1'), 'fallo técnico simulado', 'tester')->>'result' = 'registrada', 'verificación pendiente: se registra');
select lb_assert(public.hostal_emp_mark_verification_pending(lb_get('rV1'), 'otro intento', 'tester')->>'result' = 'ya_pendiente', 'verificación pendiente: repetir no duplica');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id = lb_get('rV1') and event = 'verificacion_pendiente') = 1, 'verificación pendiente: un solo evento');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rV1')) = 1, 'el tablero la lista (reconstruida desde el historial, sin estado en memoria)');
select lb_assert((select context from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rV1')) = 'fallo técnico simulado', 'conserva el motivo del fallo');
select lb_assert(public.hostal_emp_mark_verification_pending(lb_get('rV2'), 'x', 'tester')->>'result' = 'no_aplica', 'sin seguimiento (empresa sin configurar): no genera alerta');
select lb_assert(public.lb_err(format($$select public.hostal_emp_mark_verification_pending(%s,'x','t')$$, 999999)) like 'P0002:RESERVA_NO_EXISTE%', 'reserva inexistente: rechazada');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rV1'), 'oc', 'OC-V1', current_date, null, null, null, 'tester')->>'result' = 'creada', 'se registra la OC de la reserva retirada');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rV1')) = 1, 'registrar un documento NO borra la verificación pendiente: solo una comprobación exitosa la resuelve');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where reservation_id = lb_get('rV1') and (jsonb_array_length(commercial_missing) > 0 or ceco_missing or company_review)) = 0, 'con la OC registrada ya no falta nada (alerta documental normal resuelta), pero la verificación sigue pendiente');
select lb_assert(public.hostal_emp_verify_pending(lb_get('rV1'), 'tester')->>'result' = 'verificada', 'recuperación: la comprobación posterior se completa');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rV1')) = 0, 'recuperación: la verificación pendiente desaparece');
select lb_assert(public.hostal_emp_verify_pending(lb_get('rV1'), 'tester')->>'result' = 'sin_pendiente', 'verificar sin pendiente no inventa eventos');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id = lb_get('rV1') and event = 'verificacion_resuelta') = 1, 'un solo evento de resolución');
-- una nueva falla abre un nuevo ciclo; lo que falta tras verificar sigue como alerta normal
select public.hostal_emp_invalidate_doc_ref((select id from public.hostal_doc_refs where reference = 'OC-V1'), 'Referencia errónea de prueba', 'tester');
select lb_assert(public.hostal_emp_mark_verification_pending(lb_get('rV1'), 'segundo fallo', 'tester')->>'result' = 'registrada', 'un fallo posterior abre un nuevo ciclo');
select lb_assert((public.hostal_emp_verify_pending(lb_get('rV1'), 'tester')->'missing'->'commercial_missing') = '[["oc"]]'::jsonb, 'verificar informa lo que falta: sigue como alerta documental normal');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where reservation_id = lb_get('rV1')) = 1, 'la alerta documental normal permanece tras la verificación');
-- una comprobación de check-out exitosa también resuelve la pendiente
select public.hostal_emp_mark_verification_pending(lb_get('rV1'), 'tercer fallo', 'tester');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rV1'), true, 'La empresa enviará la OC el lunes', 'tester')->>'result' = 'revisado', 'check-out con revisión exitosa');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rV1')) = 0, 'una comprobación de check-out exitosa resuelve la verificación pendiente');
-- una reserva que NO quedó en check-out no se lista aunque tenga marca (p. ej. el check-out falló después de la comprobación)
select public.hostal_emp_mark_verification_pending(lb_get('rS2'), 'fallo', 'tester');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rS2')) = 0, 'sin check-out registrado no se alerta como verificación pendiente');
update public.hostal_reservations set status = 'checked_out', check_in = current_date - 30, check_out = current_date - 28 where id = lb_get('rS2');
select lb_assert((select count(*) from public.hostal_emp_pending_verifications() where reservation_id = lb_get('rS2')) = 1, 'si luego se registra el check-out, la marca persistida vuelve a mostrarse');
-- historial append-only se mantiene
select lb_assert(public.lb_err($$update public.hostal_emp_events set actor_ref = 'x'$$) like '42501:%', 'el historial de verificaciones es append-only');
select lb_assert(public.lb_err($$select public.hostal_emp_resolve_verification(1, 1, '{}'::jsonb, 'x')$$) like '42501:%', 'la función interna de resolución no es ejecutable ni por service_role (solo la usan las RPC)');

-- Permisos de las funciones nuevas
set role authenticated;
select lb_assert(public.lb_err($$select public.hostal_emp_mark_verification_pending(1,'x','x')$$) like '42501:%', 'authenticated no marca verificaciones');
select lb_assert(public.lb_err($$select * from public.hostal_emp_pending_verifications()$$) like '42501:%', 'authenticated no lista verificaciones');
select lb_assert(public.lb_err($$select public.hostal_emp_verify_pending(1,'x')$$) like '42501:%', 'authenticated no verifica');
set role anon;
select lb_assert(public.lb_err($$select public.hostal_emp_pending_verifications()$$) like '42501:%', 'anon no lista verificaciones');
reset role;

-- =============================================================================================================================
-- PROMPT 26 — hallazgos de la revisión independiente
-- Habitaciones propias y ventanas de fechas disjuntas (no chocan con la guarda de inventario de LB-COT-02 si está presente).
-- =============================================================================================================================
set role service_role;
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order)
  select 'P26-' || g, 'Hab P26-' || g, 'doble', 'disponible', 2, 1, 950 from generate_series(1, 14) g;
insert into public.hostal_companies (name) values ('Emp P ceco por pasajero'), ('Emp Q con OC dos'), ('Emp S configurada despues'), ('Emp T sin seguimiento');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp P ceco por pasajero'), '{"doc_tracking":true,"ceco_required":true,"ceco_mode":"pasajero"}', '[["oc"]]', 'test');
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp Q con OC dos'), '{"doc_tracking":true}', '[["oc"]]', 'test');
create or replace function pg_temp.gid(p text) returns bigint language sql as $$ select id from public.hostal_guests where document_number = p $$;
create or replace function pg_temp.miss(p_key text) returns jsonb language sql as $$ select public.hostal_emp_missing(lb_get(p_key)) $$;
create or replace function pg_temp.rev(p_key text) returns boolean language sql as $$ select (public.hostal_emp_missing(lb_get(p_key))->>'company_review')::boolean $$;

-- ---- 1. Aislamiento por empresa -----------------------------------------------------------------------------------------------
select lb_assert(public.lb_err($$select public.hostal_emp_set_company_terms(1, '{"doc_tracking":true,"ceco_mode":"otro"}', '[]', 'x')$$) like '22023:TERMINOS_INVALIDOS%', 'ceco_mode desconocido: rechazado');
select lb_assert((select ceco_mode from public.hostal_company_terms where company_id = pg_temp.cid('Emp E con CECO')) = 'reserva', 'por omisión el CECO es por reserva (comportamiento anterior; no se introducen exigencias no confirmadas)');

select lb_set('rI1', pg_temp.res('E-I1', 'Emp B con OC', 'confirmed', 1100, 1102, 'P26-1'));
select public.hostal_emp_add_doc_ref(lb_get('rI1'), 'oc', 'OC-EMPRESA-B-1', current_date, null, null, null, 'tester');
select lb_assert(not public.hostal_emp_has_missing(pg_temp.miss('rI1')), 'I1: con la OC de su empresa no falta nada');
update public.hostal_reservations set company_id = pg_temp.cid('Emp Q con OC dos') where id = lb_get('rI1');
select lb_assert(pg_temp.rev('rI1'), 'I1: cambio de empresa con documentos: queda «revisión de cambio de empresa pendiente»');
select lb_assert(public.hostal_emp_has_missing(pg_temp.miss('rI1')), 'I1: la OC de la empresa anterior NO satisface a la empresa actual');
select lb_assert(jsonb_array_length(pg_temp.miss('rI1')->'commercial_missing') = 1, 'I1: el requisito de la empresa actual figura sin cumplir');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rI1') and status = 'vigente' and company_id = pg_temp.cid('Emp B con OC')) = 1, 'I1: el documento histórico NO se elimina ni se reasigna: conserva su empresa original');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id = lb_get('rI1') and event = 'company_change_pending') = 1, 'I1: el cambio queda en el historial');
select lb_assert((select company_id from public.hostal_reservation_doc_terms where reservation_id = lb_get('rI1')) = pg_temp.cid('Emp B con OC'), 'I1: las condiciones guardadas no se reescriben en silencio');
select lb_assert((select company_review from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rI1')), 'I1: el tablero lo muestra como revisión pendiente');
select lb_assert(public.lb_err(format($$select public.hostal_emp_add_doc_ref(%s,'oc','OC-NUEVA','2026-01-01',null,null,null,'x')$$, lb_get('rI1'))) like '22023:REVISION_EMPRESA_PENDIENTE%', 'I1: no se registran documentos nuevos mientras la revisión siga pendiente');
select lb_assert(public.hostal_emp_checkout_review(lb_get('rI1'), false, '', 'x')->>'result' = 'requiere_revision', 'I1: el check-out exige revisión explícita con la revisión de empresa pendiente');
select lb_assert(public.lb_err(format($$select public.hostal_emp_resolve_company_change(%s,'nuevas_condiciones','corto','x')$$, lb_get('rI1'))) like '22023:MOTIVO_INVALIDO%', 'I1: resolver exige motivo');
select lb_assert(public.lb_err(format($$select public.hostal_emp_resolve_company_change(%s,'borrar','Motivo suficiente para resolver','x')$$, lb_get('rI1'))) like '22023:ACCION_INVALIDA%', 'I1: acción desconocida rechazada');
select lb_assert(public.hostal_emp_resolve_company_change(lb_get('rI1'), 'nuevas_condiciones', 'Cambio de empresa confirmado por recepción', 'recep')->>'result' = 'resuelto', 'I1: se resuelve explícitamente con las condiciones de la empresa actual');
select lb_assert(not pg_temp.rev('rI1') and jsonb_array_length(pg_temp.miss('rI1')->'commercial_missing') = 1, 'I1: resuelta la revisión, la OC de la otra empresa sigue sin satisfacer a la actual');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rI1') and company_id = pg_temp.cid('Emp B con OC')) = 1, 'I1: el historial documental permanece');
select lb_assert((select detail->>'reason' from public.hostal_emp_events where reservation_id = lb_get('rI1') and event = 'company_change_resolved') like 'Cambio de empresa confirmado%' and (select actor_ref from public.hostal_emp_events where reservation_id = lb_get('rI1') and event = 'company_change_resolved') = 'recep', 'I1: la resolución registra usuario y motivo');
select public.hostal_emp_add_doc_ref(lb_get('rI1'), 'oc', 'OC-EMPRESA-Q-1', current_date, null, null, null, 'tester');
select lb_assert(not public.hostal_emp_has_missing(pg_temp.miss('rI1')), 'I1: con la OC de la empresa actual, queda cubierta');
-- cambio a «sin empresa»
update public.hostal_reservations set company_id = null where id = lb_get('rI1');
select lb_assert(pg_temp.rev('rI1'), 'I1: cambio de empresa a null: revisión pendiente (no queda «completa» por documentos ajenos)');
select lb_assert(public.lb_err(format($$select public.hostal_emp_resolve_company_change(%s,'nuevas_condiciones','Sin empresa asignada, probando','x')$$, lb_get('rI1'))) like '22023:EMPRESA_SIN_SEGUIMIENTO%', 'I1: sin empresa no hay condiciones que adoptar');
select lb_assert(public.hostal_emp_resolve_company_change(lb_get('rI1'), 'sin_seguimiento', 'Pasó a ser un huésped particular', 'admin')->>'result' = 'resuelto', 'I1: la excepción «sin seguimiento» se registra');
select lb_assert(not (pg_temp.miss('rI1')->>'tracked')::boolean and (select actor_ref from public.hostal_emp_events where reservation_id = lb_get('rI1') and event = 'company_change_resolved' and detail->>'action' = 'sin_seguimiento') = 'admin', 'I1: la operación queda sin seguimiento, con usuario y motivo en el historial');
select lb_assert(public.hostal_emp_resolve_company_change(lb_get('rI1'), 'sin_seguimiento', 'Motivo suficiente de nuevo', 'x')->>'result' = 'sin_revision', 'I1: sin revisión pendiente no hay nada que resolver');

-- vuelve a la empresa original: se resuelve sola
select lb_set('rI2', pg_temp.res('E-I2', 'Emp B con OC', 'confirmed', 1110, 1112, 'P26-2'));
select public.hostal_emp_add_doc_ref(lb_get('rI2'), 'oc', 'OC-EMPRESA-B-2', current_date, null, null, null, 'tester');
update public.hostal_reservations set company_id = pg_temp.cid('Emp Q con OC dos') where id = lb_get('rI2');
select lb_assert(pg_temp.rev('rI2'), 'I2: revisión pendiente tras el cambio');
update public.hostal_reservations set company_id = pg_temp.cid('Emp B con OC') where id = lb_get('rI2');
select lb_assert(not pg_temp.rev('rI2') and not public.hostal_emp_has_missing(pg_temp.miss('rI2')), 'I2: al volver a la empresa original, la revisión se resuelve sola');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id = lb_get('rI2') and event = 'company_change_resolved' and detail->>'action' = 'empresa_restituida') = 1, 'I2: la resolución automática queda en el historial');

-- sin documentos: las condiciones se rehacen con las de la empresa nueva y se conserva la copia anterior en el historial
select lb_set('rI3', pg_temp.res('E-I3', 'Emp B con OC', 'confirmed', 1120, 1122, 'P26-3'));
update public.hostal_reservations set company_id = pg_temp.cid('Emp C OC o HES') where id = lb_get('rI3');
select lb_assert((select company_id from public.hostal_reservation_doc_terms where reservation_id = lb_get('rI3')) = pg_temp.cid('Emp C OC o HES') and not pg_temp.rev('rI3'), 'I3: sin documentos vigentes, las condiciones pasan a la nueva empresa');
select lb_assert((select detail->'previous_terms'->>'company_id' from public.hostal_emp_events where reservation_id = lb_get('rI3') and event = 'company_change_resolved') = pg_temp.cid('Emp B con OC')::text, 'I3: la copia anterior queda en el historial');

-- ---- 2. Facturación: seguimiento administrativo independiente ------------------------------------------------------------------
select lb_set('rF1', pg_temp.res('E-F1', 'Emp A sin OC', 'checked_out', 1130, 1132, 'P26-4'));
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rF1') and tax_pending and jsonb_array_length(commercial_missing) = 0 and not ceco_missing and not company_review) = 1, 'F1: requisitos comerciales satisfechos y facturación pendiente: aparece SOLO por facturación');
select public.hostal_emp_add_doc_ref(lb_get('rF1'), 'factura', 'F-FICT-1', current_date, null, null, null, 'tester');
select lb_assert((select invoice_status from public.hostal_reservations where id = lb_get('rF1')) = 'pending', 'F1: registrar una referencia de factura NO modifica invoice_status');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rF1')) = 1, 'F1: la referencia no equivale a facturación completada: la decide el módulo financiero (invoice_status)');
update public.hostal_reservations set invoice_status = 'invoiced' where id = lb_get('rF1');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rF1')) = 0, 'F1: al quedar facturada en el módulo financiero, sale del seguimiento');
select lb_set('rF2', pg_temp.res('E-F2', 'Emp A sin OC', 'confirmed', 1140, 1142, 'P26-5'));
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rF2')) = 0, 'F2: una estadía que aún no termina no se marca por facturación');
select lb_set('rF3', pg_temp.res('E-F3', 'Emp B con OC', 'checked_out', 1150, 1152, 'P26-6'));
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rF3') and tax_pending and jsonb_array_length(commercial_missing) = 1) = 1, 'F3: una reserva con varias clases de pendiente es UNA sola fila');
select lb_assert((select count(distinct reservation_id) = count(*) from public.hostal_emp_doc_control(current_date + 2000)), 'el tablero nunca repite una reserva (los totales no suman categorías superpuestas)');

-- ---- 3. CECO por reserva o por pasajero ---------------------------------------------------------------------------------------
select lb_set('rP1', pg_temp.res('E-P1', 'Emp P ceco por pasajero', 'confirmed', 1160, 1162, 'P26-7', 'FICT-001'));
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Acomp Dos','guest_id', pg_temp.gid('FICT-002')), jsonb_build_object('name','Acomp Sin Identificar')) where id = lb_get('rP1');
select public.hostal_emp_add_doc_ref(lb_get('rP1'), 'oc', 'OC-P-1', current_date, null, null, null, 'tester');
select lb_assert((pg_temp.miss('rP1')->>'ceco_mode') = 'pasajero' and (pg_temp.miss('rP1')->>'ceco_missing')::boolean and jsonb_array_length(pg_temp.miss('rP1')->'ceco_missing_guests') = 2, 'P1: modalidad por pasajero: faltan el titular y el acompañante identificado');
select lb_assert((pg_temp.miss('rP1')->>'ceco_unidentified')::int = 1, 'P1: el acompañante sin identificar se informa como pendiente (sin vincular por nombre)');
select public.hostal_emp_add_doc_ref(lb_get('rP1'), 'ceco', 'CC-COMUN', current_date, null, null, null, 'tester');
select lb_assert(jsonb_array_length(pg_temp.miss('rP1')->'ceco_missing_guests') = 2, 'P1: un CECO sin pasajero asociado NO cubre a los pasajeros en modalidad individual');
select public.hostal_emp_add_doc_ref(lb_get('rP1'), 'ceco', 'CC-1', current_date, null, pg_temp.gid('FICT-001'), null, 'tester');
select lb_assert((pg_temp.miss('rP1')->'ceco_missing_guests') = to_jsonb(array[pg_temp.gid('FICT-002')]), 'P1: el CECO del titular cubre solo al titular');
select public.hostal_emp_add_doc_ref(lb_get('rP1'), 'ceco', 'CC-2', current_date, null, pg_temp.gid('FICT-002'), null, 'tester');
select lb_assert((pg_temp.miss('rP1')->>'ceco_missing')::boolean and jsonb_array_length(pg_temp.miss('rP1')->'ceco_missing_guests') = 0, 'P1: cubiertos los identificados, el acompañante sin identificar mantiene el pendiente');
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Acomp Dos','guest_id', pg_temp.gid('FICT-002'))) where id = lb_get('rP1');
select lb_assert(not (pg_temp.miss('rP1')->>'ceco_missing')::boolean, 'P1: con todos los pasajeros identificados y cubiertos, el requisito se cumple');
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Otro','guest_id', pg_temp.gid('FICT-003'))) where id = lb_get('rP1');
select lb_assert((pg_temp.miss('rP1')->'ceco_missing_guests') = to_jsonb(array[pg_temp.gid('FICT-003')]) and (pg_temp.miss('rP1')->>'ceco_orphan_refs')::int = 1,
  'P1: la referencia de un pasajero que ya no pertenece a la reserva no satisface a los actuales (se informa como huérfana, no se elimina)');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rP1') and guest_id = pg_temp.gid('FICT-002') and status = 'vigente') = 1, 'P1: la referencia del pasajero retirado se conserva');
select lb_set('rP2', pg_temp.res('E-P2', 'Emp E con CECO', 'confirmed', 1170, 1172, 'P26-8', 'FICT-001'));
select lb_assert((pg_temp.miss('rP2')->>'ceco_mode') = 'reserva' and (pg_temp.miss('rP2')->>'ceco_missing')::boolean, 'P2: modalidad por reserva (anterior): falta el CECO');
select public.hostal_emp_add_doc_ref(lb_get('rP2'), 'ceco', 'CC-ANT', current_date, null, null, null, 'tester');   -- CECO común de la reserva
select lb_assert(not (pg_temp.miss('rP2')->>'ceco_missing')::boolean, 'P2: por reserva basta un CECO vigente (comportamiento anterior intacto)');
select public.hostal_emp_adjust_reservation_terms(lb_get('rP2'), true, true, '[]', 'Esta operación exige CECO por persona', 'admin', 'pasajero');
select lb_assert((pg_temp.miss('rP2')->>'ceco_mode') = 'pasajero' and (pg_temp.miss('rP2')->>'ceco_missing')::boolean, 'P2: el superadministrador puede pasar UNA operación a CECO por pasajero (con motivo)');

-- ---- 4. Incorporación supervisada de estadías vigentes ------------------------------------------------------------------------
select lb_set('rN1', pg_temp.res('E-N1', 'Emp S configurada despues', 'checked_in', -1, 1, 'P26-9'));
select lb_set('rN2', pg_temp.res('E-N2', 'Emp S configurada despues', 'confirmed', 1180, 1182, 'P26-10'));
select lb_set('rN3', pg_temp.res('E-N3', 'Emp S configurada despues', 'checked_out', 1190, 1192, 'P26-11'));
select lb_set('rN4', pg_temp.res('E-N4', 'Emp S configurada despues', 'cancelled', 1200, 1202, 'P26-12'));
select lb_set('rN5', pg_temp.res('E-N5', 'Emp S configurada despues', 'confirmed', 1210, 1212, 'P26-13', 'FICT-001', 'EXTERNAL'));
select lb_set('rN6', pg_temp.res('E-N6', 'Emp S configurada despues', 'confirmed', -30, -28, 'P26-14'));   -- confirmada con salida ya pasada: no es una estadía vigente
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp S configurada despues'), '{"doc_tracking":true}', '[["oc"]]', 'test');
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where reservation_id in (select id from public.hostal_reservations where code like 'E-N%')) = 0, 'N: configurar la empresa NO toca las reservas existentes');
select lb_assert((select count(*) from public.hostal_emp_incorporation_scope(pg_temp.cid('Emp S configurada despues'))) = 2, 'N: el alcance previo muestra solo las estadías vigentes (alojada actual y confirmada próxima)');
select lb_assert(public.lb_err(format($$select public.hostal_emp_incorporate_current(%s, 5, 'x')$$, pg_temp.cid('Emp S configurada despues'))) like '22023:ALCANCE_CAMBIO%', 'N: si la cantidad confirmada no coincide con el alcance real, no se aplica');
select lb_assert(public.lb_err(format($$select public.hostal_emp_incorporate_current(%s, 1, 'x')$$, pg_temp.cid('Emp T sin seguimiento'))) like '22023:EMPRESA_SIN_SEGUIMIENTO%', 'N: una empresa sin seguimiento no se incorpora');
select lb_assert((public.hostal_emp_incorporate_current(pg_temp.cid('Emp S configurada despues'), 2, 'admin')->>'count')::int = 2, 'N: se incorporan exactamente las 2 estadías vigentes');
select lb_assert((select count(*) from public.hostal_reservation_doc_terms where reservation_id in (select id from public.hostal_reservations where code in ('E-N3','E-N4','E-N5','E-N6'))) = 0, 'N: no se incorpora la historia finalizada, canceladas, externas ni confirmadas vencidas');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id in (lb_get('rN1'), lb_get('rN2'))) = 0, 'N: ningún documento se marca como recibido sin evidencia');
select lb_assert((select count(*) from public.hostal_emp_events where event = 'historical_incorporated' and actor_ref = 'admin' and detail->>'origin' = 'incorporacion_vigente') = 3, 'N: queda el usuario responsable y el origen (2 reservas + el lote)');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where reservation_id in (lb_get('rN1'), lb_get('rN2'))) = 1, 'N: la estadía vigente creada antes de la activación aparece en el tablero tras incorporarse (la próxima, aún lejana, no)');
select lb_assert((public.hostal_emp_incorporate_current(pg_temp.cid('Emp S configurada despues'), 0, 'admin')->>'count')::int = 0, 'N: repetir la acción no incorpora nada más');

-- ---- 5. Paginación del tablero ------------------------------------------------------------------------------------------------
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000, 2, 0)) = 2, 'paginación: el límite se respeta');
select lb_assert((select count(*) from (select reservation_id from public.hostal_emp_doc_control(current_date + 2000, 1000, 0)) a) = (select count(*) from public.hostal_emp_doc_control(current_date + 2000, 2, 0)) + (select count(*) from public.hostal_emp_doc_control(current_date + 2000, 1000, 2)), 'paginación: dos páginas suman el total sin perder ni repetir filas');
select lb_assert((select count(distinct reservation_id) from (select * from public.hostal_emp_doc_control(current_date + 2000, 3, 0) union all select * from public.hostal_emp_doc_control(current_date + 2000, 3, 3)) a) = 6, 'paginación: páginas consecutivas son disjuntas');

-- ---- 6. Eliminación de reservas: la evidencia se archiva -----------------------------------------------------------------------
select lb_set('rX1', pg_temp.res('E-X-DEL', 'Emp B con OC', 'confirmed', 1220, 1222, 'P26-1'));
select public.hostal_emp_add_doc_ref(lb_get('rX1'), 'oc', 'OC-A-ARCHIVAR', current_date, null, null, null, 'tester');
delete from public.hostal_reservations where id = lb_get('rX1');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rX1')) = 0, 'eliminar la reserva elimina sus filas vivas (cascada)…');
select lb_assert((select detail->'refs'->0->>'reference' from public.hostal_emp_events where reservation_id = lb_get('rX1') and event = 'reservation_deleted') = 'OC-A-ARCHIVAR'
   and (select detail->'terms' is not null from public.hostal_emp_events where reservation_id = lb_get('rX1') and event = 'reservation_deleted'), '…pero antes se archivan las referencias y las condiciones en el historial append-only');
select lb_set('rX2', pg_temp.res('E-X-DEL2', 'Emp T sin seguimiento', 'confirmed', 1230, 1232, 'P26-2'));
delete from public.hostal_reservations where id = lb_get('rX2');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id = lb_get('rX2')) = 0, 'una reserva sin datos documentales se elimina sin escribir nada (flujo actual intacto)');

-- ---- 7. Acceso directo de usuarios del navegador a las reservas ----------------------------------------------------------------
select lb_set('rR1', pg_temp.res('E-R1', 'Emp B con OC', 'checked_in', 1240, 1242, 'P26-3'));
set role authenticated;
update public.hostal_reservations set status = 'checked_out' where code = 'E-R1';
delete from public.hostal_reservations where code = 'E-R1';
reset role;
select lb_assert((select status from public.hostal_reservations where code = 'E-R1') = 'checked_in', 'authenticated con RLS sin políticas: ni el UPDATE directo del estado ni el DELETE directo alcanzan la reserva (el control documental del servidor no se puede eludir)');
set role anon;
select lb_assert(public.lb_err($$update public.hostal_reservations set status = 'checked_out' where code = 'E-R1'$$) like '42501:%', 'anon: sin privilegios sobre las reservas');
reset role;
select lb_assert((select status from public.hostal_reservations where code = 'E-R1') = 'checked_in', 'la reserva sigue intacta tras los intentos directos');
select lb_assert((select count(*) from pg_policies where tablename = 'hostal_reservations') = 0, 'hostal_reservations sigue sin políticas (el control documental depende de ello)');
reset role;

-- ---- 8. Cambio de titular y redistribución de acompañantes (CECO por pasajero) ----------------------------------------------------
set role service_role;
update public.hostal_reservations set guest_id = pg_temp.gid('FICT-003'), companions_json = '[]'::jsonb where id = lb_get('rP1');
select lb_assert((pg_temp.miss('rP1')->'ceco_missing_guests') = to_jsonb(array[pg_temp.gid('FICT-003')]), 'titular nuevo: exige su propio CECO; los CECO del titular anterior no lo cubren');
select lb_assert((pg_temp.miss('rP1')->>'ceco_orphan_refs')::int = 2, 'los CECO del titular y del acompañante anteriores se conservan como huérfanos (no se eliminan ni se reasignan)');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rP1') and kind = 'ceco' and status = 'vigente') = 3, 'los 3 CECO registrados siguen vigentes en su historial');

-- ---- 9. Comportamiento de los triggers cuando NINGUNA empresa tiene seguimiento (equivale a la bandera apagada) ------------------------
insert into public.hostal_companies (name) values ('Emp U1 sin config'), ('Emp U2 sin config');
select lb_set('ev0', (select count(*) from public.hostal_emp_events));
select lb_set('tm0', (select count(*) from public.hostal_reservation_doc_terms));
select lb_set('rU1', pg_temp.res('E-U1', 'Emp U1 sin config', 'confirmed', 1300, 1302, 'P26-6'));
update public.hostal_reservations set company_id = pg_temp.cid('Emp U2 sin config') where id = lb_get('rU1');
update public.hostal_reservations set company_id = null where id = lb_get('rU1');
update public.hostal_reservations set status = 'checked_in', notes = 'x' where id = lb_get('rU1');
delete from public.hostal_reservations where id = lb_get('rU1');
select lb_assert((select count(*) from public.hostal_emp_events) = lb_get('ev0') and (select count(*) from public.hostal_reservation_doc_terms) = lb_get('tm0'),
  'sin empresas configuradas, crear, editar, cambiar de empresa y eliminar reservas NO escribe nada en las tablas de E01 (los triggers son inertes)');


-- =============================================================================================================================
-- PROMPT 27 — cierre de la revisión del PR #14
-- =============================================================================================================================
set role service_role;
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order)
  select 'P27-' || g, 'Hab P27-' || g, 'triple', 'disponible', 3, 2, 960 from generate_series(1, 8) g;

-- ---- 1. Cobertura efectiva de CECO: ocupantes declarados ------------------------------------------------------------------------
-- Habitación DOBLE: 2 adultos declarados, solo el titular tiene ficha
select lb_set('rD1', pg_temp.res('P27-D1', 'Emp P ceco por pasajero', 'confirmed', 1400, 1402, 'P27-1', 'FICT-001'));
update public.hostal_reservations set adults = 2, children = 0 where id = lb_get('rD1');
select public.hostal_emp_add_doc_ref(lb_get('rD1'), 'oc', 'OC-D1', current_date, null, null, null, 'tester');
select public.hostal_emp_add_doc_ref(lb_get('rD1'), 'ceco', 'CC-D1-TIT', current_date, null, pg_temp.gid('FICT-001'), null, 'tester');
select lb_assert((pg_temp.miss('rD1')->>'ceco_missing')::boolean and (pg_temp.miss('rD1')->>'ceco_unidentified')::int = 1 and jsonb_array_length(pg_temp.miss('rD1')->'ceco_missing_guests') = 0,
  'doble con un solo ocupante identificado: el titular está cubierto pero falta 1 ocupante declarado por identificar; el requisito NO está completo');
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Acomp Dos','guest_id', pg_temp.gid('FICT-002'))) where id = lb_get('rD1');
select lb_assert((pg_temp.miss('rD1')->>'ceco_unidentified')::int = 0 and jsonb_array_length(pg_temp.miss('rD1')->'ceco_missing_guests') = 1, 'doble identificada por completo: ahora falta el CECO del acompañante identificado');
select public.hostal_emp_add_doc_ref(lb_get('rD1'), 'ceco', 'CC-D1-ACO', current_date, null, pg_temp.gid('FICT-002'), null, 'tester');
select lb_assert(not (pg_temp.miss('rD1')->>'ceco_missing')::boolean, 'doble completa (2 identificados, 2 CECO): requisito cumplido');
-- TRIPLE: 3 adultos, dos identificados -> falta uno; con un niño declarado más, faltan dos
update public.hostal_reservations set adults = 3 where id = lb_get('rD1');
select lb_assert((pg_temp.miss('rD1')->>'ceco_missing')::boolean and (pg_temp.miss('rD1')->>'ceco_unidentified')::int = 1, 'triple con 2 identificados de 3: falta 1 por identificar');
update public.hostal_reservations set children = 1 where id = lb_get('rD1');
select lb_assert((pg_temp.miss('rD1')->>'ceco_unidentified')::int = 2, 'triple + 1 niño declarado: faltan 2 ocupantes por identificar (niños incluidos)');
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Acomp Dos','guest_id', pg_temp.gid('FICT-002')), jsonb_build_object('name','Acomp Tres','guest_id', pg_temp.gid('FICT-003'))) where id = lb_get('rD1');
select lb_assert((pg_temp.miss('rD1')->>'ceco_unidentified')::int = 1 and jsonb_array_length(pg_temp.miss('rD1')->'ceco_missing_guests') = 1, 'se identifica el tercero: falta su CECO y 1 ocupante (el niño) por identificar');
-- en CECO común por reserva la cantidad de ocupantes no se exige
select lb_set('rD2', pg_temp.res('P27-D2', 'Emp E con CECO', 'confirmed', 1410, 1412, 'P27-2', 'FICT-001'));
update public.hostal_reservations set adults = 3 where id = lb_get('rD2');
select public.hostal_emp_add_doc_ref(lb_get('rD2'), 'ceco', 'CC-COMUN-D2', current_date, null, null, null, 'tester');
select lb_assert(not (pg_temp.miss('rD2')->>'ceco_missing')::boolean and (pg_temp.miss('rD2')->>'ceco_unidentified')::int = 0, 'CECO común: un CECO de la reserva basta aunque haya ocupantes sin ficha');
-- CECO común: la referencia individual HUÉRFANA no satisface el requisito
select lb_set('rD3', pg_temp.res('P27-D3', 'Emp E con CECO', 'confirmed', 1420, 1422, 'P27-3', 'FICT-001'));
update public.hostal_reservations set companions_json = jsonb_build_array(jsonb_build_object('name','Acomp','guest_id', pg_temp.gid('FICT-002'))) where id = lb_get('rD3');
select public.hostal_emp_add_doc_ref(lb_get('rD3'), 'ceco', 'CC-IND-D3', current_date, null, pg_temp.gid('FICT-002'), null, 'tester');
select lb_assert(not (pg_temp.miss('rD3')->>'ceco_missing')::boolean, 'CECO común: la referencia de un pasajero ACTUAL sí sirve');
update public.hostal_reservations set companions_json = '[]'::jsonb where id = lb_get('rD3');
select lb_assert((pg_temp.miss('rD3')->>'ceco_missing')::boolean and (pg_temp.miss('rD3')->>'ceco_orphan_refs')::int = 1, 'CECO común: si ese pasajero sale de la reserva, su referencia huérfana NO satisface el requisito (se conserva, informada)');

-- ---- 2. Aislamiento: sin comodín de company_id nulo; anti-duplicados por empresa ----------------------------------------------------
insert into public.hostal_companies (name) values ('Emp W sin seguimiento aun');
select lb_set('rW1', pg_temp.res('P27-W1', 'Emp W sin seguimiento aun', 'confirmed', 1430, 1432, 'P27-4', 'FICT-001'));
select public.hostal_emp_add_doc_ref(lb_get('rW1'), 'oc', 'OC-SIN-EMPRESA-TRACK', current_date, null, null, null, 'tester');   -- queda con la empresa W (sin seguimiento)
select public.hostal_emp_set_company_terms(pg_temp.cid('Emp W sin seguimiento aun'), '{"doc_tracking":true}', '[["oc"]]', 'test');
select lb_set('rW2', pg_temp.res('P27-W2', null, 'confirmed', 1440, 1442, 'P27-5', 'FICT-001'));
select public.hostal_emp_add_doc_ref(lb_get('rW2'), 'oc', 'OC-SIN-EMPRESA', current_date, null, null, null, 'tester');           -- reserva SIN empresa: la referencia queda con company_id nulo
select lb_assert((select company_id is null from public.hostal_doc_refs where reservation_id = lb_get('rW2')), 'una referencia registrada sin empresa conserva company_id nulo (no se le asigna ninguna)');
update public.hostal_reservations set company_id = pg_temp.cid('Emp B con OC') where id = lb_get('rW2');
select lb_assert(jsonb_array_length(pg_temp.miss('rW2')->'commercial_missing') = 1, 'una referencia SIN empresa no es comodín: no satisface los requisitos de una empresa que se asigna después');
select lb_assert((select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rW2')) = 1, 'la referencia sin empresa se conserva (no se elimina ni se reasigna)');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rW2'), 'oc', 'OC-SIN-EMPRESA', current_date, null, null, null, 'tester')->>'result' = 'creada', 'la equivalente legítima de la empresa actual puede registrarse aunque exista la antigua sin empresa');
-- empresa anterior vs nueva con la MISMA referencia
select lb_set('rW3', pg_temp.res('P27-W3', 'Emp B con OC', 'confirmed', 1450, 1452, 'P27-6', 'FICT-001'));
select public.hostal_emp_add_doc_ref(lb_get('rW3'), 'oc', 'OC-IGUAL-9', current_date, null, null, null, 'tester');
update public.hostal_reservations set company_id = pg_temp.cid('Emp Q con OC dos') where id = lb_get('rW3');
select public.hostal_emp_resolve_company_change(lb_get('rW3'), 'nuevas_condiciones', 'Cambio de empresa confirmado', 'recep');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rW3'), 'oc', 'OC-IGUAL-9', current_date, null, null, null, 'tester')->>'result' = 'creada', 'una referencia de la empresa anterior NO impide registrar la equivalente de la nueva');
select lb_assert(not public.hostal_emp_has_missing(pg_temp.miss('rW3')) and (select count(*) from public.hostal_doc_refs where reservation_id = lb_get('rW3') and status = 'vigente') = 2, 'queda cubierta con la de la nueva empresa y se conserva la histórica');
select lb_assert(public.hostal_emp_add_doc_ref(lb_get('rW3'), 'oc', 'oc-igual-9', current_date, null, null, null, 'tester')->>'result' = 'duplicada', 'repetirla dentro de la misma empresa sigue siendo duplicado');

-- ---- 3. Ingreso histórico explícito y trazable -------------------------------------------------------------------------------------
select lb_set('rH1', pg_temp.res('P27-H1', 'Emp B con OC', 'checked_out', -1470, -1468, 'P27-7', 'FICT-001'));
select lb_assert(public.lb_err(format($$select public.hostal_emp_record_historical_entry(%s,'corto','x')$$, lb_get('rH1'))) like '22023:MOTIVO_INVALIDO%', 'el ingreso histórico exige motivo');
select lb_assert(public.hostal_emp_record_historical_entry(lb_get('rH1'), 'Estadía real anterior al sistema, ingresada al regularizar', 'recep')->>'result' = 'registrado', 'el ingreso histórico se registra');
select lb_assert((select actor_ref = 'recep' and detail->>'reason' like 'Estadía real%' from public.hostal_emp_events where reservation_id = lb_get('rH1') and event = 'historical_entry'), 'con usuario y motivo en el historial');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2000) where reservation_id = lb_get('rH1') and jsonb_array_length(commercial_missing) > 0) = 1, 'la estadía histórica creada directamente en checked_out queda con su alerta de «retirado» (no se oculta)');

-- ---- 4. Cobertura -------------------------------------------------------------------------------------------------------------------
select lb_assert((public.hostal_emp_coverage()->>'companies_tracking')::int = (select count(*) from public.hostal_company_terms where doc_tracking), 'cobertura: empresas con seguimiento');
select lb_assert((public.hostal_emp_coverage()->>'reservations_open')::int = (select count(*) from public.hostal_reservation_doc_terms t join public.hostal_reservations x on x.id = t.reservation_id where t.tracking and x.status in ('confirmed','checked_in') and coalesce(x.fulfillment_type,'INTERNAL') = 'INTERNAL'), 'cobertura: reservas vigentes bajo seguimiento');
select lb_assert((public.hostal_emp_coverage()->>'reservations_total')::int >= (public.hostal_emp_coverage()->>'reservations_open')::int, 'cobertura: el total incluye las finalizadas');
-- ===== PROMPT 29: ingreso histórico solo con salida anterior a hoy; equivalencia heredada «salida»; «reservada»/«confirmada» no se asumen =====
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order)
  select 'P29-' || g, 'Hab P29-' || g, 'doble', 'disponible', 2, 1, 970 from generate_series(1, 6) g;
select lb_set('rHf', pg_temp.res('P29-HF', 'Emp B con OC', 'checked_out', 3, 5, 'P29-1', 'FICT-001'));
select lb_set('rHh', pg_temp.res('P29-HH', 'Emp B con OC', 'checked_out', -2, 0, 'P29-2', 'FICT-001'));
select lb_set('rHp', pg_temp.res('P29-HP', 'Emp B con OC', 'checked_out', -3, -1, 'P29-3', 'FICT-001'));
select lb_assert(public.lb_err(format($$select public.hostal_emp_record_historical_entry(%s,'Estadía futura que no es histórica','x')$$, lb_get('rHf'))) like '22023:HISTORICO_NO_APLICA%', 'ingreso histórico: una salida futura se rechaza (use el check-out normal)');
select lb_assert(public.lb_err(format($$select public.hostal_emp_record_historical_entry(%s,'Se retira hoy: debe usar el check-out','x')$$, lb_get('rHh'))) like '22023:HISTORICO_NO_APLICA%', 'ingreso histórico: una salida de hoy se rechaza');
select lb_assert(public.hostal_emp_record_historical_entry(lb_get('rHp'), 'Salió ayer; se regulariza el ingreso', 'recep')->>'result' = 'registrado', 'ingreso histórico: salida anterior a hoy se registra');
select lb_assert((select count(*) from public.hostal_emp_events where reservation_id in (lb_get('rHf'), lb_get('rHh')) and event = 'historical_entry') = 0, 'los rechazados no dejan evento');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'P29-HP') = 1, 'el ingreso histórico mantiene la alerta documental pendiente (retirada sin regularizar)');
-- «salida» = checked_out (respaldado por overlap.ts y hostal_free_rooms); «reservada»/«confirmada» NO son servicio efectivo para el control
select lb_assert(public.hostal_emp_is_service('salida', 'INTERNAL') and not public.hostal_emp_is_service('reservada', 'INTERNAL') and not public.hostal_emp_is_service('confirmada', 'INTERNAL') and not public.hostal_emp_is_service('pending', 'INTERNAL'), 'equivalencias: salida sí; reservada, confirmada y pending no');
select lb_set('rS1', pg_temp.res('P29-S1', 'Emp B con OC', 'salida', -5, -3, 'P29-4', 'FICT-001'));
select lb_set('rR1', pg_temp.res('P29-R1', 'Emp B con OC', 'reservada', -5, -3, 'P29-5', 'FICT-001'));
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'P29-S1') = 1, '«salida» con documentos pendientes aparece como retirada');
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date + 2) where code = 'P29-R1') = 0, '«reservada» no aparece en el control');

set role authenticated;
select lb_assert(public.lb_err($$select public.hostal_emp_coverage()$$) like '42501:%', 'authenticated no consulta la cobertura');
select lb_assert(public.lb_err($$select public.hostal_emp_record_historical_entry(1,'motivo suficiente','x')$$) like '42501:%', 'authenticated no registra ingresos históricos');
reset role;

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
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where code = 'E-B') = 0, 'registrar la OC después del check-out regulariza el pendiente');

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
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'hostal\_emp\_%') = 20, 'se revisan las 20 funciones de LB-EMP');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname like 'hostal\_emp\_%'
     and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))) = 0,
  'ninguna función LB-EMP es ejecutable por PUBLIC, anon ni authenticated');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('hostal_emp_set_company_terms','hostal_emp_add_doc_ref','hostal_emp_invalidate_doc_ref','hostal_emp_adjust_reservation_terms','hostal_emp_incorporate_historical','hostal_emp_checkout_review','hostal_emp_mark_verification_pending','hostal_emp_verify_pending','hostal_emp_pending_verifications','hostal_emp_doc_control','hostal_emp_missing')
     and has_function_privilege('service_role', p.oid, 'EXECUTE')) = 11, 'las 11 RPC quedan ejecutables por service_role (y por nadie más: ver comprobación anterior)');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'hostal\_emp\_%' and has_function_privilege('service_role', p.oid, 'EXECUTE')) = 13, 'service_role ejecuta solo las 11 RPC y 2 funciones puras; las demás son internas');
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
select lb_assert((select count(*) from public.hostal_emp_doc_control(current_date) where reservation_id = lb_get('rV1')) = 0, 'con la OC registrada ya no falta nada (alerta documental normal resuelta), pero la verificación sigue pendiente');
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

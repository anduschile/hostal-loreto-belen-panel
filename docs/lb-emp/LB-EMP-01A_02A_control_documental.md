# LB-EMP-01A / LB-EMP-02A — Condiciones por empresa y control documental de salidas

**Fecha:** 3-dic-2026 · **Estado:** rama independiente `feature/empresas-control-documental` (base `origin/master` `4911f26`, sin código de LB-COT-02); migración **E01 preparada y probada en base aislada, NO aplicada en producción**; todo detrás de la bandera `LB_EMP_DOC_CONTROL` (apagada por omisión). Correcciones finales del Prompt 25 en el §12.
**Origen:** Prompt 24 (decisiones de Fernando posteriores al diagnóstico del Prompt 23, `docs/LB-EMP_diagnostico_prompt23.md`).

## 1. Verificación del repositorio (requisito obligatorio)

| Comprobación | Resultado |
|---|---|
| `git rev-parse --show-toplevel` | `…/Loreto Belen/App-Hostal/hostal-app` (el repositorio correcto; el informe del Prompt 23 lo daba por «no git», pero la carpeta sí lo es) |
| `git remote -v` | `origin https://github.com/anduschile/hostal-loreto-belen-panel.git` |
| Rama | `feature/cotizaciones-aceptacion-reservas` (existe también en `origin`) |
| HEAD | `8941e491826eeeecb70bd500a089afd1250fec85` ✔ |
| `origin/master` tras `git fetch origin` | `4911f260baa5a784cfd6926cb2f4ddd1760b90a3` ✔ |
| Estado al comenzar | solo `docs/LB-EMP_diagnostico_prompt23.md` sin seguimiento (preservado) |
| Copia `Loreto Belen/LoretoBelen/hostal-app` | repositorio distinto (Create-Next-App, `master`, otro historial): **no se tocó** |

**Nota Prompt 25:** el desarrollo se desarrolló sobre `feature/cotizaciones-aceptacion-reservas`; esta rama independiente (`feature/empresas-control-documental`, base `origin/master`) incorpora **solo** el control documental. El trabajo de LB-COT-02 se conserva intacto en su rama.

No se ejecutó `git init`, ni se sobrescribió nada. `docs/lb-cot-02/`, `docs/seg-03b/` y `supabase/` **no tienen ninguna modificación** (`git status`).

## 2. Qué se implementó (y qué no)

**Sí:** LB-EMP-01A (condiciones por empresa) y LB-EMP-02A (referencias documentales, tablero de salidas, comprobación en check-out), más el diseño de la cotización interna (§9).
**No (a propósito):** retención de 24 h, conversión sin titular, redistribución de pasajeros, cobro efectivo de Multiexport, liquidación, facturación electrónica/SII, guías de despacho fiscales, archivos adjuntos (futuro: H-09 + almacenamiento privado), cotización interna (solo diseño), tareas programadas.

## 3. Diseño

### 3.1 Condiciones por empresa (por **id**, nunca por nombre)
Tablas nuevas separadas de `hostal_companies` (que conserva su política histórica y **no se modifica**; no se reabre PostgREST):

- `hostal_company_terms`: banderas `internal_quote`, `send_quote_to_client`, `direct_booking`, `pending_roster_allowed`, `ceco_required`, `doc_tracking`, notas, `version`. **Sin fila = todo apagado** (no se asume OC, CECO ni tratamientos especiales; la migración **no inserta nada**: ninguna empresa real cambia).
- `hostal_company_doc_groups (company_id, group_no, doc_kind)`: documentos requeridos como **grupos**. Todos los grupos deben cumplirse (**Y**); dentro de un grupo basta uno (**O**). «OC» = `[oc]`; «OC o HES» = `[oc,hes]`; «OC y HES» = `[oc],[hes]`. No es un motor de reglas: dos niveles fijos.
- `hostal_company_terms_log`: historial de cada cambio de configuración.
- Solo se pueden exigir `oc`, `hes`, `confirmacion_empresa`, `constancia_alojamiento`, `otro_respaldo`. El CECO tiene su propia bandera; lo tributario (factura, boleta, guía) **no** es requisito comercial. Los requisitos solo se aceptan con `doc_tracking` activo.
- Modificar: permiso `companies:terms` (**solo superadmin**, matriz central). Recepción consulta.
- `pending_roster_allowed`, `internal_quote`, `direct_booking`, `send_quote_to_client` **solo se registran**: todavía no cambian ningún flujo (ver §9 y §11).

### 3.2 Condiciones de cada operación (inmutables salvo ajuste justificado)
`hostal_reservation_doc_terms` guarda **la copia** de las condiciones al crear la reserva (trigger `AFTER INSERT` sobre `hostal_reservations`, y al cambiar de empresa solo si la reserva no ha salido). Cambiar la empresa después **no altera** una operación ya acordada (probado). Un cambio de empresa con documentos vigentes no reescribe la copia: exige ajuste justificado (`docs:adjust`, solo superadmin, motivo ≥ 10 caracteres, queda en el historial con el antes/después).
El trigger es la **única** modificación sobre `hostal_reservations` (ninguna columna nueva; no toca el trigger de inventario ni el candado de disponibilidad).

### 3.3 Referencias documentales (`hostal_doc_refs`)
Una tabla común, vinculada a la reserva, con alcance **opcional por pasajero** (`guest_id`: solo el titular o un acompañante identificado de esa reserva; **nunca se inventan pasajeros**).

| Categoría | Tipos | Procedencia |
|---|---|---|
| Autorización comercial | `oc`, `hes`, `confirmacion_empresa`, `otro_respaldo` | empresa |
| Centro de costo | `ceco` | empresa |
| Respaldo administrativo | `constancia_alojamiento` | hostal |
| Respaldo tributario | `factura`, `boleta`, `guia_despacho_externa` | documento tributario externo |

Registra referencia (1–80), fecha de emisión/recepción (hoy por omisión), empresa, reserva, pasajero, responsable (de la sesión del servidor), estado (`vigente`/`invalidado` con motivo y responsable) y observaciones. **Múltiples sin duplicar:** índice único parcial sobre vigentes (reserva, tipo, referencia normalizada, alcance) + candado por reserva (probado con dos sesiones simultáneas). Una **cotización no es un tipo de documento**: nunca satisface un requisito. Registrar OC/HES/factura/constancia **no** toca `invoice_status`, pagos ni montos; la situación tributaria se informa **aparte**.

### 3.4 Qué falta y cuándo es urgente
- **Qué falta** lo decide una sola función SQL (`hostal_emp_missing`), usada por el tablero, la ficha y el check-out (no hay dos lógicas que se desincronicen).
- **Cuándo es urgente** lo decide `src/lib/docs/exitControl.ts` (puro, probado): hora de salida del hostal (`HOSTAL_CHECKOUT_TIME`, por omisión **11:00**, la que indica el PDF de cotización) en **America/Punta_Arenas** (Magallanes, UTC-3 todo el año), sobre la **fecha de salida real de cada reserva**.

| Grupo | Regla |
|---|---|
| Salida del día (urgente) | `check_out` = hoy (Magallanes) y aún no pasó la hora de salida |
| Atrasada (urgente) | pasó la hora de salida sin check-out |
| Prioritaria | ≤ 24 h a la salida (propuesto) |
| Preventiva | ≤ 48 h (propuesto) |
| Retirado | `checked_out` con pendientes: **la alerta no se elimina al hacer check-out**; permanece hasta regularizar |

Se recalcula en cada consulta (registrar o invalidar un documento, cambiar la salida, hacer check-out, ajustar un requisito): **sin tareas programadas ni estados guardados**. Excluye canceladas, rechazadas, bloqueadas, **pendientes** (aún no son servicio efectivo) y derivaciones externas.

### 3.5 Corte de implementación y revisión histórica
Las reservas anteriores a la activación **no tienen copia de condiciones** y por tanto **no generan alertas** (su situación documental se desconoce). Cada una puede incorporarse **explícitamente** desde su ficha («Incorporar al control (revisión histórica)»), con las condiciones **actuales** de la empresa y origen `revision_historica` en el historial. Activar el seguimiento de una empresa después **no** crea copias retroactivas (probado). Propuesta: activar el seguimiento empresa por empresa y revisar manualmente solo las estadías vigentes o recientes de esa empresa.

### 3.6 Check-out
Antes de registrar `checked_out` el **servidor** (no solo el navegador) consulta lo requerido y lo registrado. Si falta algo exige `doc_review {acknowledged:true, justification ≥10}`; sin eso responde **409 `documentacion_pendiente`** con lo que falta (comercial y tributario por separado) y lo registrado, **sin escribir el estado**. Con la revisión, queda en el historial: usuario, fecha, documentación faltante y justificación, y el check-out continúa. **Nunca impide físicamente la salida ni mantiene ocupada la habitación.** Aplica a las dos rutas que pueden dejar una reserva en `checked_out`: `PATCH /api/reservations/[id]/status` (Libro del día) y `PUT /api/reservations` (formulario). Si la comprobación falla por un problema técnico (p. ej. migración sin aplicar con la bandera encendida) **el check-out continúa** y el fallo queda en el registro del servidor.

## 4. Seguridad y compatibilidad con LB-COT-02 / SEG-03B / H-03

- Tablas nuevas: **RLS activo, sin políticas, sin privilegios para `anon`/`authenticated`/PUBLIC**; `service_role` solo **lee**; toda escritura por RPC `SECURITY DEFINER` (`search_path` fijo) ejecutables **solo por `service_role`**. Historial `hostal_emp_events` append-only (trigger + privilegios).
- Permisos en la matriz central: `docs:read`, `docs:write` (superadmin y recepción); `companies:terms`, `docs:adjust` (**solo superadmin**, permisos nuevos: recepción no pierde nada que ya tuviera). Housekeeping: sin acceso. Prueba estática `auth-enforcement` actualizada con los 7 handlers nuevos (autorización lo primero).
- Validación Zod **estricta** (`.strict()`): un cuerpo con `created_by`, `status`, `category`, etc. se rechaza; el responsable sale de la sesión.
- LB-COT-02 **no se modifica**: ningún archivo de `src/lib/quotes/`, `src/app/api/quotes`, `src/app/api/public` ni las migraciones 01–03 importa ni referencia LB-EMP (prueba estática). Tokens, PDF, máquina de estados, concurrencia, banderas `QUOTE_*` intactos.
- Los textos de error de la base no llegan al navegador (códigos conocidos → mensaje; el resto → 500 genérico).

## 5. Propuesta SQL y dependencias entre migraciones

Archivo: `docs/lb-emp/migraciones/E01_empresas_control_documental.sql` (+ `E01_rollback.sql`). Serie **«E»**, independiente de la serie de LB-COT-02. **No requiere** 02 ni 03; depende solo de `hostal_companies`, `hostal_reservations`, `hostal_guests`.

| Tipo de cambio | Detalle |
|---|---|
| Tablas nuevas (6) | `hostal_company_terms`, `hostal_company_doc_groups`, `hostal_company_terms_log`, `hostal_reservation_doc_terms`, `hostal_doc_refs`, `hostal_emp_events` |
| Restricciones | CHECK de tipos/procedencia/estado/largos; categoría generada; coherencia procedencia↔categoría |
| Índices | parcial de vigentes por reserva; único parcial anti-duplicado |
| Triggers | append-only del historial; copia de condiciones (`AFTER INSERT` y `AFTER UPDATE OF company_id` en `hostal_reservations`, con revisión de cambio de empresa); **archivo previo a la eliminación** de una reserva (`BEFORE DELETE`, no bloquea) |
| RPC (16) | `set_company_terms`, `add_doc_ref`, `invalidate_doc_ref`, `adjust_reservation_terms`, `incorporate_historical`, `checkout_review`, `doc_control`, `mark_verification_pending`, `verify_pending`, `pending_verifications`, **`resolve_company_change`, `incorporation_scope`, `incorporate_current`, `record_historical_entry`, `coverage`** (+ `hostal_emp_missing`, 2 funciones puras y 8 auxiliares internas = **26 funciones**, todas solo `service_role`). Todo el archivo es transaccional (`begin … commit`) |
| Políticas RLS | **ninguna** (RLS sin políticas) |
| Columnas en tablas existentes | **ninguna** |

**Secuencia recomendada:** `01` (aplicada) → **`E01`** → (después, y por separado) `02` → `03`. Probada en la base aislada **aplicando E01 sin 02 ni 03**, luego 02, 03, **reaplicando E01 (idempotente)** y ejecutando la suite completa. Revertir: bandera apagada (inmediato) o `E01_rollback.sql` (borra datos; exportar antes si hay referencias reales).

## 6. Activación (cuando se decida; nada de esto se hizo)
1. Respaldo y aplicar `E01` manualmente en Supabase (SQL Editor), como se hizo con SEG-03B.
2. Desplegar el código con `LB_EMP_DOC_CONTROL` apagada → comportamiento idéntico al actual (verificado: la bandera apagada no consulta nada).
3. Encender `LB_EMP_DOC_CONTROL=1` (y, si corresponde, `HOSTAL_CHECKOUT_TIME`).
4. Un superadmin configura **una** empresa piloto (Empresas → icono «Condiciones»), crea una reserva de prueba, registra/invalida documentos, prueba el check-out con pendientes.
5. Empresa por empresa; reservas vigentes de esa empresa: «Incorporar al control».

## 7. Inventario de archivos

**Nuevos:** `docs/lb-emp/migraciones/E01_empresas_control_documental.sql`, `E01_rollback.sql`; `docs/lb-emp/capturas/*.png`; este documento; `src/lib/docs/{kinds,config,exitControl,repository,checkoutGuard,actor,http}.ts`; `src/lib/validators/docs.ts`; `src/app/api/reservations/[id]/documents/{route.ts,terms/route.ts,historical/route.ts}`; `src/app/api/companies/[id]/terms/route.ts`; `src/app/panel/documentos/page.tsx`; `src/app/panel/dashboard/DocExitControl.tsx`; `src/components/docs/{CheckoutDocDialog,CompanyTermsModal,DocControlList,DocExitControlView,DocFlag,DocManager}.tsx`; pruebas `tests/db/51_emp_documental.sql`, `tests/docs-{exit-control,checkout-guard,routes,schema-compat}.test.ts`.
**Modificados:** `src/lib/auth/permissions.ts` (+4 permisos, +1 página); `src/lib/validators/reservation-status.ts` (+`doc_review`); `src/app/api/reservations/[id]/status/route.tsx` y `src/app/api/reservations/route.ts` (comprobación del check-out); `src/app/panel/dashboard/page.tsx`; `src/app/panel/empresas/{layout,page}.tsx`; `src/app/panel/libro-dia/DaybookClient.tsx`; `src/app/panel/reservas/{page,ReservasList}.tsx`; `src/components/reservations/ReservationFormModal.tsx`; `package.json` (`npm test` incluye las 4 suites); `tests/auth-enforcement.test.ts`, `tests/auth-permissions.test.ts`, `tests/rpc-permissions.test.ts` (inventarios actualizados), `tests/db/run.mjs` (E01 en 3 posiciones + S16).

**Agregados en el Prompt 25:** `src/app/api/reservations/[id]/documents/verify/route.ts`, `src/components/docs/VerifyButton.tsx`, `tests/db/run-emp.mjs` (corredor SQL propio de esta rama) y `tests/db/emp-integration.ts` (código real contra la base aislada); cambios en `config.ts`, `exitControl.ts`, `checkoutGuard.ts`, `repository.ts`, `DocControlList`, `DocExitControlView`, `DocManager`, la ruta GET de documentos y E01.

## 8. Resultados de pruebas (datos ficticios; PostgreSQL aislado local)

| Suite | Resultado |
|---|---|
| `npm test` (rama independiente) | **349/349** (277 de la base `origin/master` + 72 nuevas) |
| BD aislada `tests/db/run-emp.mjs` | **367/367** (Prompt 27: +26, Prompt 29: +8; detalle anterior: 333) (compat. A, B y B reaplicada: 21 c/u; `51_emp_documental.sql`: 228; concurrencia: 2 + 2; código real con la bandera encendida contra E01: 15; rollback: negativa con datos + ejecución confirmada; compat. A tras rollback: 21) |
| SEG-03B `run-seg03b.mjs` | **172/172** (sin cambios) |
| Composición con LB-COT-02 (comprobación única, no incluida en esta rama) | **665/665**: suite completa de la rama de cotizaciones (01+02+03) con esta E01 y esta `51` aplicadas encima |
| `next build` | correcto (aparece `/panel/documentos`) |
| `tsc --noEmit` | **10 errores, todos históricos** (los mismos que `origin/master`; ninguno nuevo) |
| `npm audit` / `npm audit --omit=dev` | **0 vulnerabilidades** |
| `git diff --check` | limpio |

**Por qué los totales son menores que en la rama de LB-COT-02 (488 / 524):** esa rama suma sus propias suites de aceptación y conversión (452 pruebas previas y 378 comprobaciones SQL, incluidas las de las migraciones 02/03). Esta rama parte de `origin/master`: sus 277 pruebas y 172 comprobaciones SEG-03B son su base real; las 44 pruebas nuevas son las del control documental (en la otra rama eran 36: las 8 de más cubren hora/zona de Magallanes, límites 48/24 h, verificación pendiente y permisos de página).

Cobertura de lo exigido: empresa sin OC / con OC / «OC o HES» / «OC y HES»; CECO por pasajero (y rechazo de pasajero ajeno); salida > 48 h, ≤ 48 h, ≤ 24 h y del día; cambio de fecha de salida; registro que elimina el pendiente; invalidación que lo reactiva (solo cuando no queda otro vigente); check-out completo; check-out con pendientes + observación (y rechazos sin revisión, sin observación suficiente o con campos manipulados); reserva retirada que conserva su alerta y se regulariza después; cotización aceptada vinculada que **no** cubre un requisito; reservas históricas sin copia ni alertas; incorporación explícita; cambio de empresa; roles (housekeeping/inactivo/sin sesión sin tocar datos; recepción no configura; superadmin sí); privilegios directos (`anon`/`authenticated` denegados, `service_role` solo lectura); concurrencia real con dos sesiones. Entorno: PostgreSQL 19 embebido (binarios en carpeta temporal, fuera del proyecto, puerto 54329, base `lbcot_test`); **nunca** se conectó a Supabase.

**Capturas** (no se versionan; se entregan aparte, solo datos ficticios; generadas renderizando los componentes reales con datos de ejemplo, sin tocar el servidor ni Supabase): `01` dashboard con pendientes, `02` dashboard sin pendientes, `03` ficha de empresa, `04` registro documental de una reserva, `05` check-out con documentación pendiente.

## 9. Cotización interna vinculada — propuesta concreta para la siguiente intervención

**Qué se quiere:** cotización interna también para reservas corporativas directas, sin envío al cliente ni aceptación ficticia, sin duplicar reservas/ingresos/pagos, conservando la propuesta original y diferenciando ajustes.

**Diseño sobre el cotizador existente (sin estructura paralela):**
1. **Origen:** una columna `origin` en `hostal_quotes` (`comercial` por omisión | `interna`). Una interna nace `enviada`-equivalente **sin** pasar por el envío: se usa un estado terminal propio de la máquina (propuesta: reutilizar `aceptada` con `accepted_via='interna'`, **nunca** con token ni evento de decisión del cliente) o, más conservador, un estado `interna` fuera de la máquina comercial. Recomendación: **estado nuevo `interna` + `accepted_via` sin uso**, para que ningún indicador de aceptación la cuente.
2. **Vínculo con la reserva:** reutilizar `hostal_reservations.quote_id` + `quote_item_key` (índice único `(quote_id, quote_item_key)`) de la **migración 03**. Es suficiente para vincular reservas **existentes**: «una única cotización por operación» = un `quote_id`; reservas agrupadas = varias filas con el mismo `quote_id` y claves `L{línea}-R{hab}-S{tramo}`.
3. **Prerrequisito de esquema:** esas dos columnas hoy viajan **dentro de la 03** junto con la conversión y el trigger de inventario. **Recomendación: separar una «03a» mínima** (solo `quote_id`, `quote_item_key`, FK `ON DELETE RESTRICT` y los dos índices; sin RPC ni cambios de comportamiento), aplicable sin activar la conversión. Así la cotización interna no depende de que la conversión esté lista. Alternativa: esperar a la 03 completa.
4. **Sin duplicados:** la interna **no crea reservas** (vincula las existentes) ni pagos; `total_price` de la reserva no cambia. Los importes de la interna salen del cálculo existente (fuente única).
5. **Propuesta original vs ajustes:** el contenido enviado ya es inmutable (versión/hash). Un ajuste posterior crea una **nueva versión** de la interna (no edita la anterior) y deja evento en `hostal_quote_events`.
6. **Sin envío:** la interna no entra al flujo `send`; el botón no se ofrece cuando `origin='interna'`.
7. **No cierra alertas documentales:** una cotización interna **nunca** cubre OC/HES/CECO (ya garantizado: no es un tipo de documento; hay prueba).
8. **Activación por empresa:** la bandera `internal_quote` (ya registrada en la ficha) decide si se ofrece generarla.

## 10. Definiciones comerciales pendientes (no inventadas)

| # | Pendiente | Hoy |
|---|---|---|
| 1 | ~~Hora de salida (check-out) del hostal~~ | **Resuelto (Prompt 25):** 11:00, según el PDF COT-0022 («Check-out: hasta las 11:00 hrs»); sigue configurable con `HOSTAL_CHECKOUT_TIME`. |
| 2 | Umbrales de aviso 48 h / 24 h | Propuestos por Fernando; configurados en `DOC_THRESHOLDS` |
| 3 | ~~¿Recepción puede ajustar requisitos?~~ | **Resuelto (Prompt 25):** no. Superadmin configura empresas y hace el ajuste excepcional; recepción consulta, registra/invalida referencias y registra la salida con observación; housekeeping sin acceso. |
| 4 | ¿Cuándo se considera cumplida la OC cuando es **por pasajero** (Multiexport/AquaChile)? | Hoy: cualquier OC/HES vigente de la reserva cubre el requisito de la reserva; el CECO ya admite modalidad **por pasajero** (Prompt 26). Granularidad por pasajero para OC/HES queda abierta |
| 5 | Granularidad del CECO (por reserva, por pasajero o por noche) | **Configurable por empresa (Prompt 26):** `reserva` (por omisión: basta un CECO vigente) o `pasajero` (uno por cada pasajero identificado). Por noche: no |
| 6 | Estadías **pendientes** (web/sin confirmar) | Excluidas del control hasta confirmarse |
| 7 | Derivaciones externas (`EXTERNAL`) | Excluidas |
| 8 | Reservas históricas: ¿qué ventana revisar? | Incorporación manual, empresa por empresa |
| 9 | ¿Se exige también respaldo tributario antes de la salida? | No: se informa aparte; no genera alerta |
| 10 | Corte de alertas atrasadas muy antiguas | Todas las `retirado` sin regularizar permanecen listadas |

## 11. Límites y riesgos conocidos

- **La bandera apagada deja el sistema igual que hoy.** Con la bandera encendida y la migración sin aplicar, el dashboard muestra «No se pudo calcular el control documental» (a propósito no se oculta) y el check-out **no se bloquea**.
- **Solo las rutas de la aplicación** aplican la revisión de check-out: una escritura directa con `service_role` fuera de la aplicación no pasa por ella (es consistente con «advertir y registrar», no «impedir»).
- Si el trigger de copia fallara (no se espera: es una inserción simple), la reserva no queda controlada hasta incorporarla manualmente; no rompe la creación de la reserva… salvo que el propio trigger lance un error, en cuyo caso la inserción fallaría. Cubierto por las pruebas de la base, pero es el punto a vigilar tras aplicar E01.
- `PATCH /api/companies/[id]` conserva el *mass-assignment* ya registrado como **H-04**; las condiciones de LB-EMP viven en tablas aparte, por lo que ese hueco **no** permite modificarlas.
- `hostal_companies` mantiene su política histórica de PostgREST (fuera de este alcance; no se reabrió).
- La nómina pendiente autorizada **solo se registra**; la conversión sin titular, el cálculo de Multiexport y la retención de 24 h siguen sin implementar.
- Las capturas son de componentes reales con datos de ejemplo; no se probó la interfaz contra el servidor real ni Supabase.

## 12. Correcciones finales (Prompt 25)

### 12.1 Hora y zona horaria
- Hora de salida por omisión: **11:00** (PDF COT-0022: «Check-out: hasta las 11:00 hrs»), configurable con `HOSTAL_CHECKOUT_TIME`.
- Zona operativa **de este módulo**: `America/Punta_Arenas` (UTC-3 fijo). No se tocó ninguna otra función horaria del sistema (el resto sigue con `America/Santiago`).
- Pruebas: diferencia estacional Santiago/Magallanes (en invierno austral el 11:00 de Santiago es 15:00Z y el de Magallanes 14:00Z; en verano coinciden; el «día de hoy» también difiere de madrugada), y límites exactos de **48 h, 24 h** y **salida del día** (con ±1 s), incluida la medianoche local.

### 12.2 Permisos
Superadmin: configura empresas y hace el ajuste excepcional de requisitos de una reserva. Recepción: consulta, registra e invalida referencias y registra la salida con observación; **no** puede modificar requisitos (la ruta exige `docs:adjust`; la ficha ni siquiera ofrece el botón). Housekeeping: sin acceso (API, página `/panel/documentos` y bloque del dashboard). Invalidaciones y correcciones guardan usuario, fecha y motivo (columnas + historial append-only).

### 12.3 Fallo técnico durante la comprobación de salida
El check-out **sigue sin bloquearse**, pero ya no se pierde: se registra una **verificación pendiente** (evento `verificacion_pendiente` en el historial append-only; estado = último evento de la reserva). Se muestra en el dashboard y en la ficha de la reserva hasta resolverse, con botón «Reintentar verificación» (`POST /api/reservations/[id]/documents/verify`). Se resuelve también automáticamente cuando una comprobación de check-out posterior termina bien. Registrar un documento **no** la borra (solo una comprobación exitosa lo hace); lo que falte después sigue como alerta documental normal. Si ni siquiera se puede guardar la marca, la respuesta del servidor lo indica (`doc_verification: "no_registrada"`) y el aviso se muestra al usuario. Si el cálculo del tablero falla, se muestra «No se pudo calcular…»; **nunca ceros**.

### 12.4 Documentos compartidos entre reservas
El índice anti-duplicado es **por reserva** `(reserva, tipo, referencia normalizada, pasajero)`: la misma OC/HES/factura puede registrarse en varias reservas (probado), y solo se rechaza repetirla dentro de la misma reserva y alcance. CECO por pasajero se conserva. No se construyó facturación agrupada ni gestor documental.

### 12.5 Verificación de integración (todo con prueba)
Creación manual de reservas (copia de condiciones por trigger), edición, **cambio de empresa** (rehace la copia solo si no hay documentos vigentes), **cambio de fecha de salida** (el tablero lee la fecha real), todas las rutas que registran check-out (`PATCH …/status` y `PUT /api/reservations`; probadas), conservación de requisitos históricos, incorporación manual de reservas previas a la activación, alertas tras el retiro, invalidación y permisos SQL (20 funciones, ninguna ejecutable por `PUBLIC/anon/authenticated`). **Bandera apagada y sin E01:** el código no consulta tablas ni columnas inexistentes (guarda, rutas, bloque del dashboard y página responden sin tocar la base; probado con la compatibilidad A y B contra esquemas reales). **Bandera encendida:** `tests/db/emp-integration.ts` ejecuta el código real del servidor contra PostgreSQL aislado con E01.

### 12.6 Cómo se integrarán después las reservas generadas por cotizaciones
1. El trigger `AFTER INSERT` sobre `hostal_reservations` copia las condiciones de la empresa **sea cual sea el origen**: la conversión de la migración 03 (y la futura cotización interna) heredarán el control sin código adicional, siempre que la reserva nazca con `company_id`.
2. Si la conversión crea la reserva sin empresa y se asigna después, el trigger `AFTER UPDATE OF company_id` copia las condiciones (origen `cambio_empresa`) mientras la salida no haya pasado.
3. Una reserva en estado `pending` queda con su copia pero **no alerta** hasta confirmarse (la regla «servicio efectivo» se evalúa en cada consulta).
4. Una cotización —aceptada, interna o no— **nunca** cubre un requisito: no es un tipo de documento (probado con y sin `quote_id`).
5. Al fusionar ambas ramas: aplicar `01 → E01 → 02 → 03` (E01 no depende de 02/03; la combinación se probó: 561/561). El vínculo `quote_id/quote_item_key` (03, o una «03a» mínima) es solo para la cotización interna y no afecta a este módulo.

### 12.7 Publicación independiente
Rama `feature/empresas-control-documental` desde `origin/master`; contiene solo: configuración de empresas, referencias, dashboard, control de check-out y verificación pendiente, E01 (+ rollback), pruebas y esta documentación. Sin migraciones 02/03, sin aceptación ni conversión. **Dependencias ocultas con LB-COT-02: ninguna** (prueba automática: ningún archivo del módulo importa cotizaciones ni nombra `quote_id`; E01 no referencia `hostal_quote*`; el módulo se aplicó y probó sobre `origin/master` puro).

## 13. Correcciones de la revisión independiente (Prompt 26)

Alcance congelado: solo estos hallazgos; la arquitectura no se rehízo. Todo detrás de `LB_EMP_DOC_CONTROL`; E01 sigue **sin aplicarse** en producción (versión definitiva transaccional, `begin … commit`).

### 13.1 Aislamiento de documentos por empresa
- `hostal_emp_missing` ya no evalúa referencias solo por reserva y tipo: una referencia satisface un requisito únicamente si es de la misma empresa de las condiciones (`d.company_id` nulo o igual al de la copia). Los documentos **conservan su empresa y procedencia originales**; no se eliminan ni se reasignan.
- Si una reserva con documentos vigentes cambia de empresa (incluido a `null`), el trigger **no** reescribe nada: la reserva queda en **«revisión de cambio de empresa pendiente»** (estado derivado: `copia.company_id ≠ reserva.company_id`, más evento `company_change_pending`). Mientras esté pendiente: ningún documento satisface requisitos, no se pueden registrar documentos nuevos (`REVISION_EMPRESA_PENDIENTE`), el tablero la muestra (clase «Cambio de empresa por revisar») y el check-out exige revisión explícita con observación.
- Se resuelve **explícitamente** con `hostal_emp_resolve_company_change` (motivo ≥ 10 caracteres; usuario y fecha en el historial `company_change_resolved`): `nuevas_condiciones` (la reserva adopta las de la empresa actual; recepción puede) o `sin_seguimiento` (excepción que retira el seguimiento; solo superadmin). Si la reserva vuelve a la empresa original se resuelve sola; si no tenía documentos vigentes y la salida no pasó, las condiciones se rehacen con las de la empresa nueva (la copia anterior queda en el historial).
- **PUT /api/reservations:** `guardCheckout` corre antes de `updateReservation`, de modo que una edición que cambia la empresa **y** registra el check-out se comprobaría contra la empresa anterior. Se **rechaza** (409, `empresa_y_salida_simultaneas`, sin escribir nada): primero se guarda el cambio de empresa y luego el check-out (que ya verá la revisión pendiente). Límite residual conocido: entre la comprobación y la escritura del estado hay una ventana de milisegundos; una invalidación en ese intervalo no se detecta en ese instante, pero la alerta reaparece en el tablero (las alertas de retirados son permanentes).
- Titular y acompañantes: la cobertura de CECO por pasajero se calcula en cada consulta sobre el titular y los acompañantes **actuales**; los CECO de quien ya no pertenece se conservan como «huérfanos» (informados, no eliminados) y no cubren a los actuales.

### 13.2 Facturación pendiente: seguimiento independiente
- Clases separadas y visibles: **respaldo comercial**, **CECO**, **cambio de empresa**, **facturación pendiente**, **verificación técnica pendiente** y «estadía finalizada pendiente de regularizar» (retirados con pendiente documental).
- Facturación: estadías **finalizadas** (`checked_out`) de reservas con seguimiento y `invoice_status ≠ 'invoiced'` (`pending` o `partial`); se listan aparte aunque los requisitos comerciales estén satisfechos. **No** modifica `invoice_status` (registrar una referencia de factura, OC, HES o cotización no lo toca; probado), no equivale a incumplimiento tributario, no emite facturas ni integra el SII, no duplica el módulo financiero: sale del seguimiento solo cuando ese módulo la marca facturada.
- **Totales sin doble conteo:** `total` = reservas **distintas** afectadas; las clases se solapan y no se suman (una reserva con OC, CECO y facturación pendientes cuenta una vez; el tablero nunca repite una reserva).

### 13.3 CECO por reserva o por pasajero
- `ceco_mode` por empresa (`reserva` por omisión → comportamiento anterior intacto; `pasajero`), copiado a cada reserva (ajustable por operación, solo superadmin, con motivo).
- Modalidad `pasajero`: pasajeros aplicables = titular + acompañantes **identificados** (`guest_id`); cada uno necesita su CECO vigente. Un CECO sin pasajero asociado no cubre a los individuales; un acompañante con nombre pero sin identificar queda como pendiente («n sin identificar»). Nunca se vincula por nombre. No se configuró AquaChile ni ninguna empresa real.

### 13.4 Incorporación supervisada de estadías vigentes
- La historia finalizada sigue excluida. Nueva acción **supervisada** (solo superadmin) en la ficha de la empresa: «Revisar alcance» muestra la cantidad y el detalle antes de aplicar; «Incorporar N estadías» exige la cantidad vista (si el alcance cambió, `ALCANCE_CAMBIO`, no se aplica).
- Alcance: reservas `INTERNAL` de esa empresa configurada, sin copia de condiciones, **alojadas** (`checked_in`) o **confirmadas** con salida desde hoy. No marca documentos como recibidos; registra usuario y origen (`incorporacion_vigente`) por reserva y un evento de lote. Probado: una estadía creada antes de E01 y aún vigente aparece en el dashboard tras incorporarse.

### 13.5 Exactitud y actualización del dashboard
- **Límites de PostgREST/Supabase:** por omisión una respuesta se corta en silencio a 1000 filas (configurable en el proyecto). Las RPC de lectura son paginables (`p_limit`/`p_offset`, orden determinista, tope 5000 por llamada) y el repositorio pagina avanzando por las filas **realmente recibidas** (un tope menor no trunca), deduplica por reserva y falla con error si se superan 50 000 filas (nunca un conteo incompleto). Un fallo en cualquier página o consulta lanza: la vista muestra «No se pudo calcular…», no ceros.
- **Actualización periódica sencilla:** cada 60 s mientras la página está abierta (`/api/docs/control`, solo lectura), con una sola consulta en vuelo, sin refrescar si la pestaña está oculta, hay un campo con el foco o un diálogo abierto. Si falla, **conserva lo último comprobado** y lo avisa. Muestra «Última comprobación satisfactoria: HH:mm». Sin cron ni servicios externos.

### 13.6 Integridad del check-out y permisos
- **Acceso directo desde el navegador:** el cliente de navegador solo se usa para autenticación (`AuthContext`; ninguna escritura). Según el estado documentado de producción (SEG-01, 02/12/2026), todas las tablas `hostal_*` tienen RLS activo **sin políticas**, por lo que `anon`/`authenticated` no pueden actualizar el estado ni eliminar reservas: el control del servidor no se puede eludir desde el navegador. Se replicó en la base aislada (UPDATE/DELETE directos como `authenticated` no alcanzan ninguna fila; `anon` sin privilegios; sin políticas sobre `hostal_reservations`). **No se consultó producción**: el estado real debe confirmarse cuando se autorice. Riesgo documentado: si en el futuro se agregara una política permisiva sobre `hostal_reservations`, el control documental podría eludirse; cualquier política nueva debe revisarse contra este módulo.
- **Eliminar una reserva** borraba por cascada sus referencias y condiciones. Protección acotada: un trigger `BEFORE DELETE` las **archiva** en el historial append-only (sin FK) con el código, estado, fechas, condiciones y todas las referencias; no bloquea la eliminación (flujo actual intacto) y no escribe nada si la reserva no tiene datos documentales (probado).

### 13.7 Migración y reversión
- E01 es transaccional completa (`begin … commit`), independiente de 02/03 (probada en la base aislada con y sin ellas: 632/632 con la suite completa de LB-COT-02) y con permisos verificados (26 funciones; 16 RPC + 2 puras ejecutables solo por `service_role`; ninguna por `PUBLIC`/`anon`/`authenticated`).
- **Estrategia principal de reversión: apagar `LB_EMP_DOC_CONTROL` y conservar los datos.** Con la bandera apagada la aplicación no consulta nada de E01. Los triggers permanecen instalados pero son **inertes mientras ninguna empresa tenga seguimiento configurado** (la configuración solo se escribe por la API protegida por la bandera): al crear, editar, cambiar de empresa o eliminar reservas solo leen `hostal_company_terms`/tablas propias y no escriben nada (probado). Si hubo empresas configuradas, los triggers siguen copiando condiciones y archivando al eliminar, lo cual es deseable para no perder trazabilidad.
- `E01_rollback.sql` (borra estructuras **y datos**) es último recurso: es transaccional y **se niega a ejecutarse si existe cualquier dato** salvo confirmación explícita (`set lb.emp_rollback_confirmar = 'ELIMINAR DATOS'`). No se recomienda con datos reales sin respaldo previo (`pg_dump` de las 6 tablas) y evaluación específica.

### 13.8 Límites y pendientes
- Granularidad por pasajero de **OC/HES** (Multiexport/AquaChile) sigue siendo una definición comercial pendiente; hoy solo el CECO la tiene.
- La paginación por desplazamiento puede omitir una fila si los datos cambian a mitad de una lectura de miles de filas; se deduplica y la siguiente actualización (60 s) lo corrige.
- Las capturas actualizadas son de componentes reales con datos ficticios, no del sistema contra Supabase.

## 14. Cierre de la revisión del PR #14 (Prompt 27)

Sin ampliar el alcance ni la arquitectura. Todo sigue detrás de `LB_EMP_DOC_CONTROL`; E01 sigue **sin aplicarse**.

### 14.1 Cobertura efectiva del CECO
- **Por pasajero:** se evalúan los **ocupantes declarados** (`adults + children`), no solo `companions_json`. Faltan identificar `max(declarados − pasajeros con ficha, acompañantes con nombre sin ficha + titular sin ficha, 0)`. Mientras quede algún pasajero aplicable sin identificar el CECO **no está completo**. Pruebas SQL con habitación **doble** y **triple** con identificación incompleta (un pasajero con CECO no basta).
- **Común por reserva:** solo satisface la referencia vigente de la empresa actual y **sin pasajero** o de un pasajero **vigente** de la reserva; una referencia individual huérfana (de alguien que ya no viaja) no cumple.

### 14.2 Aislamiento por empresa
- `company_id` nulo **ya no es comodín**: un documento sin empresa no satisface ningún requisito (solo lo haría una asociación explícita, autorizada y auditada, que esta versión no implementa).
- El índice anti‑duplicado incluye la empresa (`coalesce(company_id,0)`): la referencia de la empresa anterior ya no bloquea la equivalente de la nueva. Se conserva la historia; no hay reasignación ni borrado silenciosos.

### 14.3 Rutas que dejan una reserva en «checked_out»
- **POST /api/reservations** ya no permite crear directamente en `checked_out` (409 `checkout_directo_no_permitido`). La estadía histórica legítima se ingresa con `historical_entry.reason` (10–300 caracteres): la RPC `hostal_emp_record_historical_entry` deja un evento `historical_entry` con usuario (de la sesión) y fecha; la reserva sigue en alerta si le falta documentación. Si ese registro falla queda «verificación pendiente», nunca «completo».
- **PUT /api/reservations:** además del cambio de empresa, el cambio de **titular, acompañantes u ocupantes** junto con el check-out se rechaza (409 `pasajeros_y_salida_simultaneos`): la comprobación debe corresponder a los pasajeros efectivos. Con los mismos pasajeros (aunque cambie el orden) se comprueba normalmente. Cambiar pasajeros **sin** check-out sigue siendo posible.
- **Nunca** se bloquea físicamente la salida ni se mantiene una habitación ocupada: ambos rechazos son de **datos** y se resuelven guardando primero un cambio y luego el otro; el check-out con documentación pendiente sigue saliendo con observación.

### 14.4 Indicador de cobertura del dashboard
- `hostal_emp_coverage()` entrega empresas con control, reservas bajo seguimiento y total con condiciones. La vista muestra una línea compacta y distingue: **control activo sin pendientes** (verde, con la cantidad bajo seguimiento), **control activo con pendientes**, **sin empresas configuradas** (ámbar: «0 pendientes NO significa que todo esté revisado»), **empresas sin reservas bajo seguimiento** (ámbar) y **fallo técnico** (rojo, sin ceros). No se rediseñó el dashboard.

### 14.5 Validación (datos ficticios; PostgreSQL aislado)
`npm test` **346/346** · BD propia **359/359** · composición con LB-COT-02 **657/657** · SEG-03B **172/172** · build correcto · `tsc` **10** históricos · `npm audit` y `npm audit --omit=dev`: 0 vulnerabilidades · `git diff --check` limpio. Capturas: carpeta de entrega `_entrega_prompt27/capturas` (fuera del repositorio).

## 15. Bloqueos finales de activación (Prompt 29)

Sin ampliar el alcance. E01 sigue sin aplicarse en producción y la bandera sigue apagada.

### 15.1 Ingreso histórico desde la interfaz
- **Formulario de reservas:** al crear una reserva en «Check-out» con el control documental habilitado, el servidor responde 409 `checkout_directo_no_permitido` y el formulario muestra el campo **«Motivo del ingreso histórico»** (obligatorio, 10 a 300 caracteres, con contador). El motivo se envía como `historical_entry.reason`. Con la bandera apagada el servidor nunca lo exige y el formulario no cambia. Solo aparece al crear (no al editar).
- **Servidor:** además del motivo, la **fecha de salida debe ser anterior a hoy en America/Punta_Arenas**; una salida de hoy o futura se rechaza con 409 `historico_fecha_invalida` (para quien se retira hoy se mantiene el check-out normal con su comprobación documental). El responsable es el usuario autenticado (de la sesión). La RPC `hostal_emp_record_historical_entry` repite la validación de fecha como respaldo (`HISTORICO_NO_APLICA`).
- Se conserva el evento `historical_entry` y la alerta documental pendiente de la estadía; si el registro del evento falla queda «verificación pendiente».

### 15.2 Estados heredados (consulta agregada de solo lectura a producción, 03/12/2026, por fechas de estadía)
- **Equivalencia respaldada:** `salida` = `checked_out` (`IGNORED_STATUSES` de `overlap.ts` y `hostal_free_rooms` la tratan igual: estadía terminada que no ocupa habitación). E01 la incorpora: `hostal_emp_is_service`, facturación pendiente, retiradas y verificación pendiente; en TypeScript `isFinishedStatus`. Pasar de `salida` a `checked_out` no cuenta como check-out nuevo.
- **No se asume:** `reservada` y `confirmada` no son interpretadas por ningún módulo (solo se sabe que ocupan habitación); `pending` (web) sigue excluido; `cancelada` ya se excluía.
- **Hallazgos (producción):** las 474 `reservada`, 81 `confirmada` y 43 `salida` están **todas finalizadas** (salidas: ago-2025, sep-nov-2025 y hasta feb-2026): ninguna vigente, próxima ni futura. Corporativas: 415 + 79 + 41. No hay ninguna estadía corporativa vigente o futura con estado heredado, así que no hay impacto operativo ni se normalizó ningún dato.
- **Hallazgo adicional (decisión pendiente, sin cambios):** las únicas estadías corporativas **en casa hoy** (20, 18 con salida en 48 h) tienen estado `pending` de origen web, no `confirmed`/`checked_in`; con E01 activado quedarían fuera del control hasta que recepción actualice su estado. No se incluyeron `pending` por no haber respaldo funcional.

### 15.3 Entorno integral de pruebas
Ver `docs/lb-emp/entorno-pruebas/ENTORNO_PRUEBAS_INTEGRAL.md` (comparación Docker local / proyecto Free independiente, pasos, semilla ficticia y script de usuarios). Pendiente de que el usuario habilite uno de los dos caminos.

### 15.4 Verificación posterior de E01
`docs/lb-emp/migraciones/E01_verificacion_posterior.sql`: 37 comprobaciones de **solo lectura** (6 tablas, RLS, privilegios, 26 funciones y su ejecución, 3 triggers, huellas md5 de las estructuras existentes contra la línea base de producción, estado inicial vacío, cobertura 0/0/0, SEG-03B). Probada en base aislada.

### 15.5 Validación
`npm test` **349/349** · BD propia **367/367** · composición con LB-COT-02 **665/665** · SEG-03B **172/172** · build correcto · `tsc` 10 históricos · `npm audit` y `--omit=dev`: 0.

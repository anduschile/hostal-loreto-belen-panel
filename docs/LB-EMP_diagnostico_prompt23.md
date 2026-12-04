# PROMPT 23 — Diagnóstico funcional y diseño técnico acotado (LB-COT-02 / LB-EMP-01 / LB-EMP-02)

Fecha: 3-dic-2026. **Solo diagnóstico.** No se modificó código, esquema, datos, rama ni producción; no hay migraciones ejecutables en este documento (los fragmentos SQL son descriptivos).

## 0. Alcance y límites de la verificación

- **Copia inspeccionada:** `App-Hostal/hostal-app` **no es un repositorio git** (`git rev-parse` falla). Rama `feature/cotizaciones-aceptacion-reservas` y commit `8941e49` **no se pudieron comprobar**; el estado se tomó de `docs/LB-COT-02_cotizaciones_reservas.md` (§1–§16), `MEJORAS_PENDIENTES.md`, `docs/seg-03b/`, las migraciones 02 y 03, el código de `src/` y el arnés `tests/db/00_base.sql` (que reproduce el esquema de producción consultado antes en solo lectura).
- **No se consultó Supabase de producción.** Lo que sigue **no verificado**: valores reales de `hostal_rooms.room_type` (¿existe alguno `single`/`individual`?), uso real de las columnas heredadas `amount_total / amount_paid / balance_due / billing_status / primary_guest_id`, cálculo de saldos en `PagosClient`, contenido de la página de auditoría. Una lectura de metadatos/`select distinct room_type` bastaría; se propone, no se ejecutó.
- Las cifras del arranque (452 / 378 / 172) provienen del enunciado; la documentación local llega a 408 / 219 (cortes anteriores).

---

## 1. Resumen ejecutivo

1. **La base ya sirve para casi todo.** El inventario se bloquea a nivel de **habitación completa** (`room_id` + solape de fechas, candado `hostal_public_booking`), de modo que «single en una habitación mayor» no ofrece plazas sobrantes **sin cambiar nada**. Lo que falta es *registrar* la ocupación contratada y relajar la equivalencia (hoy `DEFAULT_EQUIVALENCES` exige el mismo tipo y la habitación `single` quizá ni exista: toda single exigiría «confirmación supervisada»).
2. **Retención = reserva `pending` + `hold_expires_at`.** Ese mecanismo ya existe (solicitudes web, 48 h), ya bloquea frente a reservas manuales, web y conversión (trigger de inventario, `hostal_free_rooms`, `overlap.ts`, calendario) y **ya expira de forma perezosa** (los holds vencidos se ignoran en las cuatro rutas). Recomendación: **filas reales de `hostal_reservations` vinculadas a la cotización** (`quote_id`, `quote_item_key`), creadas por una RPC nueva bajo el mismo candado, y **adoptadas** (no duplicadas) por la conversión. No se crea tabla paralela de retenciones ni segundo motor de disponibilidad.
3. **Semántica financiera:** el código ya trata `reservation.total_price` como **bruto con IVA** (voucher: `net = total/1.19`; conversión: reparte `q.total`), mientras que cotizaciones guardan `gross/discount/net/iva/total` y las comidas guardan neto. Es compatible conservar `total_price` = final con IVA. Para empresas se **presenta** neto + IVA + total derivándolo; se recomienda guardar el neto exacto en una columna nullable (`price_net`) para evitar diferencias de $1 (ya hubo un caso).
4. **Reserva corporativa sin titular:** la BD **admite** `guest_id` nulo (FK `ON DELETE SET NULL`); lo exigen el validador Zod de `/api/reservations` y la RPC de conversión. Calendario, Libro del Día y Pagos ya toleran «Sin Huésped». **Pero** la sincronización de comidas (`consumption/sync`) agrupa por `guest_id` y `hostal_meal_consumption.guest_id` es `NOT NULL`: una reserva sin titular **rompería/ignoraría** ese flujo (caso Multiexport, que es justamente el cliente del módulo de menús). Se requiere filtro explícito y bloqueo de check-in sin titular.
5. **CECO / OC / HES / guía:** **no existe ningún campo** (búsqueda en código y SQL). Solo hay `invoice_number/status/date/notes`, `payments.document_type` (incluye `guia`) y notas libres. Se propone **una tabla de referencias documentales** (N filas por reserva o cotización, `kind` + `value`, alcance opcional por pasajero) que absorbe CECO, OC, HES y guía sin fijar la granularidad todavía.
6. **Configuración por empresa:** tres booleanos explícitos en `hostal_companies` (`allow_pending_roster`, `requires_ceco`, `requires_po`), con **instantánea** en la cotización/reserva al momento del acuerdo. Todo lo demás de la lista del cliente es excesivo hoy o ya existe.
7. **Separación:** el flujo comercial (aceptación electrónica, modalidad A) se puede entregar **ya**; la retención (B) requiere la 03 ajustada; solo **una** pieza de LB-EMP-01 (nómina pendiente) es prerrequisito de la conversión, y únicamente para empresas sin nómina. CECO y alertas de OC son independientes y pueden salir antes o en paralelo.

---

## 2. Inventario de funcionalidades reutilizables

| Pieza | Dónde (archivo / objeto) | Reutilización |
|---|---|---|
| Candado de inventario | `pg_advisory_xact_lock(hashtext('hostal_public_booking'))` en `hostal_public_create_request`, trigger `hostal_reservations_inventory_guard` y `hostal_rooms_status_lock` (mig. 03), RPC de conversión | La retención debe tomarlo igual |
| Hold | `hostal_reservations.hold_expires_at`; estados ignorados `cancelled, cancelada, rechazada, checked_out, salida`; hold vencido = `pending` con `hold_expires_at <= now()` ignorado (`overlap.ts:isExpiredHold`, trigger, `hostal_free_rooms`, RPC conversión) | Base de la retención |
| Habitaciones libres | `hostal_free_rooms(in,out)` (solo tipos matrimonial/doble/triple/cuadruple, excluye fuera de servicio/mantenimiento/archivada) | Propuesta de habitaciones para la retención |
| Solape TS | `src/lib/reservations/overlap.ts` (`findOverlaps`, `blocksRoom`), `overlapGuard.ts`, `overlapAuth.ts` | Motor del plan (`detectPlanConflicts`) |
| Motor de plan | `src/lib/quotes/conversion.ts` (tramos, claves `L{l}-R{h}-S{t}`, reparto por mayor resto, `OCCUPANCY_ADULTS`) | Las retenciones usan **las mismas claves** → permite adopción sin duplicar |
| Conversión supervisada | `conversionService.ts` (`roomsForItem`, `fitsCapacity`, `DEFAULT_EQUIVALENCES`, `sanitizeAssignments`), RPC `hostal_quote_generate_reservations`, `/api/quotes/[id]/convert`, `/panel/cotizaciones/[id]/asignacion` | Se extiende, no se reescribe |
| Máquina de estados + eventos | `stateMachine.ts`, tabla `hostal_quote_events` (append-only), `hostal_quotes_guard`, RPC `hostal_quote_record_decision / set_status_manual / issue_link` | Trazabilidad de la retención |
| Notificaciones a lo sumo una vez | `notifications*.ts`, reclamo en `hostal_quote_events` | Aviso interno previo al vencimiento |
| Dashboard acotado | `app/panel/dashboard/QuotesAttention.tsx` + `trackingRuntime.attentionList` | Patrón para el aviso de OC / retenciones por vencer |
| Permisos | `lib/auth/permissions.ts` (`quotes:convert`, `reservations:write`, `companies:write`, `dashboard:read`) | Sin permisos nuevos obligatorios |
| Snapshots | `company_name_snapshot`, `discount_*_snapshot`, `credit_days_snapshot` en reservas | Precedente para instantánea de condiciones |
| Acompañantes | `companions_json = [{name, document, guest_id?}]` | Nómina parcial / posterior |
| Facturación | `invoice_number/status/date/notes`, `/api/reservations/[id]/invoice`, Libro del Día | Eje administrativo ya independiente del estado operativo |
| Precios de menú | `hostal_companies.precio_preferencial/precio_normal` (netos), IVA 19 % en reportes de comidas | Único lugar que ya separa neto/IVA en datos |

---

## 3. Matriz de requerimientos y brechas

Formato: Requerimiento · Existente · Tabla/campo · Archivo/ruta · Limitación · Cambio mínimo.

| # | Requerimiento | Existente | Tabla/campo | Archivo / ruta | Limitación | Cambio mínimo |
|---|---|---|---|---|---|---|
| 1 | Ocupación single en habitación mayor | Cotización usa `single/doble/triple/cuadruple`; tarifas por ocupación; bloqueo por habitación completa | `hostal_quote_rates.occupancy`, `hostal_rooms.room_type/capacity_*` | `calc.ts:OCCUPANCIES`, `conversionService.ts:36,49`, `00_base.sql` (`hostal_free_rooms`) | `DEFAULT_EQUIVALENCES.single=["single"]`; el tipo de la habitación sale de texto libre; la reserva **no guarda** la ocupación contratada (solo `adults/children`, `notes`) | Equivalencia single → cualquier tipo con `capacity_adults ≥ 1`, ordenada por menor capacidad; columna `contracted_occupancy` (nullable) |
| 2 | No mostrar categoría física al cliente | La página/PDF públicos muestran ocupación, no habitación | `buildPublicQuoteView` | `lib/quotes/publicQuote.ts`, `cotizacion/[token]` | Ninguna | Ninguno (mantener prueba) |
| 3 | Semántica neto/bruto | Cotización: `gross, discount, net, iva, total` enteros; reserva: solo `total_price` (ingreso manual en el formulario) | `hostal_quotes.*`; `hostal_reservations.total_price`, `amount_total` (heredada) | `ReservationFormModal.tsx:617`, `ReservationVoucher.tsx:95` (`/1.19`), mig. 03 (reparte `q.total`), `stats.ts:214` | No está documentada; `billing_type` es solo etiqueta `particular|empresa`; reportes de empresas suman `total_price` sin distinguir IVA | Fijar por decisión: `total_price` = final con IVA; derivar neto/IVA en presentación; `price_net` opcional |
| 4 | Envío sin retención | Flujo actual (`sendQuote`) | — | `service.ts`, `/api/quotes/[id]/send` | — | Ninguno |
| 5 | Envío con retención 24 h | Hold existente (48 h web), sin vínculo con cotización | `hold_expires_at`, `quote_id`, `quote_item_key` (03) | RPC pública; `statusChange.ts` | La 03 solo **crea** reservas al convertir; no hay creación de retención, ni adopción, ni liberación; `statusChange` solo limpia el hold si `source=web` | RPC `hold_create/release`; adopción en conversión; `hold_hours` configurable |
| 6 | Aceptación posterior al vencimiento | Cotización vencida no admite respuesta; conversión revalida disponibilidad | `status`, RPC conversión | `stateMachine.ts`, mig. 03 | Sin retención no hay distinción | Conservar: aceptación comercial (si la cotización sigue vigente) + conversión sujeta a disponibilidad (ya ocurre) |
| 7 | Aceptación ≠ retención ≠ reserva ≠ nómina ≠ factura | Dos ejes: `status` y `conversion_status`; `invoice_status` aparte | `hostal_quotes.status/conversion_status`, `hostal_reservations.status/invoice_status` | `stateMachine.ts` | La página pública infiere «asignado/confirmado» contando reservas confirmadas | Añadir retención como sub-estado derivado (filas pendientes con hold activo) |
| 8 | Reserva corporativa sin titular | `guest_id` nullable en BD; Zod exige `guest_id`; RPC conversión exige huésped y `adults-1` acompañantes | `hostal_reservations.guest_id`, `companions_json` | `validators/reservations.ts:7`, mig. 03 (`HUESPED_INVALIDO`, `ACOMPANANTES_INCOMPLETOS`), `meal-services/.../sync/route.ts`, `guests-log/route.ts` | Comidas y registro de huéspedes asumen titular | Relajar solo vía RPC y solo con instantánea `allow_pending_roster`; bloquear `checked_in` sin titular; filtrar nulos en sync |
| 9 | Cambios de nómina / ocupación efectiva | `adults/children` en la reserva; sin historial; sin cambio de habitación auditado | `adults, children, companions_json, room_id` | `ReservationFormModal.tsx`, `/api/reservations` PUT | No hay registro de ajustes ni ocupación por noche | Tabla de eventos de reserva (EMP-01b); ocupación por noche **solo si** la fórmula lo exige |
| 10 | Importe final ≠ acordado | Acordado: reparto en `conversion_completada.detail.items`; final: `total_price` editable | `hostal_quote_events.detail`, `total_price` | RPC conversión | El PUT de reservas reescribe `total_price` sin motivo ni historial | Ajuste mediante RPC/ruta con motivo + evento; el acordado queda en la cotización inmutable |
| 11 | CECO | **No existe** | — | — | `notes/invoice_notes/channel_note/source_reference/external_reference` son texto libre y `external_reference` es de derivaciones | Tabla de referencias (`kind='ceco'`) |
| 12 | OC / HES / guía | **No existe**; `payments.document_type` incluye `guia` (tipo de documento de pago, no seguimiento) | `hostal_payments.document_type/document_number` | `types/hostal.ts:84` | — | Misma tabla de referencias (`oc`, `hes`, `guia_despacho`) con `received_at` |
| 13 | Configuración por empresa | `discount_*`, `credit_days`, `precio_*`, `is_active`, `rut`, `notes` | `hostal_companies` | `api/companies`, `panel/empresas/page.tsx` | Sin banderas operativas; `GET` devuelve `*` | 3 booleanos + instantánea |
| 14 | Facturación | Estado y número por reserva; marcado desde Libro del Día | `invoice_*` | `daybook.ts`, `DaybookClient.tsx:80,98`, `/api/reservations/[id]/invoice` | Sin agrupación, sin referencias de cliente | Mostrar referencias en la tarjeta del Libro del Día |
| 15 | Alerta de OC pendiente | Dashboard acotado de cotizaciones | `QuotesAttention` | `panel/dashboard` | Sin aviso de OC | Consulta calculada (sin estado almacenado) + bloque de dashboard |
| 16 | Pagos | `hostal_payments(reservation_id, amount, document_type, ...)` | — | `lib/data/payments.ts` | Sin relación neto/bruto documentada | Ninguno; no tocar |
| 17 | Reportes | `stats.ts` (ingresos desde pagos; «top empresas» suma `total_price` de reservas no canceladas, **incluye `pending`**) | — | `lib/data/stats.ts:150-300` | Una retención/hold con `total_price>0` distorsionaría el ranking | Retenciones con `total_price = 0` (igual que web); el monto se fija al convertir |
| 18 | Calendario | Pinta `pending` ámbar y marca holds; «Sin Huésped» como respaldo | — | `lib/data/calendar.ts:146,168`, `ReservationBlock.tsx` | Para retenciones convendría mostrar empresa | Cambio de presentación menor |

---

## 4. Cambios mínimos al modelo de datos

**Principio:** las migraciones **02 y 03 no están aplicadas**. Ajustarlas antes de aplicarlas es más seguro que crear una «04». Eso obliga a **repetir** las 378 comprobaciones SQL y la revisión independiente tras cualquier edición.

| # | Cambio | Tipo | Por qué no sirve lo existente | Fase |
|---|---|---|---|---|
| S1 | `hostal_reservations.contracted_occupancy text null` + `CHECK in ('single','doble','triple','cuadruple')` | Columna + restricción | `adults/children` es ocupación **real**, no la contratada; hoy solo queda en `notes` (300 car.) | COT-02 |
| S2 | `hostal_reservations.price_net numeric null` | Columna | La RPC ya recibe `net` por ítem y lo descarta; derivar `total/1.19` por reserva puede desviar $1 respecto del neto aceptado. *Recomendada, no indispensable* | COT-02 |
| S3 | `hostal_quote_settings.hold_hours integer not null default 24 check (hold_hours between 1 and 168)` | Columna + restricción | Evitar `24` hardcodeado (la web usa 48 como parámetro `p_hold_hours`) | COT-02 |
| S4 | `hostal_quotes.hold_expires_at timestamptz null` | Columna | Listado/dashboard filtran sin unir reservas; la verdad del inventario sigue en las filas de reserva | COT-02 |
| S5 | Ampliar el `CHECK` de `hostal_quote_events.type`: `retencion_creada`, `retencion_liberada` (detalle: `reason ∈ vencida, rechazo, manual, fallo_envio, conversion, vigencia`) | Restricción (editar mig. 02) | El historial es append-only: no se puede reutilizar texto libre | COT-02 |
| S6 | RPC `hostal_quote_hold_create(quote_id, items, actor)` y `hostal_quote_hold_release(quote_id, reason)` | Función RPC (×2) | Nadie crea ni libera retenciones | COT-02 |
| S7 | Modificar `hostal_quote_record_decision` (tomar el candado de inventario antes de la fila **solo si hay retención**, validar vigencia del hold con `now()` de la transacción, promover o liberar) y `hostal_quote_generate_reservations` (adoptar filas existentes por `quote_item_key`) | Función RPC (edición) | Aceptar/rechazar/convertir ignoran retenciones | COT-02 |
| S8 | Índice único `(quote_id, quote_item_key)` hoy sobre `quote_id is not null`: añadir `and status <> 'cancelled'` (o equivalente) | Índice | Una retención liberada (cancelada) bloquearía recrear la misma clave en un reenvío o conversión posterior | COT-02 (verificar `ON CONFLICT` con el nuevo predicado) |
| S9 | Función SQL auxiliar `hostal_inventory_conflicts(room, in, out, exclude_id)` usada por las RPC nuevas | Función | El predicado de solape está hoy copiado **3 veces en SQL** (`free_rooms`, trigger, RPC conversión) + `overlap.ts`; una cuarta copia sería deuda. No se toca `hostal_free_rooms` ni el trigger en esta fase | COT-02 |
| S10 | `hostal_companies`: `allow_pending_roster boolean not null default false`, `requires_ceco boolean not null default false`, `requires_po boolean not null default false` | Columnas | Ninguna bandera operativa existe; no usar `notes`; no comparar por nombre comercial | EMP-01 / EMP-02 |
| S11 | `hostal_quotes.company_terms_snapshot jsonb null` y `hostal_reservations.corp_terms_snapshot jsonb null` (copia de las 3 banderas al enviar / al crear la retención) | Columnas | Una modificación posterior de la empresa no debe alterar acuerdos históricos; precedente: `*_snapshot` existentes. Las cotizaciones no-borrador están congeladas por `hostal_quotes_guard`: la columna debe escribirse en el paso de reserva de versión del envío | EMP-01 |
| S12 | Tabla `hostal_document_refs(id, reservation_id null, quote_id null, kind check in ('ceco','oc','hes','guia_despacho'), value text, guest_id null, received_at date null, created_by, created_at)` + `CHECK (reservation_id is not null or quote_id is not null)` + índices por `(reservation_id)`, `(quote_id)`, `(kind, value)` + RLS activado **sin políticas** y `REVOKE` a `anon/authenticated` (patrón SEG-03B) | Tabla nueva + restricciones + índices + (sin política) | Cualquier columna única (`ceco text`) obligaría a rehacer el modelo si el CECO resulta ser por pasajero/grupo; permite varias referencias, y OC antes de que exista la reserva | EMP-01 (CECO), EMP-02 (OC/HES/guía) |
| S13 | Tabla `hostal_reservation_events(id, reservation_id, type, actor_ref, detail jsonb, created_at)` append-only (mismo trigger que `hostal_quote_events`) | Tabla nueva | No hay historial de reservas; la página «Auditoría» no está desarrollada | EMP-01b |
| S14 | RPC `hostal_reservation_set_roster(...)` y `hostal_reservation_adjust_stay(...)` (bajo el candado, con evento) | Función RPC (×2) | El PUT actual reescribe sin candado de nómina ni motivo | EMP-01b |
| S15 | Política RLS / permisos de clientes | **Ninguna modificación** | SEG-03B queda intacto; todo acceso por `service_role` desde rutas con `requirePermission` | — |
| — | Ocupación **por noche** (`hostal_stay_occupancy`) | **No crear aún** | Depende de la fórmula tarifaria no confirmada | Pendiente |
| — | Banderas `requires_prior_quote`, `requires_hes`, `uses_dispatch_guide`, «modalidad de cobro» | **No crear** | No hay punto de aplicación hoy (toda empresa ya admite reserva directa); HES/guía se registran como `kind` en S12 sin bandera | — |

**Compatibilidad histórica:** todo es nullable/aditivo; ninguna columna existente cambia de significado ni se reescribe ningún importe.

---

## 5. Flujo de cotizaciones con y sin retención

**Modalidad A (sin retención) — sin cambios.** Borrador → reservar versión → enlace → correo → `enviada`. No toca inventario.

**Modalidad B (con retención 24 h).** Parámetro `hold: true` del envío (nuevo botón/segunda opción, solo con `QUOTE_HOLDS_ENABLED` y mig. 03).

1. Reservar versión (ya existe: condicional a `status` y `updated_at`).
2. Plan **sin huéspedes** (nuevo modo de `buildReservationPlan`: ítems con clave y habitación propuesta, sin `falta_huesped` bloqueante). Habitaciones propuestas en TypeScript a partir de `hostal_free_rooms` + equivalencias (menor capacidad primero); **la RPC solo valida** (igual que la conversión: «propone TS, valida SQL»).
3. RPC `hold_create` (una transacción): candado → validar estado de la cotización → conflictos con `hostal_inventory_conflicts` → inserta filas `pending`, `source='cotizacion'`, `quote_id`, `quote_item_key`, `company_id`, `contracted_occupancy`, `total_price = 0`, `hold_expires_at = least(now()+hold_hours, fin del día valid_until)` → evento `retencion_creada`. **Todo o nada**; sin disponibilidad ⇒ no se envía con retención (se ofrece «enviar sin retención» o ajustar), jamás un correo que prometa algo no asegurado.
4. Emitir enlace y enviar correo.
5. Éxito ⇒ estado `enviada` (flujo actual). Fallo del proveedor ⇒ **compensación inmediata** `hold_release(reason='fallo_envio')`.
   - Si el proceso muere entre 3 y 5, la retención queda **acotada a 24 h** y se auto-libera (los holds vencidos no consumen inventario por construcción). Además queda visible en el seguimiento como «retención sin envío confirmado» para liberarla a mano.
   - Se elige **hold de 24 h desde la creación** (no ventana provisional + «armado»): menos pasos y ninguna ventana en que el cliente reciba «retenido» sobre algo no armado. Diferencia respecto del instante de entrega: segundos.
6. Reenvío: **no** extiende la retención (la ampliación es propuesta no aprobada).

**Respuestas del cliente (misma transacción que `record_decision`):**
- **Acepta con retención vigente** → se comprueba `now() < hold_expires_at` **dentro** del candado; las filas se **promueven**: siguen `pending` pero `hold_expires_at = null` (compromiso firme, bloquean sin vencer), `conversion_status = pendiente_asignacion`. No es «confirmed»: la confirmación y el estado inicial los decide recepción en la conversión (parámetro `p_initial_status` ya existente).
- **Acepta con retención vencida** (carrera al vencimiento) → la aceptación comercial se registra (la cotización sigue vigente), las filas ya no bloquean; evento `retencion_liberada(reason=vencida)`; la conversión posterior revalida disponibilidad (comportamiento actual). Mensaje al cliente: «aceptación registrada, no es reserva confirmada» (ya existente). Esto es la **alternativa conservadora** para la decisión pendiente.
- **Rechaza** → `hold_release(reason=rechazo)` en la misma transacción.
- **Cotización pasa a vencida por vigencia** → liberar (la retención nunca supera `valid_until`).
- **Conversión:** si existen filas con la clave, se **actualizan** (titular, acompañantes, estado, montos, `price_net`, se limpia el hold) en lugar de insertarlas; se mantiene la verificación Σ = importe aceptado y la idempotencia por `(quote_id, quote_item_key)`. Si recepción canceló una fila a mano, se recrea con la validación normal de disponibilidad. Cambiar de habitación en la adopción reutiliza la misma validación (excluyendo la propia fila).

**Vigencia comercial vs vigencia de retención:** columnas distintas (`valid_until` / `hold_expires_at`), la segunda acotada por la primera.

**Interacciones verificadas:** `hostal_public_create_request` solo cuenta `source='web'` para su tope de 15 solicitudes pendientes ⇒ las retenciones de cotización no lo consumen; `hostal_free_rooms` y la API pública de disponibilidad las respetan sin cambios (reducen la oferta pública: es lo deseado); el trigger de inventario las trata como cualquier `pending`.

**Alternativas evaluadas:**
| Opción | Veredicto |
|---|---|
| Reservas provisionales existentes (pending+hold) vinculadas a la cotización | **Elegida** (reutiliza candado, disponibilidad, calendario, expiración) |
| Tabla `hostal_quote_holds` separada | **Descartada**: obliga a integrarla en trigger, `hostal_free_rooms`, `overlap.ts` y calendario = duplicar el motor |
| Reserva «confirmed» desde el envío | Descartada: contradice «retención ≠ reserva confirmada» |

**Propuestas no confirmadas (aisladas):** ampliación manual = la misma RPC con `p_extend` (si ya venció, revalida disponibilidad); aviso interno previo = consulta «retenciones que vencen en < N h» en el bloque del dashboard + notificación a lo sumo una vez (destinatario pendiente). **Aceptación tras liberar** = ya cubierta como «aceptada + conversión sujeta a disponibilidad».

**Limpieza:** sin cron (`vercel.json` no existe). La expiración perezosa es suficiente para el inventario; una barrida oportunista (`hold_sweep`) dentro de las RPC y al cargar el seguimiento marca como `cancelled` las retenciones vencidas y emite el evento. Un cron de Vercel es opcional y posterior.

**Efectos laterales a tratar:** `statusChange.planStatusChange` solo limpia el hold si `source=web` (si recepción confirma a mano una fila de cotización, el hold residual es inocuo porque solo el `pending` vence, pero conviene limpiarlo); `stats.ts` cuenta `pending` en ocupación (correcto) y en «top empresas» (con `total_price=0` solo suma conteo); Libro del Día mostrará la retención como llegada «Sin Huésped» → mostrar empresa.

---

## 6. Flujo corporativo Multiexport

**Estado actual (hecho):** el módulo de menús ya usa Multiexport como caso base (tarifas netas por empresa, IVA aparte en reportes). La sincronización de comidas toma reservas `confirmed|checked_in` del día y crea consumos por `guest_id`.

**Diseño:**
1. Empresa con `allow_pending_roster = true` (configuración por **id**, nunca por nombre). Su valor se copia a `company_terms_snapshot` al enviar.
2. Cotización por cantidad de habitaciones y ocupación (ya existe). Retención B opcional.
3. **Conversión relajada** para ítems cuya instantánea lo permite: se aceptan `guest_id null` y acompañantes parciales. **Se conservan** capacidad (`capacity_adults/children`), solape, candado, suma exacta, noches exactas, `adults ≥ 1`, duplicados y nombre obligatorio de cada acompañante *que se informe*. No se inventan huéspedes ni se vincula por nombre.
4. **Alternativas para «sin titular»:**

| Opción | Calendario | Disponibilidad | Reportes | Check-in | Veredicto |
|---|---|---|---|---|---|
| A. Retención vinculada a la empresa (vence a las 24 h) | Visible | Bloquea | Cuenta como pending | — | Insuficiente: la nómina puede llegar días después o el mismo día |
| **B. Reserva corporativa provisional sin huésped (misma fila, `guest_id` nulo, estado `pending`/`confirmed`, vencimiento nulo)** | Visible con empresa | Bloquea sin vencer | Cuenta; no cae en listas de huésped si se filtra | **Bloqueado hasta identificar titular** | **Elegida** |
| C. Huésped «placeholder» por empresa | — | — | Ensucia huéspedes y comidas | Permite check-in con dato falso | **Descartada** (datos ficticios, prohibido) |

5. **Guardas indispensables (código, no esquema):** `consumption/sync` y `guests-log` filtran `guest_id is null`; `/api/reservations/[id]/status` rechaza `checked_in` sin titular; la lista de pasajeros pendientes se muestra en la ficha.
6. **Nómina posterior y redistribución:** RPC `set_roster` (titular + acompañantes) y `adjust_stay` (cambio de habitación/ocupación) bajo el mismo candado, con capacidad y solape, sin duplicar filas, con evento en `hostal_reservation_events` (quién, antes/después, motivo). Una habitación «single» que pasa a doble/triple conserva `contracted_occupancy='single'` (lo acordado) y cambia `adults/children` (lo real).
7. **Importe:** acordado = reparto de la cotización inmutable (reconstruible desde `conversion_completada.detail`); final = `total_price` modificado **solo** mediante `adjust_stay` con motivo y evento. La fórmula (¿persona-noche, categoría, tarifa contractual?) **no se asume**: hasta confirmarla, recepción registra el monto final con motivo (conservador). Guía de despacho: registrar referencia (`kind='guia_despacho'`); no se emite ni se integra tributariamente.

---

## 7. Flujo de reserva directa AquaChile

- No requiere cotización: es una reserva normal (`/api/reservations`, `reservations:write`) con `company_id`, titular identificado (`guest_id` = el pasajero) → **no necesita ninguna relajación** de nómina.
- Se agrega captura de **CECO** en el formulario (campo estructurado que escribe en `hostal_document_refs(kind='ceco')`); si la empresa tiene `requires_ceco`, se avisa (no se bloquea) cuando falta.
- Facturación: la tarjeta del Libro del Día y el detalle de la reserva muestran **nombre del pasajero + CECO + OC/HES** ya estructurados; `invoice_notes` deja de ser el lugar de esos datos.
- **Granularidad** (por reserva, pasajero, grupo o documento) **no se fija**: la tabla admite N referencias por reserva y alcance opcional `guest_id`. Falta responder si un CECO cubre varios pasajeros, si una habitación puede tener CECO distintos y si se factura por pasajero o agrupado. Provisionalmente: **un CECO por reserva**, ingresado como una fila `ceco` sin alcance de pasajero.
- No depende de LB-COT-02 y puede entregarse antes.

---

## 8. Seguimiento administrativo (OC)

- **Eje independiente del estado operativo:** el estado de la reserva no cambia; el seguimiento es una **consulta calculada** sobre `hostal_document_refs` (sin estado almacenado ⇒ nada que desincronizar).
- Aplica solo a `requires_po = true` (instantánea en la reserva/cotización). Se considera una OC registrada a nivel de reserva **o** de la cotización de origen (`quote_id`).
- Reglas propuestas (plazos **no** exigidos por el cliente): salida ≤ 48 h → aviso preventivo; ≤ 24 h → prioritario; `checked_out` sin OC → atrasado; OC recibida → desaparece. **Solo aviso, nunca bloqueo de check-out.**
- **Dónde:** un bloque acotado en el dashboard (mismo patrón que `QuotesAttention`, con `dashboard:read`) y una insignia en la tarjeta del Libro del Día. Registrar la OC usa `reservations:write`; no hay permiso nuevo.
- HES y guía: mismo mecanismo (`kind`), sin alertas hasta que se pidan.
- No es un sistema documental: sin adjuntos, sin flujos de aprobación.

---

## 9. Compatibilidad con reservas históricas

- Ninguna columna existente cambia de semántica; `total_price` conserva su significado (bruto). Cotizaciones aceptadas antes de LB-COT-02 siguen sin generar reservas (`accepted_via is null`).
- Reservas existentes: `contracted_occupancy`, `price_net`, referencias e instantáneas quedan en `NULL`/sin filas; toda lectura trata `NULL` como «no informado» y deriva el neto (`/1.19`) solo para presentación.
- Reservas web (48 h) intactas: `source='web'` conserva su límite, su correo y `planStatusChange`.
- Una empresa existente conserva el comportamiento actual porque las tres banderas nacen en `false`.
- Código desplegado con esquema nuevo: las lecturas nuevas deben seguir el patrón de `trackingEnabled()` (no consultar columnas nuevas con banderas apagadas), añadiendo la fila **F** a la matriz A–E de §14.2.

---

## 10. Dependencias LB-COT-02 / LB-EMP-01 / LB-EMP-02

| Bloque | Contenido | Depende de |
|---|---|---|
| **LB-COT-02** | Aceptación/rechazo, PDF público, seguimiento, modalidades A/B, retención 24 h (S3–S9), equivalencia single (S1, código), conversión supervisada, `price_net` (S2) | Mig. 02 → 03 ajustadas; decisiones sobre `total_price` y estado inicial |
| **LB-EMP-01a** | CECO (S12 parcial), banderas de empresa y instantánea (S10–S11) | Nada de COT-02 (AquaChile no usa cotización) |
| **LB-EMP-01b** | Nómina pendiente en conversión, `set_roster`, `adjust_stay`, eventos de reserva (S13–S14), guardas de check-in/comidas | COT-02 con conversión + S10/S11 |
| **LB-EMP-02** | OC/HES/guía, alertas de salida, vista para facturación | S10, S12 (compartida con EMP-01a) |

**Prerrequisitos reales para activar la conversión:** (i) equivalencia single (COT-02), (ii) confirmar `total_price` = bruto (decisión, sin código), (iii) estado inicial (decisión), (iv) las ya previstas (Firewall, `QUOTE_NOTIFY_INTERNAL_EMAIL`). **Solo** para empresas sin nómina (Multiexport) hace falta además EMP-01b-nómina pendiente. CECO, OC, alertas, ocupación efectiva y ajustes **no** son prerrequisito. La aceptación electrónica **no** depende de nada de EMP.

---

## 11. Orden de implementación recomendado

1. **E1** — publicar el código de LB-COT-02 con banderas apagadas (ya planificado; compatible con esquema A/B).
2. **E2** — mig. 02 (con S5 ampliado) + Firewall + aceptación electrónica en modalidad A. **Valor inmediato al cliente.** Conversión apagada.
3. **E3 (paralelo, independiente)** — EMP-01a: CECO + banderas de empresa (AquaChile).
4. **E4** — mig. 03 ajustada (S1–S4, S6–S9) + retención B (`QUOTE_HOLDS_ENABLED`) + equivalencia single; pruebas en BD aislada incluidas las nuevas concurrencias (envío con retención vs reserva manual/web, aceptar vs vencimiento, fallo de correo, conversión adoptando retención).
5. **E5** — activar conversión supervisada para empresas con nómina (tras decisiones).
6. **E6** — EMP-01b (nómina pendiente, nómina posterior, ajustes) → habilita Multiexport.
7. **E7** — EMP-02 (OC/HES/guía, alertas).

---

## 12. Archivos y módulos previsiblemente afectados

- **SQL:** `docs/lb-cot-02/migraciones/02_…sql` (CHECK de eventos, `record_decision`), `03_…sql` (columnas, índice, RPC `hold_*`, adopción, helper de conflictos), nuevas migraciones EMP (columnas de empresa, `document_refs`, `reservation_events`), `tests/db/*` (nuevos escenarios), `tests/db/42_privileges.sql` (inventario de RPC), `tests/rpc-permissions.test.ts`.
- **Cotizaciones:** `lib/quotes/service.ts` (envío con retención + compensación), `conversion.ts` (plan sin huéspedes), `conversionService.ts` (equivalencias, adopción, nómina pendiente), `acceptanceRuntime.ts`/`publicQuote.ts` (resultado con retención), `deps.ts`, `repository.ts`, `trackingRuntime.ts`, `/api/quotes/[id]/send`, `/convert`, `/tracking`, `QuoteReview.tsx`, `TrackingDetail.tsx`, `SeguimientoCotizaciones.tsx`, `panel/cotizaciones/[id]/asignacion`, `sendQuoteEmail.ts` (texto de retención).
- **Reservas:** `lib/data/reservations.ts`, `validators/reservations.ts`, `/api/reservations` y `[id]/status`, `statusChange.ts`, `ReservationFormModal.tsx` (CECO, OC), `ReservationDetail.tsx`.
- **Presentación:** `lib/data/calendar.ts`, `ReservationBlock.tsx`, `lib/data/daybook.ts`, `DaybookClient.tsx`, `ReservationVoucher.tsx` (neto/IVA para empresas).
- **Comidas/registro:** `/api/meal-services/[id]/consumption/sync`, `/api/guests-log`.
- **Empresas:** `/api/companies`, `/api/companies/[id]`, `panel/empresas/page.tsx`, `types/hostal.ts`.
- **Dashboard:** `panel/dashboard/*` + bloque nuevo análogo a `QuotesAttention`.
- **No se toca:** matriz H-03 (solo se reutilizan permisos), SEG-03B (`docs/seg-03b/*`), `middleware.ts` y rutas públicas (la retención no añade rutas públicas).

---

## 13. Pruebas críticas necesarias

1. **Concurrencia (sesiones PostgreSQL reales):** envío con retención vs reserva manual; vs solicitud web; vs otra cotización con retención; aceptación exactamente al vencimiento (gana el candado, una sola resolución); aceptar vs rechazar simultáneo; cambio de estado de habitación vs retención (reutiliza `hostal_rooms_status_lock`).
2. **Consistencia con el proveedor:** fallo de Resend ⇒ retención liberada y sin evento `enviada`; proceso interrumpido ⇒ retención acotada a 24 h; proveedor acepta y falla el registro ⇒ no se libera (el cliente puede responder).
3. **Adopción:** convertir con retención vigente ⇒ mismas filas, 0 duplicados, Σ = importe aceptado; con una fila cancelada a mano ⇒ recreación validada; repetir la conversión ⇒ idempotente.
4. **Liberación:** rechazo, vencimiento, vigencia de la cotización, manual; la fila liberada no bloquea ni impide recrear la clave (S8).
5. **Equivalencia single:** single en matrimonial/doble/triple/cuádruple con capacidad; el orden de propuesta prefiere menor capacidad; **doble en cuádruple sigue pidiendo confirmación**; habitación fuera de servicio excluida; la página pública no revela el tipo físico.
6. **Instantánea:** cambiar `allow_pending_roster` después de enviar no altera la cotización/reserva ya acordadas; empresa sin bandera no puede convertir sin titular (ni forzando el cuerpo de la petición: la RPC lee la bandera de la cotización, no del cliente).
7. **Sin titular:** reserva sin `guest_id` aparece en calendario/Libro del Día; `checked_in` rechazado; `consumption/sync` no falla ni agrupa bajo `null`; nunca se crea un huésped ni se vincula por nombre.
8. **Finanzas:** Σ reservas = importe aceptado; `price_net + IVA = total`; reportes históricos idénticos antes/después (`total_price` no cambia de significado); ajuste con motivo genera evento.
9. **Referencias:** varias por reserva; OC a nivel de cotización cuenta para su reserva; sin acceso directo desde `anon/authenticated` (ampliar el runner SEG-03B); privilegios de las RPC nuevas (`REVOKE … FROM public, anon, authenticated`).
10. **Alerta de OC:** 48 h / 24 h / retirado / recibida / empresa sin `requires_po`; nunca bloquea el check-out.
11. **Compatibilidad A–F:** código nuevo con esquema sin 02/03 y banderas apagadas; historial de reservas web 48 h intacto.

---

## 14. Decisiones pendientes y bloqueos reales

| # | Decisión | ¿Impide avanzar? | Afecta | Alternativa conservadora provisional |
|---|---|---|---|---|
| 1 | Destinatario interno definitivo de las notificaciones | **No** (ya es variable explícita sin valor por defecto) | Avisos de aceptación/rechazo/retención por vencer | `QUOTE_NOTIFY_INTERNAL_EMAIL` = buzón del hostal (propuesta existente) o solo visibilidad en panel |
| 2 | Granularidad del CECO (AquaChile) | **No** | Estructura de S12, facturación | Una fila `ceco` por reserva, sin alcance; la tabla admite pasajero/grupo después |
| 3 | Facturación agrupada de AquaChile | **No** | Vista de preparación de factura | Mostrar por reserva (pasajero + CECO); sin agrupar |
| 4 | Fórmula tarifaria de la ocupación efectiva (Multiexport) | **Sí, solo** para *calcular* el importe final automáticamente (EMP-01b) | `adjust_stay`, sugerencias de cobro | Registrar la ocupación efectiva y que recepción ingrese el monto final con motivo; sin cálculo automático |
| 5 | Semántica real de `total_price` / `billing_type` | **Sí, para activar la conversión** (no para aceptación) | Importes de reservas generadas, reportes por empresa | `total_price` = final con IVA (coincide con voucher y con la conversión actual); neto derivado o `price_net`; `billing_type` solo etiqueta |
| 6 | Aceptación posterior al vencimiento de la retención | **No** | `record_decision` | Aceptación comercial válida mientras la cotización esté vigente; conversión sujeta a nueva disponibilidad (comportamiento actual) |
| 7 | Ampliación manual de retenciones | **No** (no aprobada) | RPC `hold_*` | No construir; el reenvío no extiende; recepción puede crear una nueva retención si hay disponibilidad |
| 8 | Información autorizada en el PDF público | **No** (hoy sin RUT, contacto ni pasajeros) | Página/PDF públicos | Mantener lo actual; añadir solo «habitaciones reservadas hasta {fecha y hora}» mientras la retención esté activa, **si se aprueba** |

**Bloqueos reales (únicos):** #5 bloquea *activar la conversión*; #4 bloquea *automatizar* el cobro efectivo. Nada impide E1, E2, E3 ni el desarrollo de E4.

*Otras decisiones que quedan en el código y conviene confirmar:* estado inicial de las reservas convertidas (`pending` vs `confirmed`); el estado «firme sin vencimiento» tras aceptar con retención (propuesto: `pending` sin hold) y si la equivalencia de single también admite habitaciones «matrimonial» destinadas a otro uso comercial.

---

## 15. Entregas parciales para dar valor cuanto antes

1. **E1+E2:** cotización enviada con enlace, aceptación/rechazo electrónico, PDF público y seguimiento (modalidad A). Sin tocar inventario.
2. **E3:** CECO estructurado y banderas de empresa — resuelve la facturación de AquaChile sin cotizaciones.
3. **E4:** envío con retención de 24 h (modalidad B) y equivalencia single — responde a «comprometer alojamiento al enviar».
4. **E5:** conversión supervisada para empresas con nómina.
5. **E6:** nómina pendiente y ajustes — Multiexport.
6. **E7:** alerta de OC y seguimiento documental.

## Recomendación preferida (única)

**Retención = filas `pending` de `hostal_reservations` vinculadas a la cotización, creadas y liberadas por RPC bajo el candado existente, adoptadas por la conversión; reserva corporativa sin titular como la misma fila con `guest_id` nulo solo vía RPC y solo con instantánea `allow_pending_roster`; referencias CECO/OC/HES/guía en una única tabla `hostal_document_refs`; `total_price` se mantiene como importe final con IVA (neto exacto en `price_net`).** Entregar primero el flujo comercial (modalidad A) con la conversión apagada, CECO en paralelo, y la retención + conversión después.

Motivos: reutiliza el único motor de disponibilidad que ya está probado (candado, trigger, `hostal_free_rooms`, calendario, expiración perezosa); no reabre permisos ni rutas públicas; todo cambio de esquema es aditivo y nullable; los fallos de correo o de proceso quedan acotados a 24 h sin intervención; y pospone las decisiones que aún no están respondidas (granularidad del CECO, fórmula de cobro) sin obligar a rehacer el modelo.

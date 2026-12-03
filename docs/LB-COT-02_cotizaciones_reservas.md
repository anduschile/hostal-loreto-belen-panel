# LB-COT-02 — Gestión comercial, aceptación y conversión de cotizaciones a reservas

**Estado:** primera intervención (aislada, local, sin publicar). **Rama:** `feature/cotizaciones-aceptacion-reservas` (desde `master` 0ce350d).
**Alcance de esta etapa:** diagnóstico, corrección del ciclo de envío, estados/eventos, tokens, motor puro de conversión, página pública y seguimiento **con datos ficticios**, diseño de migraciones y de la conversión transaccional.
**Fuera de alcance (no hecho):** migraciones aplicadas, escrituras públicas reales en Supabase, envíos reales, reservas reales, cambios de roles/usuarios, commit/push/deploy.

Las referencias `archivo:línea` de §1 son del código en `master` 0ce350d (antes de esta etapa).

---

## 1. Diagnóstico del cotizador actual

### 1.1 Qué existe
| Pieza | Dónde | Comportamiento real |
|---|---|---|
| Estados | `calc.ts:545` `QUOTE_STATUSES`; CHECK en `db/cotizador.sql:54` | `borrador · enviada · aceptada · rechazada · vencida`. No hay estado de conversión ni historial. |
| Creación/edición | `service.ts:262-274` | Siempre `borrador`; editar y eliminar solo en borrador (`service.ts:271`, `:280`). Totales calculados en el servidor. |
| Envío | `service.ts:290-323` | Genera PDF → `sendEmail` → si no es simulado y estaba en borrador pasa a `enviada` y escribe `sent_at`. |
| Correo | `sendQuoteEmail.ts` | Simulado salvo `QUOTES_EMAIL_MODE=live` (`:9-11`, `:52`). Con Resend, ignoraba el `id` devuelto (`:64-66`). |
| Cambio de estado | `api/quotes/[id]/route.ts:38-48` (PATCH) | Aceptaba **cualquier** valor de `QUOTE_STATUSES` desde **cualquier** estado: borrador→aceptada, aceptada→borrador, reabrir rechazadas. Sin evento ni autor. |
| UI de estado | `panel/cotizaciones/page.tsx:65-68`, `:98-100` | `<select>` con los 5 estados en cada fila, sin confirmación. |
| Vigencia | `service.ts:235`, `:255` | `valid_until = hoy(UTC) + validity_days` al **crear el borrador**. Nunca se renueva ni se usa para vencer. |
| Tarifas | `service.ts:205-232` | Se «congelan» en `lines[].rate_override` y/o `rate_with_iva`; el descuento y los totales (`gross/discount/net/iva/total`) se guardan. |
| `mode` de ajustes | `db/cotizador.sql:23-24` | «interruptor para el sitio público; AÚN sin conectar a nada». Su significado (revisar vs enviar solo) **no** es el de conversión a reservas. |

### 1.2 Hallazgos (qué estaba mal o faltaba)
1. **Vigencia corría desde la creación del borrador.** Un borrador enviado 19 días después llegaba ya vencido al cliente. Además usaba el día UTC: entre ~20:00 y 24:00 (Chile) la fecha avanzaba un día.
2. **El PATCH permitía saltarse el envío y la aceptación** y reabrir estados terminales (§5).
3. **Reenviar** una cotización rechazada, vencida o con vigencia pasada era posible (el correo salía con una oferta muerta).
4. **El `id` de Resend se descartaba** (`sendQuoteEmail.ts:64-66`): no había forma de rastrear el correo. «Enviada» significa que **Resend aceptó el mensaje**, no que llegó a la bandeja; la UI decía «Cotización enviada».
5. **Reenvío sobrescribe `sent_at`**: se pierde la fecha del primer envío (necesita `first_sent_at`, ver migraciones).
6. **No existe «vencida» automática**: solo el PATCH manual. Una «enviada» pasada de fecha seguía «enviada».
7. **Sin vínculo cotización↔reservas** y **sin estado de conversión**.
8. **RLS de `hostal_quotes`** (`db/cotizador.sql:91-92`): `quotes_all` = `for all` a todo usuario activo del panel (`hostal_is_panel_user()`, `:69`) — **incluye `housekeeping`**. Con el JWT del navegador + clave anon (PostgREST directo) cualquier usuario del panel puede `UPDATE hostal_quotes SET status = …` o borrar, **saltándose** `requirePermission` y toda la lógica del servidor. *Verificado en el repositorio; el estado real en producción no se consultó (no se tocó producción). Conviene una lectura de solo lectura de `pg_policies` antes de aplicar la migración de endurecimiento.*
9. **Middleware** (`middleware.ts:80-83`): solo `/login`, `/api/public/*` y estáticos son públicos. Una página pública de cotización requiere una excepción nueva y mínima (§4.5).
10. Sin límite de tasa propio en rutas; la API pública se protege con Turnstile, honeypot, CORS y límites en BD (`docs/public-api-turnstile.md`, `hostal_public_create_request`).

### 1.3 Datos necesarios para crear reservas (lo que hay y lo que falta)
- **Hay:** empresa (`company_id`, `company_name`), noches por línea (`lines[].dates[]`), ocupación y nº de habitaciones por línea, pasajeros (texto libre por habitación, `lines[].passengers`), tarifa congelada, descuento y totales.
- **Falta (no inventar):** `guest_id` (la reserva exige `guest_id` entero: `validators/reservations.ts`), `room_id` (INTERNAL exige habitación), adultos/niños exactos, estado inicial deseado. Los pasajeros de la cotización son **texto**, no huéspedes; no se identifican por nombre.
- **Reglas de disponibilidad existentes:** `overlap.ts` (solape `entrada_A < salida_B ∧ entrada_B < salida_A`; ignoran canceladas/rechazadas/salidas y *holds* vencidos; solo `INTERNAL`), `overlapGuard.ts` (consulta y luego inserta, **sin candado**; el superadmin puede autorizar solapes con nota) y `hostal_public_create_request` (con `pg_advisory_xact_lock(hashtext('hostal_public_booking'))`, `…idempotencia_solicitudes_web.sql:73`).

---

## 2. Ciclo de envío — correcciones realizadas

Archivos: `src/lib/quotes/service.ts`, `src/lib/email/sendQuoteEmail.ts`, UI del panel. Sin duplicar la lógica de `sendQuote`: se agregó la máquina de estados (`stateMachine.ts`) y `sendQuote` la consulta.

| Punto pedido | Resultado |
|---|---|
| Actualización inmediata del estado | `sendQuote` devuelve la cotización **ya actualizada**; el detalle recarga tras enviar (`load()`); la lista y el detalle muestran el **estado efectivo** (una «enviada» con vigencia pasada se ve «vencida»). |
| Destinatario y momento | El destino se guarda en `contact_email` (ya existía) y `sent_at`. El resultado incluye `recipient`. Para historial persistente: evento `enviada/reenviada` con `to`, `provider_message_id`, `delivery:"no_confirmada"` (vía `repo.recordEvent?`, **opcional**: solo se activa cuando exista la tabla; hoy el repo real no lo implementa). |
| Reenvío conserva estado | Reenvío de «enviada» vigente: conserva estado **y vigencia**, actualiza `sent_at`. Reenvío de «aceptada»: copia informativa, conserva estado (comportamiento previo y su prueba). |
| Errores del proveedor | Se propagan; **no se escribe nada** (ni estado, ni `sent_at`, ni vigencia, ni evento). |
| Modo simulado | No cambia estado, vigencia ni fecha; no registra eventos. (El `contact_email` sí puede actualizarse si el usuario lo cambió: comportamiento previo, anterior al envío.) |
| Aceptado vs. entregado | `sendQuoteEmail` devuelve `providerMessageId` (id de Resend). Mensajes de la UI: «Correo **aceptado por el proveedor** de envío… no garantiza que haya llegado». La entrega real solo se sabrá con el webhook de Resend (`delivered/bounced`), pendiente (§9). |
| Vigencia | Primer envío: `valid_until = hoy(Chile) + validity_days` (**renovada desde el envío**). `todayInChile` reemplaza al día UTC también al crear. |
| Envíos que ya no se permiten | Cotización **rechazada**, **vencida** o **enviada con vigencia pasada** → error claro («Duplícala como nueva»), sin tocar el correo de contacto. *Cambio de comportamiento a confirmar con recepción.* |
| Botón en el correo | `SendEmailParams.reviewUrl` (opcional): botón «Revisar y responder la cotización», solo `https` (o `http` en localhost; cualquier otro esquema se descarta); el PDF sigue adjunto; el enlace **no se registra en logs**. Hoy nadie lo emite (`QuoteDeps.reviewLink` es opcional y no está conectado). |
| PATCH de estado | Reemplazado por `changeQuoteStatusManually` → máquina de estados (§5). |

Pendiente consciente: la actualización de estado en `sendQuote` no es condicional (dos envíos simultáneos podrían ambos actualizar); el efecto es solo sobrescribir `sent_at`. Con la tabla de eventos y el trigger de §5 queda cubierto.

---

## 3. Experiencia del cliente (propuesta e implementación con datos ficticios)

**Ruta:** `/cotizacion/[token]` — `src/app/cotizacion/[token]/page.tsx` + `src/components/quotes/QuoteReview.tsx`.

- Sin cuenta. Responsive (columna única, botones a ancho completo en móvil, diálogo tipo *bottom sheet*).
- Identidad: franja oscura con logo y «Hostal Loreto Belén · Puerto Natales», verde esmeralda como acción (igual que correo/PDF/panel).
- Contenido: empresa, vigencia (chip), estadía, habitaciones con redacción de fechas ya existente (`describeLine`), descuento, neto/IVA/total, condiciones. **No** muestra correo, RUT, nombres de pasajeros ni identificadores internos (`buildPublicQuoteView`, probado).
- Decisión: «Aceptar cotización» / «Rechazar» → **diálogo de confirmación explícito** (monto y aviso «no es todavía una reserva confirmada»); rechazo con motivo opcional (≤ 500 caracteres, saneado, «no incluya datos personales»); botón deshabilitado durante el envío (anti doble clic).
- Estados de respuesta: `registrada`, `ya_respondida`, `vencida`, `conflicto`, `invalida`, `limitada`. El mensaje de aceptación **nunca** dice «reserva confirmada» (`ACCEPTANCE_NOTE`).
- **Estado actual:** con `QUOTE_PUBLIC_DEMO=1` sirve 5 escenarios ficticios (`demo-vigente`, `demo-aceptada`, `demo-rechazada`, `demo-vencida`, `demo-conflicto`); sin la bandera **responde 404 a todo**. La decisión se **simula en el navegador**: no hay red ni escritura. Banner «DATOS FICTICIOS».
- Para verla localmente: `QUOTE_PUBLIC_DEMO=1 npm run dev` → `http://localhost:3000/cotizacion/demo-vigente`.

### 3.1 Privacidad y caché
- `metadata.robots` noindex/nofollow/nocache/noarchive/nosnippet; `referrer: no-referrer`; `openGraph` propio (pisa el del panel, sin imagen).
- `next.config.ts`: para `/cotizacion/:path*` → `Cache-Control: private, no-store…`, `X-Robots-Tag: noindex…`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `nosniff`.
- `dynamic = "force-dynamic"`. La URL solo lleva el token (nada de correo, nombre, empresa ni número). La página no usa `console`, analítica ni `fetch` (probado estáticamente).
- **Al conectar de verdad:** mover la página a un *route group* con **layout raíz propio**, porque el layout raíz actual monta `AuthProvider` (carga cliente Supabase y consulta `/api/me`; con una sesión de panel obsoleta cerraría esa sesión). No se hizo ahora para no reestructurar `app/`.

### 3.2 Middleware (H-03)
Se añadió **una** excepción: `cotizacion(?:/|$)` en el matcher (`middleware.ts:83`). No abre `/panel/cotizaciones`, `/cotizaciones`, `/cotizacionx/…`, `/api/cotizacion/…` ni `/api/quotes/*` (probado en `tests/quotes-public-page.test.ts`). Las excepciones previas y sus pruebas quedan intactas. Como la página responde 404 salvo con la bandera, desplegar este código **no expone nada** hoy. La POST de decisión, cuando exista, debe vivir bajo `/api/public/…` (ya excluido) o una excepción equivalente con su propia prueba de inventario (`tests/auth-enforcement.test.ts` lista las públicas permitidas: habrá que ampliarla deliberadamente).

---

## 4. Tokens y decisión pública

### 4.1 Token (`src/lib/quotes/publicToken.ts`)
- 32 bytes del CSPRNG (`crypto.randomBytes`) → base64url, 43 caracteres (256 bits).
- En BD solo `token_hash = SHA-256(pepper ‖ token)` (hex). 256 bits de entropía hacen innecesario un hash lento; el `pepper` (secreto de servidor) es opcional.
- Ligado a una **versión**: `quoteVersionHash` = SHA-256 de la serialización canónica del contenido comercial (líneas, fechas, montos, vigencia, condiciones). No incluye estado, contacto ni fechas de envío. Si cambia, el enlace deja de valer (`version_distinta` → «conflicto»).
- Vigencia propia (`tokenExpiry`: fin del día de vigencia de la cotización), revocación (`revoked_at`), uso (`used_at`, se marca al decidir).
- Un token activo por cotización; emitir otro revoca el anterior (índice único parcial en la migración).
- Comparación de hashes en tiempo constante. Nunca se usa el id/número correlativo como acceso.

### 4.2 Decisión (`src/lib/quotes/publicQuote.ts`, `processPublicDecision`)
Solo con `PublicQuoteStore` inyectado (hoy: memoria en pruebas; **sin implementación Supabase**). Orden: limitador → decisión válida → token bien formado → hash → token existe → cotización existe → si ya respondida, informar (idempotente) → versión/expiración/revocación/uso → transición comercial (actor `cliente`) → `recordDecision` **compare-and-set** → resultado. Los fallos de token devuelven una respuesta **genérica** (`invalida`) que no revela si existió.

Propiedades probadas: aceptar una vez y repetir es idempotente (un solo evento); decisión contraria tras responder no cambia nada; 4 peticiones simultáneas → 1 evento; motivo saneado; vencida; versión distinta; token revocado/expirado/mal formado; limitador.

### 4.3 GET vs POST
La página es una lectura pura (`buildPublicQuoteView` no escribe). No hay `route.ts` bajo `/cotizacion` (probado). La decisión será **POST** con el token en el **cuerpo JSON** (no en la URL de la petición), con: Turnstile (ya existe en `lib/public-api/turnstile.ts`), límite por huella de IP anonimizada, CORS cerrado, respuesta mínima y genérica, y la RPC transaccional de §7.

### 4.4 Logs/analítica
No registrar token, URL completa ni cuerpo. El modo simulado de `sendQuoteEmail` ya no necesita el enlace (solo `reviewLink: true/false`). Evitar `Referer` (política `no-referrer`). Si se agrega analítica en el sitio, excluir `/cotizacion/*`.

### 4.5 Middleware
El matcher del middleware es estático; no hay lógica de token en el middleware (la página valida en servidor).

---

## 5. Estados, eventos y transiciones (`src/lib/quotes/stateMachine.ts`)

```
Comercial:   borrador ──enviar──▶ enviada ──aceptar(cliente|recepción)──▶ aceptada   (terminal)
                                     │ ├──rechazar(cliente|recepción)───▶ rechazada  (terminal)
                                     │ └──vencer / vigencia pasada──────▶ vencida    (terminal)
                                     └──reenviar──▶ enviada (conserva estado y vigencia)
Conversión:  sin_reservas ──solicitar──▶ pendiente_asignacion ──completar──▶ reservas_generadas (final)
                                            │  ▲
                                   conflicto▼  │resolver
                                  conflicto_disponibilidad
```
Reglas: solo `enviada` se acepta/rechaza/vence; un borrador no se acepta; terminales no se reabren («Duplicar como nueva»); aceptar/rechazar exige vigencia (la de recepción también: una aceptación tardía se registra duplicando y reenviando, para conservar precios vigentes — **decisión a confirmar**); conversión solo desde `aceptada` **con `accepted_via` ≠ null** (las aceptadas antes de LB-COT-02 **nunca** generan reservas retroactivas).

**Eventos** (historial; tabla futura): `enviada`, `reenviada`, `aceptada_recepcion`, `aceptada_cliente`, `rechazada_recepcion`, `rechazada_cliente`, `vencida`, `conversion_pendiente`, `conversion_conflicto`, `conversion_completada`, `enlace_emitido`, `enlace_revocado`. La aceptación manual por recepción y la electrónica por el cliente son eventos **distintos**.

**Vencimiento perezoso:** `effectiveStatus` trata una «enviada» con vigencia pasada como «vencida» sin tareas programadas; la vigencia incluye todo el día `valid_until` (hora de Chile).

### 5.1 Sustitución del PATCH (implementada)
`PATCH /api/quotes/[id]` ahora llama a `changeQuoteStatusManually` → `validateManualStatusChange`: solo `enviada → aceptada | rechazada | vencida`, con vigencia; el resto se rechaza con motivo. La lista muestra el estado efectivo y ofrece solo transiciones válidas, con confirmación («decisión manual de recepción, no se puede deshacer»). Cambia el comportamiento previo (que permitía todo): **a confirmar con recepción** (p. ej., si aceptan por teléfono antes de enviar, deben enviar primero).

### 5.2 Evitar la elusión por PostgREST (propuesto, **no aplicado**)
Dos capas (ver `docs/LB-COT-02_migraciones_propuestas.sql`): (a) **trigger** `hostal_quotes_guard_status` que fuerza la misma máquina de estados y congela el contenido comercial de lo no-borrador **incluso para `service_role`**; (b) **reemplazar `quotes_all`** (escritura abierta a cualquier usuario del panel) por lectura solo para recepción/superadmin y escrituras solo por el servidor. (b) cambia permisos: va en migración aparte y tras confirmar que el panel no usa PostgREST directo (el código del repositorio no lo usa: todo pasa por `/api` con `service_role`).

---

## 6. Motor de conversión (`src/lib/quotes/conversion.ts`)

Puro: no importa Supabase, correo ni tarifas (probado). Entrada: cotización guardada + `assignments` explícitas. Salida: `ReservationPlan`.

- **Noches:** `effectiveDates` (`dates[]`, o rango para cotizaciones antiguas) → `groupNightsIntoSegments`: consecutivas → tramo; **salida = última noche + 1**; discontinuas separadas; ordena y deduplica.
- **Reservas:** una por *(habitación × tramo)*; `rooms` multiplica. Clave determinística `L{línea}-R{hab}-S{tramo}` (sirve de clave de idempotencia).
- **Ocupación:** `adults` = nº de nombres separados por « / » en esa habitación; sin nombres, la ocupación (single 1 … cuádruple 4) — **supuesto pendiente de decisión**. `passenger_label` conserva el texto cotizado (ayuda a recepción; **no** identifica huéspedes ni crea ninguno).
- **Montos:** se reparten los totales **aceptados** (`net` y `total` de la cotización) en proporción a *(tarifa congelada con IVA × noches)* de cada reserva, con **mayor resto**: Σ reservas = cotización, exacto; el descuento queda repartido proporcionalmente; **no se consulta ninguna tarifa vigente**. Línea sin tarifa congelada (muy antigua) → reparto por noches-habitación con advertencia (`approximate_allocation`).
- **Asignaciones** (`guest_id`, `room_id` enteros positivos, por habitación o por tramo; el tramo pisa campos): sin ellas, la reserva queda con `falta_huesped`/`falta_habitacion` y el plan **no está `ready`**. Misma habitación elegida dos veces con fechas que se cruzan → `solape_en_plan`.
- **Disponibilidad:** `detectPlanConflicts` usa `findOverlaps` de `overlap.ts` (misma regla que el resto del sistema). Es informativa; la garantía real es la transacción (§7).
- `requireAccepted` (por omisión `true`): solo se planifica una cotización `aceptada`.

**Pruebas (`tests/quotes-conversion.test.ts`, 19):** fechas continuas, recurrentes, libres, cruce de mes/año, varias habitaciones×tramos, pasajeros compartiendo habitación, empresa con descuento % y monto fijo, tarifas con IVA, redondeo (7 partes, pesos nulos), cotización antigua sin `dates`, línea sin tarifa congelada, no recalcular con tarifas nuevas, no aceptada, sin noches, conflictos (bordes, canceladas, otra habitación).

---

## 7. Arquitectura futura de conversión real (no implementada)

**Principio:** *todo* ocurre dentro de una función de BD, no en la aplicación, porque la aplicación hoy hace «consultar y luego insertar» sin candado.

1. **Aceptación del cliente** → RPC `hostal_quote_record_decision` (esbozo en el SQL): bloquea la fila del token y de la cotización (`FOR UPDATE`), valida token/versión/vigencia/estado, escribe estado + `accepted_via='cliente'` + evento + `used_at` en **una** transacción. Dos POST simultáneos se serializan; el segundo ve «ya respondida».
2. **Conversión** → RPC `hostal_quote_generate_reservations(quote_id, plan, actor)`, **todo o nada**:
   - toma `pg_advisory_xact_lock(hashtext('hostal_public_booking'))` — **el mismo candado** que `hostal_public_create_request`;
   - `FOR UPDATE` sobre la cotización; exige `aceptada` + `accepted_via` + `conversion_status ∈ {pendiente_asignacion, conflicto_disponibilidad}`;
   - exige Σ montos del plan = `net`/`total` aceptados; que `room_id`/`guest_id` existan y estén activos (nunca crea huéspedes);
   - detecta solapes con la regla de `overlap.ts` y entre los propios ítems;
   - **conflicto:** marca `conflicto_disponibilidad`, registra el evento, devuelve la lista y **no inserta ninguna reserva** (sin conversiones parciales); **sin conflicto:** `INSERT … ON CONFLICT (quote_id, quote_item_key) DO NOTHING`, verifica que existan exactamente *n* filas y marca `reservas_generadas`.
3. **Idempotencia y duplicados:** índice único parcial `(quote_id, quote_item_key)`; repetir la llamada devuelve las reservas ya creadas. **Vínculo permanente:** `hostal_reservations.quote_id` (+ clave) con `ON DELETE RESTRICT`.
4. **Montos:** el plan trae `price_net/iva/total` ya repartidos; la función los verifica contra la cotización. `total_price` de la reserva: ¿neto o con IVA? (§9).
5. **Enlace público:** jamás convierte ni fuerza solapes. Solo registra la decisión comercial. Si no se puede convertir, la cotización queda `aceptada` + `pendiente_asignacion`/`conflicto_disponibilidad` y **al cliente solo se le dice «aceptación registrada, no es reserva confirmada»**.
6. **Coordinación con otras rutas que escriben reservas:** las rutas `POST/PUT /api/reservations` y el cambio de estado usan `guardOverlap` (sin candado) → ventana de carrera preexistente. Opciones: (A) trigger `BEFORE INSERT/UPDATE` en `hostal_reservations` que tome el mismo advisory lock y rechace solapes salvo «solapamiento autorizado»; (B) `EXCLUDE USING gist` (no viable hoy: el superadmin autoriza solapes y hay filas que ya se cruzan). Recomendación: A. **Decisión pendiente.**
7. **Modalidades:**
   - **Supervisada (por omisión):** tras aceptar queda `pendiente_asignacion`; recepción abre «Generar reservas», elige huésped y habitación por ítem (el motor muestra el plan y los bloqueos), confirma → RPC. Requiere permiso nuevo `quotes:convert` (recepción + superadmin).
   - **Automática:** tras la aceptación, el servidor intenta convertir **solo si** el plan está `ready` (huésped y habitación resueltos por regla), sin conflictos, y la empresa/convenio lo permite; si no, cae a supervisada y registra el motivo.
   - **Sobre `quote_settings.mode`:** su comentario lo define como interruptor del **sitio público** («revision»/«automatico») sin conectar. No es compatible tal cual con «conversión»: reutilizarlo mezclaría dos decisiones. **Recomendación:** agregar `conversion_mode` ('supervisada'|'automatica', por omisión supervisada) y dejar `mode` para su uso original.
8. **Matiz de seguridad de la RPC:** `REVOKE EXECUTE … FROM PUBLIC, anon, authenticated` (como H-01) y llamada solo con el cliente de servidor; agregar la prueba de inventario de RPC existente (`tests/rpc-permissions.test.ts`).

El borrador completo de migraciones está en [`LB-COT-02_migraciones_propuestas.sql`](./LB-COT-02_migraciones_propuestas.sql) (**no** está en `supabase/migrations`, para que nadie lo aplique por accidente).

---

## 8. Seguimiento comercial (diseño)

Pantalla con datos ficticios: `/panel/cotizaciones/diseno` (permiso `quotes:read` heredado; registrada en `PAGE_PERMISSIONS`). Propone: columnas *Comercial · Conversión · Enviada · Respuesta (con origen: cliente/recepción) · Reservas vinculadas*; filtros por estado comercial, estado de conversión y empresa; contador «N aceptadas esperan asignación»; detalle con **historial de eventos**, reservas vinculadas, mensaje de conflicto y botón «Generar reservas (supervisado)» (deshabilitado; solo se ofrecería cuando `canGenerateReservations`); las aceptadas antiguas muestran «no genera reservas automáticamente». No es un CRM: solo seguimiento de cotizaciones. Enlace de acceso: **no se agregó al menú** (es una maqueta).

---

## 9. Reglas de asignación pendientes de decisión comercial

1. Equivalencia **ocupación cotizada → tipo de habitación** (hoy cotiza *single/doble/triple/cuádruple*; la API pública usa *matrimonial/doble/triple/cuadruple*). ¿Single = individual o matrimonial para 1 persona?
2. **Adultos/niños** por habitación cuando no hay nombres (hoy se asume la ocupación completa).
3. **`total_price` de la reserva:** ¿neto o con IVA? (el motor entrega ambos; el resto del sistema no lo define).
4. **Estado inicial** de las reservas generadas: `pending` (con o sin *hold*) vs `confirmed`; quién lo confirma.
5. **Asignación automática de habitación** (modo automático): ¿por tipo y capacidad más ajustada como `hostal_free_rooms`, preferir mismo número en todos los tramos de una empresa?
6. **Identificación de huéspedes:** ¿cada pasajero debe existir como huésped (con documento) o basta el contacto de la empresa como titular? Regla de deduplicación **por documento/ID**, nunca por nombre.
7. **Aceptación tardía** por recepción (después de la vigencia): ¿se permite con justificación o se duplica la cotización?
8. **Reenvío de aceptadas** (copia informativa): ¿se mantiene?
9. **Quién recibe el aviso** de una aceptación electrónica (correo, WhatsApp, solo panel) y en cuánto tiempo se espera atenderla.
10. Opción A/B de §7.6 (candado en reservas) y permiso `quotes:convert`.
11. Política de **depósito/pago/cancelación** para reservas generadas desde cotización (fuera de esta etapa).
12. ¿Se agrupan las reservas de una misma cotización con un código de grupo visible en el calendario?
13. **Vigencia** de 7 días sigue marcada «provisional» en ajustes (`validity_provisional`).

---

## 10. Riesgos técnicos y operativos

- **Producción compartida en local:** el `.env` local apunta a Supabase de producción; todo lo nuevo es no-op ahí (sin migraciones, sin envíos: `QUOTES_EMAIL_MODE` ≠ live, sin escrituras públicas). Aun así, `PATCH` y `sendQuote` reales siguen operando contra datos reales si se usan desde un panel local.
- **Cambio de comportamiento en el panel (PATCH/reenvío)** puede sorprender a recepción; documentado en §2 y §5.1.
- **Entrega de correos no confirmada** hasta integrar el webhook de Resend; no prometer «entregada» en la UI.
- **RLS `quotes_all`** (hallazgo 8): vía de elusión real hoy; priorizar la migración §5.2(b).
- **Carrera preexistente** en creación/edición de reservas (§7.6).
- **AuthProvider en la página pública:** resolver con layout raíz propio antes de conectar (§3.1).
- **Abuso del enlace:** token de 256 bits + Turnstile + límite + un solo uso; el reenvío del correo reenvía el enlace (aviso en el correo; revocar/reemitir desde el panel).
- **`next dev` regenera `AGENTS.md`** y avisos de actualización: no autorizan actualizar dependencias.
- **Convención `middleware` obsoleta** en Next (pasa a `proxy`): la excepción nueva deberá migrarse junto con las demás.
- **Cotizaciones antiguas:** sin `accepted_via`; no generan reservas (decisión explícita). Algunas pueden carecer de `dates` o de tarifa congelada (el motor lo advierte).
- **No cubierto aquí:** E2E de interfaz; pruebas contra una base real de pruebas de las RPC (aún no escritas).

---

## 11. Archivos de esta etapa

Nuevos: `src/lib/quotes/{stateMachine,publicToken,publicQuote,conversion,demoFixtures}.ts`, `src/app/cotizacion/[token]/page.tsx`, `src/components/quotes/QuoteReview.tsx`, `src/app/panel/cotizaciones/diseno/page.tsx`, `tests/quotes-{state-machine,public-token,conversion,send-cycle,public-page}.test.ts`, `docs/LB-COT-02_cotizaciones_reservas.md`, `docs/LB-COT-02_migraciones_propuestas.sql`.
Modificados: `src/lib/quotes/service.ts`, `src/lib/email/sendQuoteEmail.ts`, `src/app/api/quotes/[id]/route.ts`, `src/app/panel/cotizaciones/page.tsx`, `src/app/panel/cotizaciones/[id]/page.tsx`, `src/middleware.ts`, `src/lib/auth/permissions.ts`, `next.config.ts`, `package.json` (suite), `MEJORAS_PENDIENTES.md`.


## 12. Segunda intervención (aceptación electrónica y conversión supervisada) — estado final

**Migraciones 02 y 03 preparadas, NO aplicadas en producción** (`docs/lb-cot-02/migraciones/`). **La 01 ya está aplicada en producción** como la intervención independiente SEG-03B (`docs/seg-03b/`, aplicada manualmente el 3-dic-2026, cerrada y validada): **no es una operación pendiente del nuevo cotizador**. Orden obligatorio de las pendientes: 02 → 03. Referencia histórica del contenido de la 01: `01_rls_cotizaciones.sql` (cierra el acceso directo por PostgREST a `hostal_quotes`, `hostal_quote_rates`, `hostal_quote_settings`; el hallazgo se confirmó solo con consultas de lectura), `02_aceptacion_electronica.sql`, `03_conversion_y_concurrencia.sql`. El borrador `LB-COT-02_migraciones_propuestas.sql` quedó reemplazado.

**Pruebas** (BD Postgres local aislada, sin contacto con Supabase): `npm run test:db` → 197 comprobaciones correctas, incluida concurrencia real (sesiones separadas) entre solicitud pública, conversión y reserva manual con el mismo candado. `npm test` → 380/380. `npx tsc --noEmit` → 10 errores previos en archivos ajenos. `npm run build` OK. `git diff --check` sin errores (solo aviso de fin de línea).

**Capturas** (`docs/lb-cot-02/capturas/`, escritorio y móvil, datos ficticios, sin llamadas a `/api/me`, Supabase ni `/api/*`): revisión vigente, confirmación y registro de aceptación, rechazo con motivo, vencida, ya respondida, enlace inválido, conflicto al aceptar, seguimiento (lista y detalle) y asignación inicial. **Limitación:** el recorrido interactivo completo de la pantalla de asignación (conflicto, equivalencia single/matrimonial, confirmación) se verificó con pruebas automatizadas, no con capturas.

**Correcciones halladas al hacer las capturas:** `generateToken` y `hashesEqual` usaban `base64url` y `timingSafeEqual`, que el polyfill de crypto del navegador no trae; se reemplazaron por equivalentes puros (mismo resultado en servidor). La página de demo de seguimiento pasaba una función desde un componente servidor.

**Pendiente:** `overlap_authorized_by` sin conectar en la ruta de reservas; límite de tasa en el firewall; webhook de Resend; decisiones comerciales (equivalencia single/matrimonial, `total_price` neto o bruto —el código lo trata como bruto—, estado inicial de reservas y retención, `billing_type`, identificación de huéspedes, aceptación tardía, quién recibe aviso).

## 13. Tercera intervención (integración funcional y versión candidata) — estado final (3-dic-2026)

**Nada de esto está publicado ni aplicado en producción.** Rama `feature/cotizaciones-aceptacion-reservas`, sin commit. Pruebas solo con datos ficticios, repositorios en memoria y una base PostgreSQL aislada.

### 13.1 Qué funciona con el flujo real (con sus banderas) y qué sigue con datos ficticios
- **Real (requiere migraciones + banderas):** listado integrado `/panel/cotizaciones` (estado comercial/conversión, fecha de envío, respuesta y origen, nº de reservas vinculadas, filtros, acciones por estado); indicadores desde `/api/quotes/summary` (conteos exactos en la base, últimos 90 días, alcance declarado; no se calculan sobre la lista truncada); seguimiento en el detalle (`/api/quotes/[id]/tracking`); página pública `/cotizacion/[token]` (solo lectura), decisión por POST, PDF público por POST; asignación supervisada `/panel/cotizaciones/[id]/asignacion`; conversión `/api/quotes/[id]/convert`; notificaciones (aceptación, rechazo, conversión) con envío simulado salvo `QUOTES_EMAIL_MODE=live`; sección acotada del dashboard.
- **Ficticio (solo fuera de producción, `QUOTE_PUBLIC_DEMO=1`):** `/cotizacion/demo-*`, `/panel/cotizaciones/diseno/*`. En producción el layout de `diseno` responde 404 y la bandera se ignora.

### 13.2 Diferencia de $1 (causa raíz)
Era un defecto de los **datos de prueba** (importes fijados a mano que no cumplían la cadena), no del cálculo real. Se corrigió: los fixtures usan `calculateQuote`; existe **una sola fuente de importes** (`frozenAmounts`, tarifas congeladas por línea; devuelve `null` si la fila histórica no cuadra → no se sirve en página/PDF). Invariantes probados (`tests/quotes-amounts.test.ts`): Σ líneas = subtotal; subtotal − descuento = neto; neto + IVA = total; PDF = página; Σ reservas = importe aceptado (reparto por mayor resto). No se modificó ninguna cotización histórica. `total_price` provisional = importe final con IVA y descuentos (bruto); pendiente de confirmación comercial.

### 13.3 Concurrencia (matriz de operaciones sobre inventario)
| Operación | Participa del candado `hostal_public_booking` |
|---|---|
| Crear / editar / cambiar habitación o fechas / reactivar reserva | Sí (trigger `hostal_reservations_inventory_guard`) |
| Solicitud pública | Sí (RPC + trigger) |
| Conversión de cotización | Sí (RPC + trigger; descarta cualquier autorización de solape) |
| Cancelar / checkout | Liberan inventario; no se validan |
| Cambio de estado de habitación (`hostal_rooms.status` / `is_archived`) | **Sí** (trigger `hostal_rooms_status_lock`, ver §14.1) |

`overlap_authorized_by/_at` los escribe **solo el servidor** tras verificar rol superadmin (`overlapAuth.ts`); el navegador no puede enviarlos; en UPDATE solo vale una autorización **nueva** (no se hereda). Si la migración 03 aún no está, la ruta reintenta sin esas columnas. BD aislada: **219/219** (incl. S1, S1b, S7 edición de fechas vs conversión, S8 reactivación vs conversión, S9 manual autorizada vs conversión simultánea).

### 13.4 Notificaciones
Dependencias inyectadas; reclamo atómico (índice único parcial) antes de enviar → como máximo una vez; un fallo de correo se registra y **nunca** deshace datos confirmados. Aceptación: confirmación al cliente + aviso interno; rechazo: registro + aviso interno; conversión: confirmación con códigos y fechas. Destinatario interno **explícito** (`QUOTE_NOTIFY_INTERNAL_EMAIL`, sin valor por defecto; propuesta: reservas@loretobelen.cl). Webhook de entrega de Resend: pendiente.

### 13.5 Variables de entorno (sin secretos)
`QUOTE_ACCEPTANCE_ENABLED` · `QUOTE_TOKEN_PEPPER` (≥ 16 caracteres, secreto de Vercel; no se genera aquí) · `QUOTE_CONVERSION_ENABLED` (mantener **apagada** hasta decisión comercial) · `QUOTE_PUBLIC_DEMO` (nunca en producción) · `QUOTES_EMAIL_MODE` (`live` para correo real) · `QUOTE_NOTIFY_INTERNAL_EMAIL` · `QUOTE_CONTACT_EMAIL` / `QUOTE_CONTACT_PHONE` (opcionales, visibles al cliente).

### 13.6 Migraciones (revisión)
- **01** independiente (RLS/privilegios de las tablas del cotizador; no cambia ninguna pantalla). **02** no depende de la 01 para funcionar; se recomienda aplicarla antes. **03** requiere la 02. Todas idempotentes (`if not exists`, `drop … if exists`, `create or replace`), con `REVOKE … FROM public, anon, authenticated` y `GRANT EXECUTE … TO service_role` explícitos en cada RPC y función de trigger; sin cambios de privilegios globales; rollback por intervención al final de cada archivo.
- **Compatibilidad con el código desplegado:** con las banderas apagadas y sin las columnas nuevas el código no las consulta ni las escribe (`trackingEnabled()`, reintento sin autorización de solape).
- **Limitación de tasa:** limitador en memoria por instancia en `/api/public/quote-decision` y `/api/public/quote-pdf` (mitiga, no es global en serverless). **Antes de exponer**, crear una regla de Vercel Firewall (rate limit por IP, p. ej. 20 solicitudes/min) sobre ambas rutas y verificarla con ráfagas desde un entorno de Preview.

### 13.7 Decisiones comerciales necesarias antes de activar la conversión
Equivalencia single/matrimonial (hoy requiere confirmación supervisada por línea); `total_price` neto o con IVA; estado inicial y retención de las reservas; `billing_type`; identificación de huéspedes y caso corporativo sin nombres (la app exige huésped; la BD admite `guest_id` nulo); aceptación tardía; destinatario interno; contenido del PDF público (hoy sin RUT, contacto ni pasajeros).

### 13.8 Validación final
`npm test` 408/408 · `npm run test:db` 219/219 · `npm run build` correcto · `npx tsc --noEmit` 10 errores históricos (0 nuevos) · `npm audit` y `--omit=dev` 0 · `git diff --check` sin errores de espacios. Navegador (datos ficticios, escritorio y móvil): aceptar, rechazar, vencida, ya respondida, enlace inválido, conflicto, etapas asignado/confirmado, seguimiento, asignación; sin llamadas a `/api/me` ni Supabase; recarga (GET) sin efectos. Capturas: `docs/lb-cot-02/capturas/`. **Límites reales:** las páginas reales de `/panel` exigen sesión (se revisan mediante las rutas de demostración); el PDF público y las rutas reales requieren banderas y migraciones (en demo el botón de PDF está deshabilitado); la asignación interactiva con huésped nuevo está cubierta por pruebas automatizadas, no por captura.

### 13.9 Orden seguro de publicación, activación y reversión
1. Aplicar **01** en Preview/copia → verificar el panel → producción. 2. Publicar el código con **todas las banderas apagadas** (compatible sin migraciones 02/03). 3. Aplicar **02** → activar `QUOTE_TOKEN_PEPPER` y `QUOTE_ACCEPTANCE_ENABLED` en Preview, probar con cotización ficticia, configurar Firewall, luego producción. 4. Aplicar **03** → probar conversión en Preview con datos ficticios. 5. Activar `QUOTE_CONVERSION_ENABLED` solo tras las decisiones de §13.7. **Reversión:** apagar banderas (efecto inmediato), luego el rollback SQL de la intervención afectada en orden inverso (03 → 02 → 01).

## 14. Preparación de publicación y revisión independiente (3-dic-2026)

Alcance funcional congelado: esta sección solo corrige, verifica y documenta. **Sustituye a §13.3 (limitación de bloqueo de habitaciones), §13.6 (limitación de tasa), §13.8 y §13.9.**

### 14.1 Concurrencia: estado de la habitación (corregida)
- **Hallazgo:** el cambio de estado de una habitación (`UPDATE hostal_rooms`, ruta `/api/rooms/status`) no tomaba el candado de reservas. La solicitud pública y la conversión leen ese estado dentro del candado, pero un bloqueo podía confirmarse justo entre esa lectura y la escritura de la reserva. Las reservas manuales **no consultan** el estado de la habitación (regla actual, no se cambia) y el cambio de estado **no cancela ni mueve** reservas existentes (tampoco se cambia).
- **Corrección (migración 03, apartado 1b):** trigger `hostal_rooms_status_lock` (antes de `UPDATE OF status, is_archived`) que toma el **mismo** candado `hostal_public_booking` solo cuando el estado cambia. Efecto: un bloqueo espera a cualquier reserva en curso (pública, manual con validación, conversión) y, mientras está pendiente, esas reservas esperan y releen el estado ya confirmado. Sin cambios de reglas de negocio: mantenimiento y fuera de servicio siguen excluyendo la habitación de la oferta pública y de la conversión.
- **Pruebas en PostgreSQL aislado, sesiones reales simultáneas:** S10 conversión en curso vs bloqueo (el bloqueo espera ~1,5 s, se aplica después y la reserva generada se conserva) · S11 bloqueo en curso vs conversión (la conversión espera y rechaza con `HABITACION_INVALIDA`; 0 reservas) · S12 bloqueo en curso vs solicitud pública (espera y recibe `NO_DISPONIBLE`; 0 reservas). Riesgo de interbloqueo descartado: las reservas nunca toman bloqueos de fila sobre `hostal_rooms`.
- **Límite que permanece:** una reserva manual no valida el estado de la habitación (comportamiento previo). La conversión sigue deshabilitada por defecto.

### 14.2 Compatibilidad código ↔ esquema (matriz A–E)
«Apagar banderas» **no** bastaba: se encontró y corrigió un caso real.
| | Esquema | Código | Banderas | Resultado |
|---|---|---|---|---|
| A | actual | nuevo | todas apagadas | ✔ lecturas del listado, detalle, indicadores y dashboard no tocan nada nuevo (`tests/quotes-schema-compat.test.ts`); escrituras y consultas contra PostgreSQL real (`tests/db/06_compat_flags_off.sql`, con datos históricos sembrados) |
| B | +01 | publicado (master) / nuevo | apagadas | ✔ mismas 21 comprobaciones; además el runner independiente `run-seg03b.mjs` |
| C | +01+02 | nuevo | aceptación ON, conversión OFF | ✔ **tras corregir:** el listado y el detalle leían `hostal_reservations.quote_id` (columna de la 03) en cuanto la aceptación estaba activa → ahora solo con la conversión activa |
| D | +01+02+03 | nuevo | conversión OFF | ✔ 21 comprobaciones SQL + prueba de lecturas |
| E | completo | nuevo | ambas ON | ✔ solo en base aislada (219 comprobaciones previas + las nuevas) |

Reglas derivadas: **encender la conversión exige la 03 aplicada** (con solo 01+02 la lectura falla de forma visible; hay un test de control); la aceptación exige la 02. **Código antiguo + esquema nuevo** (análisis de los triggers, no ensayado): con la 02 el código antiguo sigue funcionando en los flujos normales pero la base rechaza transiciones de estado ilegales y la edición del contenido de una cotización ya enviada; con la 03 deja de poder usarse la excepción de solape autorizada por superadmin (el código antiguo no envía `overlap_authorized_by`). Por eso **el código nuevo se publica antes que la 02 y la 03** y un retroceso de código no debe hacerse sin revisar esta tabla (ver §14.6). Las migraciones 02 y 03 se ensayaron también **sin** la 01 y reejecutadas dos veces: sin errores.

### 14.3 Seguridad (revisión puntual)
- **Token:** se genera solo en servidor (`crypto.randomBytes(32)`, base64url); en base solo se guarda SHA-256 con pepper, ligado a versión y destinatario. `QUOTE_TOKEN_PEPPER` solo se lee en rutas/páginas de servidor (`acceptanceRuntime`, importado dinámicamente); ningún componente cliente importa esos módulos; el build se inspeccionó buscando el nombre de la variable en los paquetes del navegador (ver §14.9).
- **Registros y analítica:** ninguna ruta de cotizaciones ni públicas escribe tokens en `console.*`; las RPC reciben hashes, no el token; el proyecto no usa analítica web. **Limitación real:** el token viaja en la URL de la página (`/cotizacion/<token>`) y por tanto aparece en los registros de solicitudes de Vercel; por eso el acceso a esos registros debe restringirse, los tokens caducan con la vigencia y pueden revocarse. La decisión y el PDF usan POST con el token en el cuerpo.
- **PDF público:** solo la versión enviada (token válido, no revocado, hash de versión vigente; borrador/otra versión → 404 idéntico), sin RUT, contacto ni pasajeros. **GET sin efectos:** la página no acepta, rechaza ni consume el token.
- **Privilegios:** `tests/db/42_privileges.sql` verifica que las 13 funciones (8 RPC + 5 de trigger) no son ejecutables por PUBLIC, anon ni authenticated; las 8 RPC solo por `service_role`; historial y tokens sin acceso de clientes; los tokens solo se escriben vía RPC; el historial es append-only.
- **Máquina de estados:** el trigger `hostal_quotes_guard` vale incluso para `service_role`. **Conversión:** `POST /api/quotes/[id]/convert` exige `quotes:convert` (recepción y superadmin) y la bandera.
- **Abuso de rutas públicas:** el limitador en memoria (por instancia, se reinicia con cada arranque en frío) cubre ahora **tres** puntos: `quote-decision` (POST), `quote-pdf` (POST) y la **lectura de la página** `/cotizacion/<token>` (30/min por IP; superado el límite responde como enlace inválido). Mitiga ráfagas sobre una instancia, **no** es un límite global.
- **Instrucciones para Vercel Firewall (las ejecuta una persona; no se tocó la configuración):** Project → Firewall → Custom Rules → crear primero en modo *Log* y, tras revisar tráfico legítimo, cambiar a *Rate Limit* (ventana fija 60 s, clave IP, acción 429): (1) ruta empieza con `/cotizacion/`, método GET: 30 solicitudes/60 s; (2) ruta igual a `/api/public/quote-decision`, método POST: 10/60 s; (3) ruta igual a `/api/public/quote-pdf`, método POST: 10/60 s. Verificación en Preview: ráfaga de 40 solicitudes desde una sola IP a cada ruta y comprobar en Firewall → Traffic que las excedentes figuran como mitigadas por la regla; repetir con una cotización ficticia. `/api/public/reservation-requests` ya tiene su propia protección (H-01/Turnstile). Activar la aceptación en producción **solo** con las tres reglas verificadas.

### 14.4 Notificaciones: garantías reales
Modelo **a lo sumo una vez**: reclamar (índice único parcial en `hostal_quote_events`) → enviar → registrar. Probado con correo simulado (`tests/quotes-notifications-guarantees.test.ts`):
| Situación | Resultado | Intervención |
|---|---|---|
| Se repite la aceptación | segundo intento «duplicado», sin correo | ninguna |
| El proveedor falla | «fallido» registrado; **no se reintenta solo** (el reclamo persiste) | **manual**: recepción avisa al cliente / al hostal |
| El proveedor acepta pero falla el registro | resultado «enviado»; sin reenvío; nada lanza | ninguna (el historial puede mostrar el reclamo sin resultado) |
| Falla el reclamo (base caída) antes de enviar | no se envía nada; un reintento posterior sí puede enviar | ninguna |
| Proceso interrumpido entre reclamar y enviar | reclamo sin resultado: **no se sabe** si salió | **manual**: verificar en el proveedor antes de reenviar |
Ningún error de correo reinicia una conversión ni revierte una aceptación: los módulos de avisos no importan ni invocan conversión ni escriben estados, y corren después de responder (`after()`). No se implementó el webhook de entrega de Resend. **Pendiente (sin construir):** un indicador interno de avisos fallidos o sin resultado; hoy se ven en el historial de la cotización.

### 14.5 SEG-03B (migración 01 como intervención independiente)
Ver `docs/seg-03b/SEG-03B_proteccion_acceso_directo_cotizaciones.md`. Rama `fix/seg-03b-rls-cotizaciones` basada en `master`: solo la migración, sus pruebas (`tests/db/run-seg03b.mjs`, 172 comprobaciones) y el documento. No depende de LB-COT-02. Los mismos archivos existen en ambas ramas con contenido idéntico.

### 14.6 Reversión (mecanismo principal: apagar banderas)
Apagar `QUOTE_CONVERSION_ENABLED` y/o `QUOTE_ACCEPTANCE_ENABLED` en Vercel y redesplegar: efecto inmediato, sin tocar la base. Con todo apagado el código es compatible con cualquier esquema A–D (§14.2).
- **Antes de recibir aceptaciones reales:** apagar banderas. Los enlaces ya enviados pasan a responder 404. Las migraciones son aditivas e inertes: **se dejan aplicadas**; solo si no existe ningún evento de respuesta ni reserva vinculada podría plantearse el rollback SQL de la 03 y luego la 02, con aprobación.
- **Después de registrar aceptaciones:** apagar la conversión (conservar la aceptación activa si se quiere seguir recibiendo respuestas) o ambas. **No** borrar tablas, eventos, tokens ni columnas: contienen las respuestas reales de clientes y su historial es append-only. Las cotizaciones aceptadas quedan en estado «aceptada» y se gestionan manualmente.
- **Después de generar reservas vinculadas:** apagar la conversión. Las reservas son reservas normales (con `quote_id`); **no** se eliminan en bloque: cualquier ajuste individual se hace por el flujo normal de reservas. **No** retirar el trigger de inventario ni el de estado de habitación: protegen contra solapes también para las reservas manuales; retirarlos reintroduce la carrera.
- **Protección RLS (SEG-03B):** no se revierte automáticamente ni como parte de ningún otro rollback.
- **Retroceso de código (Vercel):** seguro mientras el esquema sea ≤ 01. Con la 02 o la 03 aplicadas, volver al código anterior tiene los efectos descritos en §14.2 (pérdida de la excepción de solape del superadmin con la 03; la base rechaza transiciones ilegales con la 02). Preferir apagar banderas antes que retroceder el código.

### 14.7 Revisión de archivos
93 archivos de código, pruebas y documentos (sin las 30 capturas). Sin archivos `.env`, credenciales, tokens, pepper, respaldos, registros ni archivos temporales de PostgreSQL (la base aislada vive fuera del repositorio); sin binarios. Los únicos correos que no son `.invalid`/`example.*` son `reservas@loretobelen.cl` (buzón del propio hostal, valor por defecto de contacto) y `a@b.cl` (datos de pruebas preexistentes). Las 30 capturas muestran solo datos ficticios (empresas «… Ficticia», correos `.invalid`, RUT `76.000.000-0`) y **no se versionan** (2,4 MB de binarios innecesarios para producción); permanecen en la copia local. Las migraciones están **fuera de `supabase/migrations`** a propósito (`docs/seg-03b/` y `docs/lb-cot-02/migraciones/`): ninguna herramienta (build de Vercel, `supabase db push`) las ejecuta sola; no hay script de migración en `package.json`. Al aprobarse pueden moverse a `supabase/migrations` siguiendo la convención de H-01 (migración + rollback + validación). Verificar en el panel de Supabase que no haya una integración con GitHub que aplique migraciones automáticamente.

### 14.8 Decisiones comerciales pendientes de confirmación
Equivalencia single/matrimonial · semántica financiera de `total_price` (hoy provisional: importe final con IVA y descuentos) · estado inicial de las reservas · retención de habitaciones · `billing_type` · reservas corporativas sin pasajeros identificados · destinatario interno de notificaciones (propuesta reservas@loretobelen.cl) · información autorizada en el PDF público. **No se activa la conversión real mientras estas decisiones afecten su funcionamiento.** La aceptación fuera de vigencia sigue deshabilitada (la cotización pasa a «vencida» y no admite respuesta) y el listado ofrece «Duplicar como nueva» para rehacer la propuesta.

### 14.9 Pruebas finales
Ver el informe de entrega (resultados de la última ejecución de `npm test`, `npm run test:db`, `npm run build`, `npx tsc --noEmit`, `npm audit`, `npm audit --omit=dev`, `git diff --check`).

### 14.10 Orden de publicación revisado
1. **SEG-03B** (migración 01): **HECHO** — integrada (PR #13, `4911f26`), aplicada manualmente en producción y validada el 3-dic-2026 (documento SEG-03B §7); el paso queda omitido. 2. **Código de LB-COT-02 con todas las banderas apagadas** (compatible con esquema A/B; no requiere 02 ni 03). 3. Migración **02** → Firewall (tres reglas) verificado → `QUOTE_TOKEN_PEPPER` + `QUOTE_ACCEPTANCE_ENABLED` en Preview con cotización ficticia → producción. 4. Migración **03** (incluye el candado de estado de habitación) → probar en Preview con datos ficticios. 5. `QUOTE_CONVERSION_ENABLED` solo tras las decisiones de §14.8. Cada paso es reversible apagando banderas (§14.6).

## 15. Correcciones de la revisión independiente en GitHub (3-dic-2026)

Alcance: solo los hallazgos concretos de la revisión (ChatGPT, PR #13 de SEG-03B). Sin funcionalidad nueva; la conversión sigue desactivada por defecto.

### 15.1 Vigencia del PDF enviado
- **Hallazgo:** `sendQuote` generaba el PDF antes de calcular `validUntilAfter`; el PDF del primer envío imprimía la vigencia heredada del borrador, distinta de la guardada y de la que ve el cliente en la página.
- **Solución:** la vigencia se calcula primero y el PDF se renderiza con esa fecha (`sentView`). PDF adjunto, huella de versión del enlace, cotización guardada, página pública y PDF descargable comparten la misma fecha.
- **Pruebas** (`tests/quotes-send-integrity.test.ts`): borrador creado 19 días antes; primer envío; reenvío (no renueva); simulado; error del proveedor (nada se escribe, enlace revocado); coincidencia adjunto = página = PDF descargable.

### 15.2 Concurrencia entre edición, envíos y respuesta del cliente
- **Hallazgo:** el compare-and-set solo miraba `status`. Una edición simultánea de un borrador conserva «borrador» pero cambia las condiciones: el correo y el enlace podían corresponder a otra versión que la guardada; dos envíos simultáneos duplicaban el correo.
- **Solución (aplicación):** antes de emitir enlace o llamar al proveedor, el envío **reserva la versión**: una escritura condicionada a `status` **y** `updated_at` que además avanza la marca. De dos envíos simultáneos solo uno la obtiene; el otro se detiene **antes** del proveedor (no hay correos duplicados). Una edición que leyó la versión anterior ya no puede escribir (`expectUpdatedAt` en `updateQuote`). La confirmación final exige la misma versión; si cambió (edición o respuesta del cliente) el enlace del correo se **revoca** y se informa. Sin correo real (simulado) no se reserva nada.
- **Solución (base, migración 02):** la base renueva `updated_at` en cada escritura; `hostal_quote_issue_link` recibe `p_expected_updated_at` (`VERSION_CAMBIADA`) y rechaza otro envío mientras hay un enlace sin confirmar de menos de 10 minutos (`ENVIO_EN_CURSO`); mientras tanto un borrador no puede cambiar condiciones, vigencia ni destinatario, ni eliminarse. El enlace conservado se marca confirmado (`confirmed_at`) en `replace_links`. El bloqueo caduca a los 10 minutos (un proceso caído no deja la cotización bloqueada).
- **Sin migración 02** (esquema actual, banderas apagadas): se mantiene la reserva por versión y la confirmación por versión; una edición que lea la versión *después* de la reserva puede escribir (no hay disparador), pero **se detecta**: la confirmación falla y la cotización no queda «enviada» con otro contenido. Es el límite de ese esquema.
- **Proveedor acepta, falla el registro:** error explícito («No lo reenvíes»), **un solo** intento de escritura y de correo (sin reintentos automáticos); el enlace entregado **no** se revoca (si el estado sí se guardó, el cliente debe poder responder); un nuevo clic lo detiene `ENVIO_EN_CURSO` durante 10 minutos. Los pasos de cierre que fallan (revocar enlaces anteriores, historial) se informan como advertencia y no deshacen el envío. **Intervención manual:** verificar el estado en el panel antes de reenviar.
- **Pruebas:** `tests/quotes-send-integrity.test.ts` (edición entre lectura y envío, dos primeros envíos, dos reenvíos con destinatarios distintos, cambio de destinatario, reenvío vs aceptación, edición durante el envío sin migración, fallo del registro) y, con sesiones PostgreSQL reales, `tests/db/run.mjs` S13 (dos envíos), S14 (edición vs envío en curso), S15 (reenvío vs aceptación) más `tests/db/31_acceptance.sql` y `tests/db/07_compat_envio.sql` (válido en las etapas A–D).

### 15.3 Límite efectivo del cuerpo del PDF público
- **Hallazgo:** solo se comprobaba `Content-Length` (lo declara el cliente) antes de `formData()`.
- **Solución:** `src/lib/quotes/limitedBody.ts` lee el cuerpo contando bytes y cancela la lectura al superar 1 KB, con o sin encabezado, correcto o falso. Acepta urlencoded (el formulario actual) y multipart; otro tipo de contenido no aporta token. Se mantienen origen, caché, `no-referrer` y límite de abuso.
- **Pruebas** (`tests/quotes-pdf-body-limit.test.ts`, ruta real): encabezado ausente, incorrecto, cuerpo mayor al límite, token mal formado, descarga válida (urlencoded y multipart), cancelación de la lectura.

### 15.4 Pasajeros y acompañantes
- **Hallazgo:** la conversión registraba `guest_id` (titular), `adults` y `children`, pero **no** `companions_json`: los nombres de los demás pasajeros solo quedaban como texto en `notes` (300 caracteres máx.) y se perdía todo vínculo.
- **Solución:** se usa el modelo existente (`companions_json = [{ name, document, guest_id? }]`). Cada reserva exige titular (`guest_id`) y **exactamente adultos − 1** acompañantes identificados. `name` obligatorio (salvo vínculo explícito a un huésped existente, de cuyo registro se toma nombre y documento), `document` opcional. **No se crean huéspedes y no se vincula por nombre**: `guest_id` solo existe si recepción lo eligió. Si falta algo, la conversión se impide (`falta_acompanante`, `acompanantes_de_mas`, `acompanante_repetido`) y la pantalla de asignación indica cuántos faltan. La base repite las reglas (`ACOMPANANTES_INCOMPLETOS`, `ACOMPANANTE_SIN_NOMBRE`, `ACOMPANANTE_ES_TITULAR`, `ACOMPANANTE_REPETIDO`, `HUESPED_INVALIDO`).
- **Reservas corporativas sin nómina definitiva:** sin nombres no hay titular ni acompañantes, así que la cotización queda aceptada y «pendiente de asignación». **No se añadió ninguna regla nueva**; espera la respuesta comercial de Fernando (§9).
- **Pruebas:** `tests/quotes-companions.test.ts` y `tests/db/41_conversion.sql`: single, doble con dos pasajeros identificados, triple, fechas discontinuas, acompañantes pendientes, vínculo explícito, sin huéspedes creados.

### 15.5 Revisiones complementarias
- **Noches exactas:** la base solo comparaba la suma de noches. Ahora, además, para **cada fecha** las habitaciones-noche cotizadas deben ser exactamente las del plan (`NOCHES_DISTINTAS`): mismas noches, no solo la misma cantidad (probado con un plan desplazado un día y con fechas discontinuas).
- **Capacidad:** la conversión sumaba `capacity_adults + capacity_children`, de modo que una doble (2 adultos + 1 niño) admitía 3 adultos. Ahora se valida con el modelo existente: adultos contra `capacity_adults` y niños contra `capacity_children` (TypeScript y SQL). Efecto práctico: una habitación ya no se ofrece ni se acepta para más adultos que su capacidad de adultos.
- **Alojamiento «confirmado»:** la página mostraba «confirmado» si todas las reservas **que aparecían** estaban confirmadas, de modo que una reserva vinculada **eliminada** pasaba inadvertida. Ahora «confirmado» exige tantas reservas vigentes confirmadas como debió generar la conversión; con una cancelada o eliminada vuelve a «asignado», y sin ninguna vigente a «pendiente de asignación».
- **Conversión desactivada por defecto:** verificado (`conversionEnabled({})` es falso).

### 15.6 Decisiones que dependen de las respuestas comerciales (Fernando, pendientes)
Sin cambios respecto a §14.8: equivalencia single/matrimonial, semántica de `total_price`, estado inicial de las reservas, retención de habitaciones, `billing_type`, reservas corporativas sin nómina definitiva (ver 15.4), destinatario interno de avisos y contenido del PDF público. La exigencia de «adultos − 1 acompañantes identificados» queda a revisar con la respuesta sobre reservas corporativas.

### 15.7 Compatibilidad con la migración 02 ya revisada
La firma de `hostal_quote_issue_link` ganó un parámetro (`p_expected_updated_at`); la migración elimina la anterior (`drop function if exists`) y no deja sobrecargas. Si la 02 anterior se hubiese aplicado en alguna copia, basta volver a aplicar esta versión (es idempotente). El código con la bandera de aceptación apagada no llama a esa función.

## 16. Sincronización con master tras el cierre de SEG-03B (3-dic-2026)
- La rama `feature/cotizaciones-aceptacion-reservas` incorporó `origin/master` (`4911f26`) con un **merge normal** (sin reescribir historial ni force push). Sin conflictos: los archivos compartidos con SEG-03B (`docs/seg-03b/*`, `tests/db/00_base.sql`, `05`, `06`, `10`, `21`, `run-seg03b.mjs`) son idénticos a `master`.
- La migración 01 figura como **ya aplicada en producción** (manualmente; sin fila en `schema_migrations`: conciliación en H-17). Las pendientes de este módulo son solo la 02 y la 03. El código con banderas apagadas no necesita ninguna de las dos.
- Producción tras SEG-03B: las tres tablas del cotizador no son accesibles para `anon`/`authenticated`; el acceso legítimo es solo el servidor con `service_role`, que es lo que usa este módulo. Las tablas nuevas de la 02 nacen sin acceso de clientes.
- Sin cambios de lógica comercial. Aceptación y conversión siguen desactivadas. Se esperan las definiciones comerciales de Fernando (§14.8) antes de volver a modificar el cotizador.

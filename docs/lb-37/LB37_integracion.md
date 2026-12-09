# LB-37 · Integración y validación conjunta de LB-35 (iCal) y LB-36 (calendario interactivo)

Rama `integration/lb37-entrega-diciembre` (worktree `hostal-app-lb37`), partiendo de producción `30f10b4`.
**Nada está aplicado ni desplegado**: sin push, merge remoto, migración remota ni cambios en Supabase o Vercel. Las ramas de origen no se modificaron
(`feature/lb35-ical-sync` 2bc7808 y `feature/lb36-calendario-interactivo` fda28fc siguen igual). `LB_ICAL_SYNC` sigue apagado por omisión
(`icalEnabled` exige `=== "1"`); no se tocó ninguna variable de entorno.

## 1. Qué contiene el candidato
| Origen | Commit | Contenido |
|---|---|---|
| LB-35 | `2bc7808` | Sincronización iCal Booking/Airbnb (desactivada por omisión), guarda de calendario desactualizado, exportación por token. |
| LB-36 | `fda28fc` | Traslado de reservas entre habitaciones (arrastre en escritorio, botón y selector en móvil, confirmación, auditoría en notas). |
| LB-37 | este trabajo | Merge, **traslado atómico en la base**, corrección de habitaciones archivadas, pruebas en PostgreSQL real, procedimiento único. |

**Conflicto real de integración: solo uno** (`package.json`, la lista del script `test`): se conservaron los dos conjuntos de pruebas. El resto
(`tests/auth-enforcement.test.ts`, etc.) se fusionó sin conflicto. No se rediseñó nada aprobado.

## 2. Hallazgos reales y qué se hizo

### H1 · El traslado de LB-36 no era atómico (CORREGIDO)
LB-36 verificaba, escribía de forma condicional y volvía a verificar. Eso **no garantiza** atomicidad frente a una solicitud web o una
importación iCal: dos transacciones pueden pasar la verificación a la vez. Los escritores concurrentes reales son `hostal_public_create_request`
y `hostal_ical_apply_feed`, que ya serializan entre sí con `pg_advisory_xact_lock(hashtext('hostal_public_booking'))`.

**Solución** (compatible con esos escritores, sin restricciones generales): migración `20261208120000_lb36_move_reservation.sql` con **una función**,
`hostal_move_reservation`, que en **una sola transacción**: toma ese mismo candado → bloquea la fila de la reserva (`FOR UPDATE`) → comprueba que
sigue como el usuario la vio (habitación y fechas) → valida reglas y disponibilidad → escribe `room_id`, `notes` y `updated_at`.
`moveService.ts` conserva la validación previa (mensajes claros y selector de habitaciones) pero la **decisión final es de la base**; se eliminó el
verificar-escribir-reverificar-revertir. Si la migración no está aplicada, el traslado **falla cerrado** (503 `traslado_no_disponible`) sin escribir.

### H2 · Habitaciones archivadas (CORREGIDO; LB-36 lo informaba mal)
LB-36 decía que `hostal_rooms` no tenía columna de archivo. **Sí la tiene: `is_archived boolean`** (usada por `hostal_free_rooms` y por LB-35).
Ahora el destino se rechaza si `is_archived = true` **o** su estado es archivada/inactiva; el selector oculta esas habitaciones. Se cuentan
**adultos + niños contra la capacidad total** (ya era así; ahora también lo valida la base).

### H3 · Reservas externas vinculadas a una unidad física (REFORZADO)
No se trasladan: las de `source` que empieza por `ical`/`channel:`, **y además** cualquier reserva vinculada a un evento del libro
`hostal_ical_events` aunque su `source` haya sido editado (comprobación dinámica: se omite si LB-35 no está instalado). También los bloqueos
(`blocked`), derivaciones externas, canceladas, finalizadas y rechazadas.

> **ACTUALIZACIÓN LB-37A (PANEL-48A):** H4 quedó cerrada en la base con la migración incremental `20261209120000_lb37a_manual_reservation_lock.sql` (ver `docs/lb-37a/LB37A_cierre_h4.md`). El texto de abajo describe el estado de LB-37 antes de ese cierre.

### H4 · Carrera residual NO resuelta: altas/ediciones manuales del personal (BLOQUEO CONCRETO, documentado)
`POST/PATCH /api/reservations` escriben directo en la tabla, sin candado, y se protegen solo con la validación de la aplicación (que además
admite una **autorización de solapamiento por superadmin**). La prueba (e) lo demuestra con sesiones reales: un alta manual simultánea **no espera**
al traslado y puede cruzarse con él (ventana de milisegundos y exige acción simultánea del personal sobre la misma habitación y fechas).
- **No se introdujo** una restricción `EXCLUDE` ni un trigger general: romperían la autorización de solapamiento ya aprobada y pueden chocar con solapamientos históricos legítimos. La consulta de solo lectura del final de `80_lb37_move.sql` permite medir los solapamientos históricos en el ensayo antes de decidir.
- **Cierre posible (tarea aparte, no incluida por alcance):** llevar el alta/edición manual a una función SQL que tome el mismo candado, o un trigger que lo tome y respete la autorización de solapamiento.

### H5 · Importación iCal que llega después de un traslado
Un canal externo no se puede «rechazar»: si Booking/Airbnb informa una ocupación sobre una habitación donde acaba de caer un traslado, el bloqueo
entra y el cruce queda **registrado** en `hostal_ical_conflicts` (visible en el panel de calendarios externos, ya existente en LB-35). Probado en (b2):
no hay doble reserva silenciosa. La ventana de horas entre un cambio nuestro y que el canal lo lea del `.ics` es inherente a iCal.

## 3. Resultados

| Verificación | Resultado |
|---|---|
| `npm test` (suite completa, una vez, sobre el candidato integrado) | **487/487** (LB-35 + LB-36 + guardas; +1 de firma/privilegios del RPC nuevo) |
| `npm run test:db-lb37` en **PostgreSQL 19 local real** (descartable, puerto 54337, base `lbtest_lb37_a`) | **94 comprobaciones correctas, 0 fallidas** (log: `docs/lb-37/log_test_db_lb37.txt`) |
| `next build` (con variables ficticias solo en el proceso) | Correcto; rutas `/api/reservations/[id]/move`, `/api/ical/*`, `/panel/calendarios-externos` registradas |
| ESLint en los archivos `src` tocados | Sin errores |

Las pruebas de LB-35 (151 en BD) y LB-36 (e2e de navegador, 31) **no se repitieron** salvo lo afectado: la integración solo cambia el traslado.

### Qué cubre `run-lb37.mjs` (todo contra la base real)
- **Alcance de la migración LB-36:** ningún trigger/función/política/tabla/columna/constraint/índice/privilegio existente cambia; `hostal_free_rooms`, `hostal_public_create_request` y las 5 funciones de LB-35 idénticas; idempotente.
- **47 comprobaciones SQL:** traslado válido (todas las demás columnas intactas por huella md5, nota previa conservada), ida y vuelta, solapamiento, días contiguos, estados que no ocupan, solicitud web con hold vigente/vencido, bloqueo iCal impide asignar, reservas importadas/vinculadas/bloqueos/externas no se trasladan, destinos inválidos (archivada por columna y por estado, mantenimiento, fuera de servicio, capacidad adultos+niños, misma habitación, inexistente), ocupación menor en habitación mayor, estado esperado, notas, **exportación iCal** (la reserva sale del calendario de A y entra al de B, sin datos personales, sin ciclo de canal), privilegios (`anon`/`authenticated` no pueden ejecutarla) y diagnóstico de solapamientos históricos.
- **Concurrencia real con varias sesiones `psql`:** (a1/a2) traslado ↔ solicitud web en ambos órdenes; (b1/b2) traslado ↔ importación iCal en ambos órdenes; (c) dos traslados al mismo destino; (d) la misma reserva a dos habitaciones; (f) **12 operaciones simultáneas** (8 traslados + 4 solicitudes web) sin esperas artificiales: exactamente 1 ocupa, 0 solapamientos; (e) la carrera residual H4, registrada como tal.
- **Código real del servidor** (`moveService` + `sync.ts` + parser + `buildIcs`) con el RPC real: traslado con nota de auditoría (actor, habitaciones, hora de Santiago), importaciones iCal antes/después, conflicto registrado sin pisar la reserva, bloqueo externo no trasladable, liberación por cancelación en el feed, archivada excluida, migración ausente → 503.

### Punto 7 (web pública)
`GET /api/public/availability` → `available:false` + `verify:true` y `POST /api/public/reservation-requests` → 503 `disponibilidad_no_verificable` sin crear
solicitud están cubiertos por `tests/ical-routes.test.ts` (4 pruebas, dentro de los 487) y siguen verdes tras la integración. **No se ejercitaron contra
Supabase/PostgREST real** (solo con el cliente simulado); eso queda para el ensayo (paso 6 del procedimiento).

### Lo que NO se verificó
- **Navegador (UI de LB-36) tras la integración:** el cambio de interfaz es mínimo (ocultar archivadas, un mensaje nuevo); el emulador PostgREST usado en LB-36 no implementa el RPC, por lo que el e2e visual no se repitió. Conviene un recorrido manual en el ensayo.
- **La llamada `supabase-js .rpc("hostal_move_reservation")` contra PostgREST real** (nombres/tipos de parámetros sí están verificados por prueba estática contra la firma SQL y por psql).
- Supabase de producción/testing: no se consultó ni se tocó.

## 4. Procedimiento único de ensayo, despliegue y rollback (LB-35 + LB-36)

**Orden de objetos:** (1) migración LB-35 → (2) migración LB-36 → (3) código → (4) variables → (5) activación. El código desplegado **antes** de las
migraciones es seguro: LB-35 queda apagado y el traslado responde 503 sin escribir.

### A. Ensayo (proyecto Supabase descartable o rama; NO producción)
1. Aplicar `20261207120000_lb35_ical_sync.sql` y luego `20261208120000_lb36_move_reservation.sql`.
2. Solo lectura sobre el proyecto real antes de aplicar: `pg_get_functiondef('hostal_free_rooms')` igual a `tests/db/00_base.sql`; la columna `hostal_rooms.is_archived` existe; sin CHECK/trigger/EXCLUDE sobre `hostal_reservations`; ejecutar la consulta de solapamientos históricos (final de `tests/db/80_lb37_move.sql`).
3. Smoke del RPC con un traslado ficticio (reserva ficticia en un proyecto de ensayo) y revisar la nota de auditoría; probar `GET /api/public/availability` y `POST /api/public/reservation-requests` con datos ficticios.
4. Recorrido manual en el panel: arrastrar, botón/selector móvil, conflicto, cancelar, permisos (housekeeping no debe poder).

### B. Despliegue (requiere autorización explícita; nada de esto se hizo)
1. Respaldo de `hostal_reservations` y `hostal_rooms` antes de migrar.
2. Aplicar las dos migraciones en producción, en ese orden.
3. Merge y despliegue con **`LB_ICAL_SYNC` sin definir** (iCal apagado). Verificar web pública y panel; verificar un traslado real de prueba y volver a dejarlo.
4. Variables y activación de iCal: seguir `docs/lb-35/LB35_activacion_ensayo.md` §7 pasos 5–10 (token del cron, secretos de GitHub, `LB_ICAL_SYNC=1`, una habitación piloto, luego extender). El traslado no necesita variables nuevas.

### C. Rollback (en este orden; cada paso es independiente y no borra datos)
1. **Apagar iCal al instante:** quitar `LB_ICAL_SYNC` en Vercel y redesplegar (los bloqueos importados quedan como reservas `blocked` revisables).
2. **Revertir el código:** promover el despliegue anterior en Vercel (`30f10b4`). Sin código nuevo, el traslado deja de existir; sin el RPC, también.
3. **Traslado:** `supabase/rollback/20261208120000_lb36_rollback.sql` (elimina solo `hostal_move_reservation`; las notas «Traslado de habitación…» ya escritas se conservan como historial; probado: no borra datos y deja el inventario idéntico).
4. **iCal (solo si hace falta):** `supabase/rollback/20261207120000_lb35_rollback.sql` (revisar a mano los bloqueos importados que quedan vigentes).
5. Un traslado ya hecho **no se revierte automáticamente**: la nota de la reserva indica origen y destino para devolverla a mano.

## 5. Pasos imprescindibles para producción (resumen)
1. Autorización para aplicar **dos** migraciones (LB-35 y LB-36) y para push/merge/despliegue.
2. Ensayo A completo, incluido el recorrido manual del panel y la llamada RPC por PostgREST real.
3. Decidir con el hostal los puntos abiertos de LB-35 (anuncio por habitación vs. categoría, enlaces iCal, `loretobelen-web` ante `verify:true`/503) y del criterio de capacidad (adultos + niños vs. capacidad total) con Fernando y Velko.
4. Decidir si se abre la tarea de H4 (altas manuales por RPC con candado) antes o después del 12–13 de diciembre; mientras tanto el riesgo residual es el descrito.

## 6. Archivos modificados en la integración (sobre `2bc7808` + `fda28fc`)
`supabase/migrations/20261208120000_lb36_move_reservation.sql` (nuevo), `supabase/rollback/20261208120000_lb36_rollback.sql` (nuevo),
`src/lib/reservations/moveService.ts` (RPC atómico), `src/lib/reservations/move.ts` (`is_archived`), `src/app/panel/calendario/MoveReservationDialog.tsx`
(oculta archivadas, mensaje 503), `tests/lb36-move.test.ts` (servicio con RPC simulado, +archivada/503), `tests/rpc-permissions.test.ts` (excepción
documentada + prueba de firma y privilegios), `tests/db/80_lb37_move.sql`, `tests/db/run-lb37.mjs`, `tests/db/lb37-integration.ts` (nuevos),
`package.json` (script `test` unificado y `test:db-lb37`), `docs/lb-37/*`, `MEJORAS_PENDIENTES.md`.
Diferencia total contra producción `30f10b4`: 55 archivos.

## 7. Cómo repetir
```
# PostgreSQL local aislado (host local y base lbtest_lb37_<id>; nunca Supabase)
LB_PSQL=<ruta/psql> LB_TEST_DB_URL=postgresql://postgres:<clave>@127.0.0.1:<puerto>/lbtest_lb37_a npm run test:db-lb37
```
Nota de entorno: los PostgreSQL instalados en esta máquina están incompletos (sin `postgres.bki`); se usó el paquete `embedded-postgres` (PG 19) instalado
fuera del proyecto, igual que en LB-35.

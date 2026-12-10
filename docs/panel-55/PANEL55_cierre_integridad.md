# PANEL-55 — Cierre de integridad previo a INT-51

Estado: **código, migraciones y pruebas locales listos. NINGUNA migración aplicada en Supabase** (ni testing ni producción). Se espera la autorización de PANEL-55A.
Rama `integration/lb37-entrega-diciembre`, partiendo de `e4e89b1`. Datos 100 % ficticios.

## 1. Bloque A — traslado atómico con fechas

**Causa.** PANEL-54 cambió habitación + fechas con un UPDATE directo desde la aplicación (solo protegido por el trigger LB-37A/B) y por eso perdió dos garantías de `hostal_move_reservation`: el `FOR SHARE` de la habitación destino y la comprobación protegida de eventos iCal vinculados.

**Solución.** Migración `20261210120000_panel55a_move_with_dates.sql`: se extiende la **misma** función (9 argumentos; los 3 nuevos al final y con valor por defecto: `p_to_in`, `p_to_out`, `p_expected_status`). Una llamada de 6 argumentos sigue funcionando (traslado solo de habitación). Se elimina la firma de 6 para que PostgREST no vea dos candidatas. En una sola transacción, y con el orden de bloqueo de LB-37A/B (**fila de la reserva → candado `hostal_public_booking` → fila de la habitación destino `FOR SHARE`**):

- existe, sin cambios desde lo que vio el operador (habitación, fechas y estado → `reserva_modificada`);
- no importada (`ical:`/`channel:`), sin evento iCal vinculado, `INTERNAL`, estado `pending/confirmed/checked_in`;
- fechas: ambas o ninguna; salida > entrada; **misma duración**; `checked_in` solo cambia de habitación (`checked_in_dates`);
- destino: existe, no archivado, no en mantenimiento/fuera de servicio, capacidad (adultos + niños), misma habitación solo si cambian las fechas;
- disponibilidad en las fechas destino (entrada inclusiva, salida exclusiva, excluye la propia reserva, mismo criterio de holds vencidos);
- **una** escritura: `room_id, check_in, check_out, nights` (solo si cambian fechas), `notes` (se anexa el historial) y `updated_at`. No toca importe, huésped, empresa, estado, pagos ni documentos.
- Permisos: solo `service_role`.

**Aplicación.** `moveService.ts` ya no tiene `atomicReschedule` ni ningún `UPDATE`: traslado con o sin fechas = `rpc("hostal_move_reservation", …)`. Una prueba estática impide reintroducir una ruta alternativa. Si la migración no está aplicada el traslado **falla cerrado** (503 `traslado_no_disponible`). La interfaz aprobada por José no cambia (salvo el complemento de capacidades, §4).

## 2. Bloque B — LB-37C: integridad de holds

**Causa (PANEL-49).** El trigger solo se dispara con `UPDATE OF room_id, check_in, check_out, status, fulfillment_type, source`; un UPDATE solo de `hold_expires_at` convertía un hold vencido en vigente sin revalidar → dos reservas activas solapadas. **Reproducido** en la prueba (caso 0a) antes de aplicar la migración.

**Solución.** `20261210130000_lb37c_hold_integrity.sql`: `hold_expires_at` se agrega a la lista de columnas del trigger. **La función no cambia** (ya trataba un hold vencido como "no ocupa" y revalidaba al pasar a ocupar). Además se retira `EXECUTE` de la función trigger a `public, anon, authenticated, service_role` (tenía todos por los privilegios por defecto de Supabase). Un trigger no exige `EXECUTE` al disparar: probado como `service_role` (el trigger sigue protegiendo). Sin funciones de extensión de holds; las 48 h no se tocan.

## 3. Bloque C — edición concurrente

**Decisión.** No existía un mecanismo reutilizable: `hostal_reservations.updated_at` existe (NOT NULL) pero **nadie lo mantiene en las ediciones** (sin trigger, y el PUT no lo escribe; verificado en testing y reproducido en la prueba, caso 0c). Se reutiliza esa columna (no se agrega ninguna) y se hace que la base la mantenga: migración **adicional y separada** `20261210140000_panel55c_reservation_version.sql`.

- Trigger `hostal_touch_reservation_version` (BEFORE UPDATE): si la fila cambió, `updated_at := clock_timestamp()` (distinto aun dentro de una transacción larga; un UPDATE sin cambios no cambia la versión). Cubre todas las rutas sin tocarlas.
- `hostal_reservation_write_overlap_authorized` recibe `p_expected_updated_at` (opcional, al final): la edición de superadmin con solapamiento autorizado también comprueba la versión dentro de la misma sentencia (`reserva_modificada` / `reserva_inexistente`). Se reemplaza la firma de 3 por la de 4 argumentos.
- Edición normal: `UPDATE … WHERE id = $1 AND updated_at = $2` (atómica; en READ COMMITTED, si otra transacción la cambió, PostgreSQL reevalúa y no coincide ⇒ 0 filas). No hay consulta previa desprotegida; la comprobación temprana de la ruta solo evita efectos laterales.

**Aplicación.** `PUT /api/reservations` exige `expected_updated_at`: sin ella **428** `reservation_version_required` (falla cerrado); desactualizada **409** `reserva_modificada` con `code: "reservation_version_conflict"` y mensaje "…modificada por otra persona… Sus cambios NO se guardaron. Actualice los datos…". El formulario (único consumidor del PUT, verificado) guarda la versión al abrirse, la envía y la renueva con la respuesta. Ante el 409 **no cierra ni limpia nada**: muestra un aviso persistente con "Seguir viendo mis datos" y "Descartar mis cambios y actualizar" (con confirmación). Las tres fuentes del formulario (lista de reservas, calendario, reserva por id) y `fetchStoredReservation` ahora traen `updated_at`.

## 4. Complemento — capacidades

- **Origen.** Cada habitación guarda **dos** datos: `capacity_adults` (capacidad nominal: «doble» = 2) y `capacity_children` (plaza adicional para niños; hoy 1 en las 10 habitaciones). La capacidad **total** (máximo de personas) = adultos + niños. Esa es la regla del traslado (servidor y SQL) **y** de la disponibilidad pública (`hostal_public_create_request`: `capacity_adults + capacity_children >= p_adults + p_children`).
- **Inconsistencia (solo de presentación).** El calendario (barra lateral y línea de tiempo) mostraba solo `capacity_adults` rotulado «Capacidad» (Hab 102 → 2; Hab 202 → 3) y el diálogo mostraba el total (3 y 4). **No hay inconsistencia en las reglas ni en los datos**; no se modificó inventario ni capacidades.
- **Corrección.** `capacityShort` (`2+1`), `capacityTitle` (tooltip «2 adultos + 1 niño (máx. 3 personas)») y `capacityBreakdown` se usan en calendario, diálogo y selector del formulario; el calendario ahora trae `capacity_children`.
- **Avisos del diálogo** (`capacityNotice`, solo presentación; el servidor no se debilitó): misma capacidad / mayor / solo fechas → sin aviso; menor capacidad con ocupación compatible → advertencia de reducción; ocupación mayor que la capacidad → error que bloquea la confirmación. Se retiró la alerta azul "ocupación menor que la capacidad". El importe conservado sigue en el resumen.

## 5. Archivos

Nuevos: `supabase/migrations/20261210120000_panel55a_move_with_dates.sql`, `…20261210130000_lb37c_hold_integrity.sql`, `…20261210140000_panel55c_reservation_version.sql`; `supabase/rollback/20261210120000_panel55a_rollback.sql`, `…20261210130000_lb37c_rollback.sql`, `…20261210140000_panel55c_rollback.sql`; `src/lib/reservations/version.ts`; `tests/panel55.test.ts`; `tests/db/run-panel55.mjs`; este documento.
Modificados: `src/lib/reservations/moveService.ts`, `move.ts`; `src/lib/data/reservations.ts`, `calendar.ts`; `src/lib/reservations/overlapGuard.ts`; `src/app/api/reservations/route.ts`; `src/components/reservations/ReservationFormModal.tsx`; `src/app/panel/calendario/{MoveReservationDialog,CalendarSidebar,CalendarTimelineView}.tsx`; `package.json` (script y suite); pruebas ajustadas por el nuevo contrato: `tests/{panel54-reschedule,lb36-move,lb37a-manual-lock,lb37b-integrity,docs-routes,rpc-permissions}.test.ts`, `tests/db/lb37-integration.ts`. Migraciones históricas: sin modificar.

## 6. Migraciones — ficha de aplicación (PANEL-55A, NO ejecutar sin autorización)

Orden: **A → B → C**, cada una en su propia transacción (ya traen `begin/commit` y `lock_timeout 5s`). Rollback en orden inverso **C → B → A**. Ninguna altera tablas, columnas ni datos (solo funciones, triggers y permisos).

| # | Archivo | SHA256 | Objetos | Permisos |
|---|---|---|---|---|
| A | `20261210120000_panel55a_move_with_dates.sql` | `cc9179e3187b912dac6bf0a40dc758a938df4ba9c8208bd00ac4836f3e6bae8d` | DROP + CREATE `hostal_move_reservation(9 args)` | solo `service_role` |
| B | `20261210130000_lb37c_hold_integrity.sql` | `2d9b0324c000acdc75e45f24e048acd2d46e26ea024652cfcb7c5066f1b6c205` | trigger `hostal_guard_reservation_overlap` (recreado) | `REVOKE EXECUTE` de la función trigger a todos |
| C | `20261210140000_panel55c_reservation_version.sql` | `1227b7e5f1a93ccfaf5c1db180679d65514a6e9bfd6736ed5cc10a555dc23e6d` | función + trigger `hostal_touch_reservation_version`; `hostal_reservation_write_overlap_authorized(4 args)` | solo `service_role`; función trigger sin EXECUTE |
| rb-A | `rollback/20261210120000_panel55a_rollback.sql` | `db1117afd031010d20a1beebd269406da1febed4eac6a979b6ff2f2f3c498c8f` (blob del commit `cc96825`) | restaura la función de 6 argumentos (LB-37A) | |
| rb-B | `rollback/20261210130000_lb37c_rollback.sql` | `e4341510345547bebdd9f1736668aae1480cb15f0d5dae7301541b8104e0c909` | trigger de LB-37B; EXECUTE por defecto | |
| rb-C | `rollback/20261210140000_panel55c_rollback.sql` | `e023ab9d5a96c3834ac04dbb17b029ad584943dd70c3f950101af346d185b16a` | quita trigger/función de versión; RPC de 3 argumentos | |

> **Nota sobre el hash de rb-A (corregido en PANEL-57).** El SHA256 del artefacto versionado es el del *blob* del commit: `git show cc96825:supabase/rollback/20261210120000_panel55a_rollback.sql | sha256sum` → `db1117af…8c8f`. El archivo del árbol de trabajo en Windows tiene finales de línea mixtos (CRLF parcial) y su hash de trabajo es otro (`e35bcea4…7db7`); el contenido SQL es el mismo. Para verificar un rollback se debe usar el blob, no el archivo de trabajo. Las migraciones aplicadas no se modificaron.

**Precondiciones** (verificar antes; todas por lectura): proyecto `fswcpfscdanufxqlubut`; historial = `…seg05_h06`, `lb35_ical_sync`, `lb36_move_reservation`, `lb37a_…`, `lb37b_…` (5 filas); `hostal_move_reservation` con 6 argumentos; trigger `hostal_guard_reservation_overlap` sin `hold_expires_at`; ningún trigger de versión; `hostal_reservation_write_overlap_authorized` de 3 argumentos; 0 solapamientos activos; 29 reservas / 10 habitaciones con la línea base §8; no hay escrituras en curso (`pg_stat_activity`).
**Respaldo necesario.** Las migraciones no tocan filas: basta (1) la definición actual de las 3 funciones y del trigger (`pg_get_functiondef` / `pg_get_triggerdef`) y los ACL guardados en un archivo, (2) la línea base de §8, (3) los rollbacks versionados. Un respaldo de datos adicional es opcional.
**Poscondiciones.** `hostal_move_reservation`: una sola, 9 argumentos, ACL `{postgres=X, service_role=X}`; el trigger de integridad lista `hold_expires_at`; `hostal_guard_reservation_overlap()` sin EXECUTE para anon/authenticated/service_role/public; existe `hostal_touch_reservation_version`; `hostal_reservation_write_overlap_authorized` de 4 argumentos solo `service_role`; reservas = 29 y habitaciones = 10 con los mismos md5 de §8; 0 solapamientos; `get_advisors` sin hallazgos nuevos de seguridad.
**Orden de despliegue.** Primero las migraciones, después el código (la base nueva es compatible con el código anterior: la llamada de 6 argumentos y la de 3 siguen resolviendo con los valores por defecto). Con el código nuevo y la base antigua: el traslado devuelve 503 y la edición de superadmin con solapamiento autorizado falla; no se pierde ni se pisa nada.
**Registro de versiones** (después de aplicar y verificar; una fila por migración, solo documenta lo ejecutado; antes: `select version from supabase_migrations.schema_migrations order by version desc limit 3;`):
```sql
insert into supabase_migrations.schema_migrations (version, name, statements) values
 ('20261210120000','panel55a_move_with_dates', array['<contenido exacto del archivo A>']),
 ('20261210130000','lb37c_hold_integrity',     array['<contenido exacto del archivo B>']),
 ('20261210140000','panel55c_reservation_version', array['<contenido exacto del archivo C>']);
```
**Nota de ejecución.** En PANEL-49 el conector rechazó dos migraciones y se usó el SQL Editor con autorización expresa de José; no se intenta eludirlo. La autorización de PANEL-55A debe indicar el canal.

## 7. Pruebas locales

- **Suite unitaria del panel: 548/548** (antes 528; +19 nuevas en `panel55.test.ts`, +1 en `panel54`; sin regresiones).
- **Base descartable (PostgreSQL embebido 19.0, base `lbtest_lb37_p55`): `tests/db/run-panel55.mjs` → 91 comprobaciones, 0 fallidas**, con sesiones psql reales: reproducción de los 3 problemas **antes** de A/B/C (0a–0d); A, B y C aplicados + idempotencia (2.ª ejecución); traslado horizontal/vertical/diagonal, misma habitación libre/ocupada, solapamiento parcial con la propia reserva, entrada=salida y salida=entrada, mantenimiento/archivado/fuera de servicio/inexistente, capacidad, importada, iCal vinculado, `checked_in` (habitación sí, fechas no), estados no trasladables, duración distinta, fechas inválidas, valores esperados, permisos (anon/authenticated/service_role); concurrencia: archivo concurrente de la habitación destino (en ambos órdenes, con espera medida), dos operadores al mismo destino (12 rondas, 0 interbloqueos, 0 solapamientos), traslado vs edición (12 rondas); holds: reactivación rechazada con conflicto (también con `NULL`), permitida sin conflicto, expiración legítima, confirmación con/sin disponibilidad, concurrencia hold vs alta (12 rondas), excepción autorizada auditada, permisos del trigger; versión: bump en edición/estado/traslado, sin bump si no cambia nada, CAS atómico, dos operadores simultáneos (15 rondas: exactamente uno escribe), traslado posterior a la apertura, RPC autorizada con/sin versión; **rollbacks C→B→A, conservación de datos y auditoría, idempotencia y reinstalación**.
- Regresión: la suite previa `tests/db/run-lb37.mjs` (traslado LB-36/37 con `moveService` real sobre psql, con la prueba de integración adaptada al contrato nuevo) sigue en **94/94**.
- **Tipos:** `tsc --noEmit` sin errores nuevos (los restantes son preexistentes: `scripts/execute-corrections.ts`, `reports/meal-services/export`, `MenuPriceManager`, `WhatsappPreviewModal`, `payments.ts` y 3 claves duplicadas ya existentes en `ReservationFormModal.tsx`). **Compilación:** las rutas modificadas compilan en el servidor de desarrollo (401 sin sesión); no se ejecutó `next build` para no pisar el `.next` del servidor que usa José. Lint: los errores `no-explicit-any` son preexistentes en el patrón del repositorio.
- **No repetido:** la revisión visual aprobada ni los 14 ensayos de navegador de PANEL-54; los cambios de interfaz (avisos de capacidad, aviso de reserva modificada) están probados por contrato (pruebas estáticas y de ruta), **no con navegador**.

## 8. Limpieza P54-V y línea base

Eliminadas **exclusivamente** las 5 reservas (id+código verificados antes: 113 `P54-V-HORIZONTAL`, 114 `-VERTICAL`, 115 `-DIAGONAL`, 116 `-OCUPADA`, 117 `-3NOCHES`), con `DELETE … WHERE (id, code) IN (…)` → 5 filas. Sin dependencias (pagos, huéspedes, notas, comidas, documentos, eventos iCal, términos: 0 en las cinco). Nada más creado para esas pruebas; no se tocó la auditoría histórica (`hostal_reservation_overlap_audit` conserva su registro) ni se reinició la secuencia (`last_value` 117; la siguiente reserva será 118). PRB-007 conservada tal cual (hab 1, 05→09 dic, confirmed). El trigger `hostal_emp_archive_del` solo deja un evento en `hostal_emp_events` si la reserva tenía términos o documentos: las cinco no tenían, así que no se generaron eventos ni se purgó ninguno.
Línea base posterior (29 reservas ids 1–29, 10 habitaciones): md5 filas-texto `d44bd1a97ee23aa936d319c5b91c03dc` (reservas) y `e29b2fb521ecd1acdf4cfa0860abf36a` (habitaciones; coincide con PANEL-49 en la fórmula `3d6d9a52…`); md5 por reserva, estados y 0 solapamientos en `C:\Users\joseu\Respaldos\panel49-testing-fswcpfscdanufxqlubut\p55_linea_base_post_limpieza.json` (SHA256 `558581a251dc3c6b959c0535cd3680def0ab5342d19a8a91dbf4735093a8d740`). La fórmula de reservas de PANEL-49 difiere (`690c6281…` frente a `581dd068…`) únicamente por el traslado manual de PRB-007 que se conserva a propósito.

## 9. Riesgos residuales

1. **Otras escrituras sobre la reserva** (cambio de estado, factura, check-in desde el libro del día) no comprueban versión —son escrituras de campos concretos— pero **sí la incrementan**: un formulario abierto durante ellas recibirá 409 al guardar (comportamiento deseado; la causa puede ser el propio operador en otra pestaña).
2. **El alta manual (`POST`) no tiene versión** (no hay fila previa). Su protección sigue siendo el trigger LB-37A/B.
3. **Estado intermedio de despliegue:** código nuevo con base antigua → traslado 503 y edición de superadmin con solapamiento fallida; por eso migraciones primero. El rollback de A o C con el código nuevo desplegado produce el mismo estado: revertir también el código.
4. **Motor de pruebas:** PostgreSQL 19.0 embebido; Supabase usa otra versión mayor. Las pruebas gestionadas de PANEL-55A deben repetir al menos permisos, concurrencia básica y rollback allí.
5. `hostal_public_booking` sigue siendo un candado global (decisión de LB-37A; sin cambio).
6. Una reserva **pending con hold vigente** puede ampliarse sin revalidar (ya ocupaba); es el comportamiento correcto. No hay extensión de holds.
7. **Capacidades:** si el negocio quiere que «doble» sea estrictamente 2 personas, es una decisión comercial (hoy cada habitación admite 1 niño adicional y así lo aplican el traslado y la disponibilidad pública). No se modificó nada; se pide decisión solo si se desea cambiar esa regla.
8. **Credenciales de testing:** durante INICIO-10-PANEL se imprimieron las contraseñas ficticias en la sesión. **Tarea registrada: rotarlas después de INT-51** (no regeneradas ahora para no interferir con las pruebas).
9. La interfaz del aviso de "reserva modificada" no se ha visto en navegador.

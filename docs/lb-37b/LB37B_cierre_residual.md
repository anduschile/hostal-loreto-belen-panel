# LB-37B (PANEL-48B) — cierre residual de integridad sobre LB-37A

Rama `integration/lb37-entrega-diciembre`, base `3e1880e`. Migración nueva e incremental: `supabase/migrations/20261209130000_lb37b_integrity_residual.sql` (rollback: `supabase/rollback/20261209130000_lb37b_rollback.sql`). **No aplicada a ningún proyecto de Supabase.** Datos 100 % ficticios.

## A. Campo `source`
- **Causa:** LB-37A omitía la revalidación para toda fila con `source` `ical%`/`channel:%`, y `source` es texto libre en POST/PUT `/api/reservations`. Un POST manual con `source='ical:x'` eludía el control de solapamiento (reproducido: 7 escenarios, `log_pre_sin_37B.txt`), quedaba fuera de la exportación iCal y entraba a `hostal_ical_conflicts`. Además un PUT podía convertir un bloqueo importado en reserva manual.
- **Corrección:** el origen de canal solo lo establece la importación: `hostal_ical_apply_feed` marca su transacción (`hostal.ical_import`). El trigger rechaza sin esa marca (42501 `origen_reservado`, HTTP 403) las altas con origen de canal y cualquier cambio de `source` desde/hacia un canal; la omisión de validación depende de la marca y ya no del texto. La aplicación rechaza el origen de canal en POST/PUT y conserva el origen de una reserva importada si el cliente lo omite (`resolveManualSource`).
- **Verificado (BD real y navegador):** variantes `ICAL:`, ` ical:`, `channel:`, `icalfoo` rechazadas; import/reimport/cancelación/reaparición de iCal intactos; el cruce de un canal con una reserva propia no se rechaza y queda en `hostal_ical_conflicts`; reserva importada no pasa a manual/null/web y sigue sin ser trasladable (BD, API y calendario); reservas manuales/web/consecutivas siguen funcionando. Una fila de canal editada a mano ahora SÍ se valida.

## B. Confirmación con hold vencido
- Un `pending` con hold vencido no ocupa (política existente, sin cambios). Al confirmarlo pasa a ocupar: el trigger lo trata como «antes no ocupaba» y revalida bajo el mismo candado (23P01 → 409). La validación previa de la aplicación también lo ve (`hold_expires_at` en la fila guardada).
- Probado con sesiones reales: hold vigente OK; vencido con habitación libre OK; vencido con habitación ocupada después → rechazado y sigue `pending`; contra alta manual y contra traslado (ambos órdenes, espera ≥ 800 ms); 3 solicitudes incompatibles a la vez → gana 1; hold vencido ajeno no bloquea. Sin esa migración la confirmación prosperó con cruce (reproducido, 6 escenarios).

## C. Autorización de excepciones
- La excepción solo se activa por `hostal_reservation_write_overlap_authorized` (solo `service_role`), que ahora exige el actor (de la sesión, nunca del cliente) y deja registro en `hostal_reservation_overlap_audit` (reserva, operación, actor, cruces aceptados; RLS, sin acceso para `anon`/`authenticated`). Solo se registra cuando de verdad se aceptó un cruce.
- Sin bypass reproducible: texto de autorización en notas, `allow_overlap` de recepción o con origen cambiado, claves extra (`allow_overlap`, `hostal.allow_overlap`, `id`) en el payload, roles `anon`/`authenticated`, marca filtrada a otra escritura de la misma transacción: todos rechazados (pruebas 3a–3o y de aplicación). Superadmin sin `allow_overlap` tampoco puede cruzar.
- Límite honesto: quien tenga SQL directo con rol privilegiado (`postgres`/`service_role`) puede fijar la marca; la API de PostgREST no puede.

## D. Interbloqueos
- **Reproducido (LB-37A):** edición manual (fila→candado) vs importación (candado→fila) de la misma reserva ligada a un evento: `deadlock detected` (4a, `log_pre_sin_37B.txt`).
- **Corregido:** la importación toma primero las filas de reserva de su calendario y luego el candado (mismo orden que edición/traslado). 4a–4c y la tormenta (13 operaciones × 3 rondas) sin interbloqueos; en la habitación disputada 0 cruces entre reservas propias.
- **Residual documentado (4e, `tests/db/probe-lb37b-residual.mjs`):** dos importaciones del MISMO calendario concurrentes + edición manual de un bloqueo recién creado por la primera, con sondeo de 2 ms. Sin mitigación: 6/15 interbloqueos. Con `lock_timeout 500 ms` en las esperas de fila de la importación: 0 interbloqueos de PostgreSQL; la segunda importación falla limpiamente por tiempo de espera de fila en ~45–60 % de los intentos forzados (7/12 y 7/15), se reintenta en el siguiente ciclo y es transaccional (no escribe nada); la persona que edita nunca pierde su operación. En operación real requiere dos sincronizaciones simultáneas del mismo calendario más una edición del bloqueo en el mismo milisegundo: no observado fuera de la prueba forzada.

## E. Resultados
| Suite | Resultado |
|---|---|
| `npm test` | 514/514 (17 nuevas) |
| LB-37 en PostgreSQL real: sin 37A / con 37A / con 37A+37B | 94/94, 94/94, 94/94 |
| Concurrencia LB-37A | 61/61 |
| Concurrencia LB-37B (`npm run test:db-lb37b`) | 75/75 (3 corridas estables); sin LB-37B (`LB_B_PRE=1`): 15 escenarios con riesgo observado |
| Navegador (app real + puente + PG) | 44/44 (31 previos + 13 de LB-37B) |
| `next build` | OK (con variables ficticias) |
| `tsc --noEmit` | 10 errores, todos preexistentes y en archivos no tocados |

Ajustes de fixtures por la nueva regla: un `ical:` manual en `80_lb37_move.sql` y en la semilla del navegador ahora marca la transacción de importación; la comparación de funciones de `run-lb37.mjs` ignora CR (checkout Windows).

## F. Migración nueva
`20261209130000_lb37b_integrity_residual.sql` — tabla de auditoría, trigger y función de escritura (3 args, la de 2 se elimina), `hostal_ical_apply_feed` redefinida. Rollback restaura LB-35 y LB-37A y conserva la auditoría. Idempotente (probado), reinstalable tras rollback (probado).

## I. Riesgos residuales concretos
1. Interbloqueo 4e descrito arriba (falla limpia de una importación, reintento).
2. La verificación del rol superadmin sigue en la aplicación; la base confía en `service_role`.
3. Una edición manual de un bloqueo importado cuya fila retenga >500 ms hace fallar esa importación (se reintenta).
4. Filas legadas con `source` ya alterado (por LB-37A) no se corrigen: la migración no toca datos; medir antes de Supabase testing.
5. PostgreSQL 17.12 embebido, no la versión de Supabase; el puente del navegador no es PostgREST real (mapeo 23P01→409 y 42501→403 por probar allí).
6. Un PUT manual sobre una reserva no importada sin `source` sigue escribiendo `source = null` (comportamiento previo, fuera de alcance).

## Cómo repetir
```
LB_PSQL=<psql> LB_TEST_DB_URL=postgresql://postgres:<clave>@127.0.0.1:<puerto>/lbtest_lb37_b npm run test:db-lb37b
LB_B_PRE=1 ...   # reproduce los riesgos sin LB-37B
LB_WITH_37B=1 ... npm run test:db-lb37   # regresión LB-37 con 37A+37B
# navegador: docs/lb-37a/browser/ (seed-demo.sql, fake-supabase-pg.mjs, e2e-lb37a.mjs)
```

# LB-37A · Cierre de la carrera H4 (altas y ediciones manuales de reservas)

Rama `integration/lb37-entrega-diciembre`, commit base `81f5e42`. **Nada aplicado ni desplegado**: sin push, sin cambios en Supabase gestionado ni en Vercel,
sin correos, sin iCal real, sin datos reales. Todo se probó en un PostgreSQL local descartable (PG 17.12, puerto local, bases `lbtest_lb37_*`).

## A. Causa técnica de H4
`POST/PUT /api/reservations` y `PATCH /api/reservations/[id]/status` (reactivar una cancelada) **validan el solapamiento en la aplicación con una consulta y
escriben en otra petición**, sin tomar el candado consultivo `hostal_public_booking`. Ese candado sí lo toman `hostal_public_create_request` (web),
`hostal_ical_apply_feed` (iCal) y `hostal_move_reservation` (traslado), que además validan y escriben en **una** transacción. Entre la consulta y la
escritura de una alta/edición manual, otra operación puede ocupar la habitación: ambas escrituras prosperan y quedan reservas solapadas.
Además la autorización de solapamiento de superadmin vive solo en la aplicación (nota de texto), por lo que no se podía imponer una restricción general (`EXCLUDE`) sin romperla.

## B. Evidencia de reproducción previa a la corrección
`LB_H4_PRE=1 node tests/db/run-lb37a.mjs` (migraciones LB-35 y LB-36 solamente; sesiones `psql` reales; log `logs/log_h4_PRE_sin_correccion.txt`):
**16 escenarios con la carrera observada**, entre ellos: alta manual simultánea a un traslado → 1 solapamiento; edición manual (habitación/fechas) vs traslado → solapamiento;
**6 altas manuales simultáneas a la misma habitación → las 6 prosperan (15 pares solapados)**; alta manual vs solicitud web/iCal → solapamiento; reactivar una reserva
cancelada sobre una habitación ocupada → prospera; tormenta de 13 operaciones → 7 «ganadoras» y 21 solapamientos. La prueba (e) de LB-37 ya lo mostraba (`log_lb37_regresion_sin_37a.txt`).

## C. Solución implementada
Una **migración incremental** (no se tocó ninguna anterior): `supabase/migrations/20261209120000_lb37a_manual_reservation_lock.sql`. Reutiliza el mismo candado, sin `EXCLUDE`, sin tablas ni columnas nuevas.
1. **Trigger `hostal_guard_reservation_overlap`** (BEFORE INSERT / UPDATE OF room_id, check_in, check_out, status, fulfillment_type): si la fila resultante ocupa habitación y es un alta, cambia
   habitación/fechas o antes no ocupaba (cancelled → confirmed), toma el candado y revalida con la misma regla de `hostal_free_rooms`/traslado. Cruce → error `23P01 habitacion_ocupada`
   (con los conflictos en `DETAIL`). Las ediciones que no tocan habitación/fechas/ocupación **no se validan** (los solapamientos históricos siguen siendo editables, igual que en la aplicación).
   Las filas importadas de un canal (`source ical%` / `channel:%`) no se rechazan (un canal externo no se puede rechazar; el cruce queda en `hostal_ical_conflicts`, como en LB-35).
2. **`hostal_reservation_write_overlap_authorized(p_id, p_row)`** (solo `service_role`): escritura con solapamiento autorizado. La aplicación la usa **solo** cuando verificó en el servidor que el usuario es
   superadmin; marca únicamente esa transacción (`set_config(..., true)`). Escribir el texto de autorización en las notas **no** sirve (probado 8f), y la autorización no se filtra a otras escrituras (8g).
3. **`hostal_move_reservation`** se redefine (misma firma y respuestas) tomando **primero la fila y luego el candado**. Se comprobó que con el orden anterior (candado → fila) más el trigger,
   un traslado y una edición de la **misma** reserva **se interbloquean** (`deadlock detected`, reproducido con psql); con el orden nuevo no (prueba 2e).
4. Aplicación: `overlapGuard.ts` (`overlapRejection`: 23P01 → el mismo 409 `habitacion_ocupada` con conflictos), `data/reservations.ts` (escritura autorizada opcional; conserva `code`/`details` del error),
   `api/reservations/route.ts` (POST/PUT) y `api/reservations/[id]/status/route.tsx` (PATCH). La validación previa de la aplicación **se conserva** (mensajes y conflictos claros); la decisión final es de la base.
5. Reversión: `supabase/rollback/20261209120000_lb37a_rollback.sql` (quita trigger y funciones nuevas y restaura el traslado de LB-36; no toca datos).

Archivos: migración y rollback (nuevos) · `src/lib/reservations/overlapGuard.ts`, `src/lib/data/reservations.ts`, `src/app/api/reservations/route.ts`, `src/app/api/reservations/[id]/status/route.tsx` ·
pruebas `tests/db/run-lb37a.mjs`, `tests/lb37a-manual-lock.test.ts`, `tests/rpc-permissions.test.ts` (excepción documentada), `tests/db/run-lb37.mjs` (modo `LB_WITH_37A=1`) y `tests/db/80_lb37_move.sql`
(fixtures que insertaban reservas solapadas a propósito en la misma habitación, ahora en habitaciones distintas) · `package.json` · `docs/lb-37a/*`.

## D. Resultados de las pruebas concurrentes reales (`npm run test:db-lb37a`, log `logs/log_h4_corregido.txt`: **61 correctas, 0 fallidas**)
| Escenario | Resultado |
|---|---|
| Traslado ↔ alta manual (ambos órdenes) | el segundo espera el candado (~1,2 s) y se rechaza; 0 solapamientos |
| Traslado ↔ edición manual (cambio de habitación; cambio de fechas; ambos órdenes) | idem |
| Traslado ↔ edición de la MISMA reserva (2d, 2e: fila tomada antes de pedir el candado) | sin interbloqueo; el traslado ve `reserva_modificada` o ambos prosperan en orden |
| Dos traslados al mismo destino con fechas solapadas | gana uno, el otro `habitacion_ocupada` |
| Dos altas manuales solapadas; 6 simultáneas sin esperas | exactamente 1 prospera; 0 solapamientos |
| Habitaciones distintas, mismas fechas | ambas prosperan (la segunda espera brevemente el candado global, sin error) |
| Reservas consecutivas (salida = entrada) | ambas prosperan; traslado a habitación con reserva contigua permitido |
| Liberación: ROLLBACK, error a mitad de transacción, rechazo del trigger | el candado se libera; la siguiente operación responde de inmediato; 0 candados retenidos; 0 sesiones vivas |
| Web ↔ alta manual (ambos órdenes) | serializadas: gana una; la otra `NO_DISPONIBLE` / `habitacion_ocupada` |
| iCal ↔ alta manual | la importación espera el candado y **no se rechaza**; el cruce queda en `hostal_ical_conflicts`; un bloqueo importado en curso rechaza el alta manual |
| Reactivar cancelada sobre habitación ocupada | rechazada |
| Solapamientos históricos | siguen editables (notas); cambiar sus fechas hacia otro cruce se rechaza |
| Autorización de solapamiento | función autorizada prospera; texto en notas, o la misma transacción después, no; solo `service_role` la ejecuta |
| Tormenta: 4 traslados + 3 altas + 4 ediciones + 2 solicitudes web | exactamente 1 ocupa; sin interbloqueos; sin candados retenidos |
Rollback y reinstalación de LB-37A: idempotentes, sin borrar datos (3 comprobaciones).

## E. Regresión y navegador
- `npm test` (suite completa, 497 pruebas, incluye `tests/lb37a-manual-lock.test.ts`): **497/497** (`logs/log_npm_test_resumen.txt`).
- Regresión LB-37 en PostgreSQL real: **94/94 sin LB-37A** y **94/94 con LB-37A instalada** (`LB_WITH_37A=1`; incluye la integración del servidor real con `moveService`, `sync.ts` y el parser; la prueba (e) pasa de «residual documentado» a «H4 cerrada»).
- Navegador (`browser/e2e-lb37a.mjs`, Playwright + Chromium, app real + puente PostgREST ficticio + PostgreSQL con LB-35/36/37A): **31/31** (`logs/log_navegador.txt`, capturas en `capturas/`).
  - **PANEL-48, comprobación 8e corregida.** Fallaba porque el paso 4 ya había trasladado R101 a la hab. 109 y 8e intentaba llevar R102 (mismas fechas) a esa misma habitación: el rechazo de la base era
    correcto y el dato de prueba estaba mal elegido. Ahora 8e usa una habitación ficticia **110, libre en la semilla**, y se añade 8f (0 solapamientos en toda la base).
  - **Reservas de Booking (comprobación visual recuperada).** Antes «Canal Booking» era el huésped de dos reservas (la importada R105 y la web R107), y contar bloques arrastrables con ese texto
    **pasaba incluso si el bloque no se dibujaba**. Ahora cada bloque tiene un nombre único: «Bloqueo Booking Importado» (R105, `ical:booking`) aparece **exactamente 1 vez**, sin `draggable`, sin botón
    «Trasladar», arrastrarlo no inicia ningún traslado, la API lo rechaza (`imported_channel`) incluso hacia una habitación libre, y sigue en la hab. 105; como **control positivo**, «Solicitud Web Pendiente»
    (R107, web) sí es arrastrable y tiene botón (captura `05-booking-no-trasladable.png`).
  - **H4 de extremo a extremo (10a–10j):** con la validación previa de la aplicación simulada «vieja» (el puente devuelve cero conflictos), el alta (10b), la edición (10c) y la reactivación (10f) llegan a la base y
    la base responde 409 `habitacion_ocupada` sin escribir; recepción no puede forzar `allow_overlap` (10g); superadmin sí, por la función autorizada y con nota (10h), y el calendario marca «Solapada» (10j).
  - Limitación: el puente reproduce el protocolo PostgREST pero **no es PostgREST**; el mapeo 23P01 → HTTP 409 es el estándar de PostgREST, pero no se ejercitó contra uno real.

## F. Estado de protección (comprobado, no supuesto)
| Escritor | Toma el candado `hostal_public_booking` | Valida bajo el candado | Estado |
|---|---|---|---|
| Alta manual (POST) | sí, por el trigger (LB-37A) | sí | **protegida** (probado con sesiones reales y en navegador) |
| Edición manual (PUT) y reactivación (PATCH estado) | sí, por el trigger, si cambia habitación/fechas/ocupación | sí | **protegida** |
| Traslado (`hostal_move_reservation`) | sí (orden fila → candado) | sí | **protegido** (ya lo estaba; orden corregido) |
| Solicitud web (`hostal_public_create_request`) | sí (código previo, sin cambios) | sí (`hostal_free_rooms`) | **protegida** (probada ↔ alta manual, ↔ traslado) |
| Importación iCal (`hostal_ical_apply_feed`) | sí (código previo, sin cambios) | **no rechaza por diseño** (canal externo); registra el cruce | **serializada** con los demás y **sin cruces silenciosos** (`hostal_ical_conflicts`); no «protegida» en el sentido de impedir el cruce, porque Booking/Airbnb ya ocupó la unidad |
Solicitud web e iCal **comparten el mismo mecanismo** (el candado) con el traslado y ahora con las altas/ediciones manuales; se verificó con pruebas de ambos órdenes.

## G. Rama y SHA
Ver el mensaje final de la entrega (el SHA queda fijado por el commit).

## H. Migraciones pendientes y riesgos residuales
Pendientes (**ninguna aplicada en ningún entorno**): `20261207120000` (LB-35), `20261208120000` (LB-36) y `20261209120000` (LB-37A), en ese orden.
Riesgos residuales:
1. **Candado global**: todas las operaciones que ocupan habitaciones se serializan brevemente (ya era así para web/iCal/traslado); no hay error, solo espera de milisegundos. No se medió carga alta.
2. **Autorización de solapamiento**: la base confía en que la aplicación solo llame a la función autorizada tras verificar el rol superadmin (la función es `service_role`-only). Antes de LB-37A la confianza era igual (la aplicación).
3. **Origen de canal**: el trigger no valida filas con `source ical%`/`channel:%`; `source` es texto libre en la API de reservas, de modo que una petición manipulada de personal con permiso de escritura podría marcar `source = 'ical:…'` y saltarse la revalidación de la base (la validación previa de la aplicación seguiría actuando; solo quedaría la ventana de carrera). No se endureció por alcance.
4. **Reserva `pending` con hold vencido**: confirmarla no se revalida (paridad con la aplicación; mismo comportamiento que antes).
5. **Interbloqueo residual muy acotado**: edición manual de una reserva importada por iCal justo cuando esa importación la actualiza; PostgreSQL lo resuelve abortando una de las dos tras 1 s (la sincronización se reintenta).
6. **Datos históricos**: la migración no toca los solapamientos existentes; hay que medirlos en el ensayo (consulta de solo lectura al final de `tests/db/80_lb37_move.sql`) y decidir con el hostal. Importaciones masivas (`db/horizons_import.sql`) ahora pasarían por el trigger.
7. Cualquier otro escritor SQL directo que cambie habitación/fechas queda cubierto por el trigger; los que no (p. ej. `UPDATE` de otras columnas) no necesitan validación.
8. Las pruebas usan PostgreSQL 17.12 (embebido), no la versión exacta de Supabase.

## I. Dictamen técnico para un entorno Supabase de testing
**Apto para ensayo en un proyecto Supabase de testing (no producción)**, bajo estas condiciones: (1) respaldo de `hostal_reservations`/`hostal_rooms`; (2) aplicar las tres migraciones en orden;
(3) consulta de solapamientos históricos y de `pg_get_functiondef('hostal_free_rooms')` antes; (4) smoke con **PostgREST real**: alta/edición con cruce → 409, `.rpc("hostal_reservation_write_overlap_authorized")` como superadmin y como recepción,
traslado, solicitud web e importación iCal con datos ficticios; (5) dos pestañas del panel haciendo la misma alta a la vez; (6) recorrido manual del calendario. No pasar a producción hasta completar el ensayo y
decidir los riesgos 2–4 con el equipo. La base impide ahora que dos operaciones incompatibles prosperen y no deja asignaciones solapadas en ninguno de los escenarios probados.

## Cómo repetir
```
# PostgreSQL local aislado (host local y base lbtest_lb37_<id>; nunca Supabase)
LB_PSQL=<psql> LB_TEST_DB_URL=postgresql://postgres:<clave>@127.0.0.1:<puerto>/lbtest_lb37_h4 npm run test:db-lb37a          # corregido
LB_H4_PRE=1 LB_PSQL=<psql> LB_TEST_DB_URL=... npm run test:db-lb37a                                                           # reproduce H4 sin la migración
LB_WITH_37A=1 LB_PSQL=<psql> LB_TEST_DB_URL=postgresql://.../lbtest_lb37_a npm run test:db-lb37                               # regresión LB-37 con LB-37A
# Navegador: ver docs/lb-37a/browser/ (seed-demo.sql + fake-supabase-pg.mjs + e2e-lb37a.mjs); reiniciar la semilla antes de cada corrida.
```

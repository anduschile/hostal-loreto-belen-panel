# LB-36 — Calendario interactivo: traslado de reservas entre habitaciones

Rama `feature/lb36-calendario-interactivo` (worktree `hostal-app-lb36`), desde el commit de producción `30f10b4`. Sin push, merge ni despliegue. No se tocó Supabase remoto, Vercel ni LB-35.

## Qué hace
- **Arrastrar** una reserva (vista Día/Semana) a la fila de otra habitación. Solo cambia `room_id`: las fechas salen siempre de la reserva, no de dónde se suelta.
- Al empezar el arrastre las filas se colorean: **verde** = disponible, **rojo** = no válida (tooltip con el motivo), **gris** = origen.
- Al soltar se abre una **confirmación** con habitación anterior → nueva, capacidad de cada una, fechas, ocupación y conflictos. Cancelar no escribe nada.
- **Alternativa sin arrastre** (móvil/táctil): botón ⇄ en cada reserva (siempre visible en pantallas táctiles) que abre el mismo diálogo con un selector de habitación (las no válidas aparecen deshabilitadas con su motivo).
- Si falla (error, habitación tomada, reserva modificada) la reserva vuelve visualmente a su sitio y se muestra el motivo.

## Reglas (servidor, `src/lib/reservations/move.ts` + `moveService.ts`)
- Se rechaza: misma habitación, habitación inexistente, **mantenimiento / fuera de servicio / archivada**, **capacidad insuficiente** (adultos+niños > capacidad_adultos+capacidad_niños), **ocupada** (misma regla de solapamiento del sistema: `findConflicts`/`findOverlaps`; el día de salida queda libre; canceladas, check-out y holds vencidos no bloquean).
- Ocupación **menor** que la capacidad: permitido; la tarifa (`total_price`) no se toca.
- Solo se trasladan reservas `pending`, `confirmed`, `checked_in`, internas.
- **LB-35**: no se trasladan reservas con `source` `ical*`/`channel:*` ni bloqueos (`blocked`), así no se rompe su asociación con el anuncio de origen. Tampoco derivaciones (EXTERNAL).
- Permiso: `reservations:write` (recepción y superadmin); housekeeping y sin sesión reciben 403/401.
- Rutas: `GET /api/reservations/:id/move` (opciones por habitación) y `POST` (traslado; cuerpo estricto `{room_id, expected?}`).

## Concurrencia
1. El cliente envía lo que vio (`expected`: habitación y fechas); si cambió → 409 `reserva_modificada`.
2. El servidor revalida todo y escribe con **UPDATE condicional** (misma habitación, fechas, estado y notas leídos): si alguien modificó la fila en medio, no escribe ni pisa su cambio.
3. Tras escribir revisa de nuevo el destino; si una operación simultánea lo ocupó, **revierte** y responde 409.

## Conservación de datos
Solo se escriben `room_id` y `notes`. Huésped, empresa, pagos, documentos, servicios, fechas, estado y tarifa no se tocan (verificado en las pruebas).

## Auditoría
El repositorio no tiene tabla de auditoría (`/panel/auditoria` es un esqueleto). Se usó el mecanismo existente de trazabilidad en reservas (línea en `notes`, como «Solapamiento autorizado por…»):
`Traslado de habitación: Hab 102 → Hab 109 por <nombre> [<id corto>] el 08/12/2026 12:30`. El actor sale de la sesión en el servidor.

## Pruebas
- `tests/lb36-move.test.ts` (15): reglas, capacidad, solapes, importadas, 3 escenarios de concurrencia, fallos, nota de auditoría.
- `tests/auth-enforcement.test.ts`: matriz de permisos actualizada con las 2 rutas nuevas (se ejecutan los handlers reales por rol).
- `npm test`: 422 pruebas, todas OK.
- Extremo a extremo con el app real (`next dev`) contra un **Supabase falso local** con datos ficticios (`verificacion-fake-supabase.mjs`, `verificacion-e2e.mjs`): **31/31** comprobaciones — escritorio (arrastre, colores, confirmación, cancelar, traslado, conservación de datos, fallo con restauración visual, concurrencia con reversión), móvil 390×844 (botón, selector, traslado) y permisos/validaciones llamando a la API directamente. Capturas en `capturas/`.
- Para que el móvil funcione hubo que corregir un desborde horizontal previo del calendario (la página se ensanchaba a ~766 px y los diálogos quedaban fuera de pantalla): `min-w-0` en `PanelLayout` y en la página del calendario, y encabezado del calendario con `flex-wrap`. Afecta solo a anchos pequeños.

## Bloqueos reales y límites
- **No se probó contra la base real** (por restricción): la semántica de PostgREST/Postgres para el UPDATE condicional y los filtros está probada solo contra el emulador. Recomendable un ensayo en el proyecto de pruebas antes de producción.
- **Sin restricción de exclusión en la base**: la protección ante simultaneidad es verificar-escribir-reverificar. Dos traslados idénticos a la vez pueden revertirse ambos (falla segura, nunca doble ocupación persistente). Una restricción `EXCLUDE` en `hostal_reservations` sería el cierre definitivo; no se creó porque está prohibido tocar Supabase.
- `hostal_rooms` no tiene columna de archivado en el repo: «archivada» se trata por estado (`archivada`/`archivado`/`inactiva`…); hoy el esquema solo define `mantenimiento` y `fuera_servicio`. Confirmar cómo se archivan en producción.
- Capacidad: se usa adultos+niños contra la capacidad total; el calendario muestra solo la de adultos. Confirmar el criterio con Fernando y Velko.
- El arrastre HTML5 no funciona en táctil (por eso el botón). La vista **Mes** no incluye traslado.
- LB-35 aún no está en esta base: los valores de `source` de importadas (`ical:booking`/`ical:airbnb`) se tomaron de su migración propuesta; revisar al integrar.

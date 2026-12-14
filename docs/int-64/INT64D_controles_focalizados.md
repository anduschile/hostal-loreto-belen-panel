# INT-64D — controles complementarios y punto de detención

> Actualización posterior: ver [INT64D1_informe_consolidado.md](INT64D1_informe_consolidado.md). Los cuatro defectos se corrigieron y la propuesta corregida se aplicó en testing; este documento conserva el estado histórico de la etapa original.

Fecha: 13-dic-2026. Continúa INT-64C; no reinicia etapas anteriores.

**Dictamen actualizado: NO APTO para aplicar la migración INT-64C en su versión actual ni para INT-64E.** La comprobación previa de reversión y cobertura detectó defectos reproducibles antes de escribir en testing. Se conserva la autorización de INT-64D, pero su aplicación y pruebas gestionadas quedan pendientes de corregir y verificar estos puntos. La calificación anterior «APTO CON CONDICIONES» de INT-64C queda sustituida por este resultado. No se modificaron los SQL propuestos: las correcciones siguientes son propuestas concretas, no implementaciones acreditadas.

## Entorno y estado preservado

- Copia: `/home/joseu/hostal-app-int64`; rama `feature/int64-integracion-canales`; HEAD `dd40e39b2f85cabb7eb5b8ba0add6da8dd7f3205`. Cambios locales de INT-64C conservados; worktree con cambios intencionales, no limpio. Sin commit, push, PR, merge ni deploy.
- MCP `get_project`: `anduschile-testing`, ref `fswcpfscdanufxqlubut`, cuenta Primary; `ACTIVE_HEALTHY`, PostgreSQL 17.12.0.002. Ninguna consulta de esta revisión apunta a producción.
- SQL de solo lectura: 29 reservas fuera de la habitación 263; huella ordenada de filas `097b6bb1f82a8d1a635c8010c7d09380`, igual al registro de INT-64B; cuatro reservas del piloto; cero calendarios activos; ninguna extensión `pg_cron`/`pg_net`; `hostal_ical_review_ready()` ausente. **Migración no aplicada.**
- Historial gestionado contiene LB35, LB36, LB37A/B/C y PANEL55A/C, además de SEG05. No se reaplicó ninguna migración.
- Preestado de funciones: `hostal_ical_apply_feed(uuid,jsonb,text)` hash MD5 de definición `0d5d25043335fc82f15fc9814a64a843`; `hostal_ical_export_events(text)` `3310e0fec967491bb05ee48f8fc4dfee`; RPC pública de solicitudes `089174e1d16d42c2db76ac4f9197e141`. Las tres tienen ACL `{postgres=X/postgres,service_role=X/postgres}`. Este registro no sustituye el respaldo completo de definiciones necesario antes de una futura aplicación.
- Configuración local apunta exclusivamente a testing; `.env.local` modo 600; bandera local `LB_ICAL_SYNC=1`, sin secretos de cron ni correo configurados. No se cambió la bandera ni se ejecutó sincronización. La ausencia de migración hace fallar cerradas las rutas nuevas de importación/exportación.
- Servidor en `127.0.0.1:3064`, página OTA responde 307 hacia autenticación sin sesión. Se conserva para revisión visual de José, pero la conciliación gestionada estará indisponible hasta instalar una migración corregida. No se acredita todavía una prueba de navegador con sesión real.

## Evidencia ejecutada

Nuevo arnés `tests/db/run-int64d-review.mjs`, reutiliza únicamente la preparación PostgreSQL de INT-64C; no ejecuta las 100 pruebas anteriores, no carga `.env`, no acepta conexiones remotas ni descarga feeds. Datos ficticios; PostgreSQL 17.12 descartable en loopback, detenido al finalizar.

```sh
INT64_PG_RUNTIME=/tmp/int64c-pg-runtime node --import tsx tests/db/run-int64d-review.mjs
```

Primera ejecución: 12 verificaciones de reproducción completadas. **Son reproducciones de fallos, no 12 pruebas de aceptación de una solución.** Registro de sesión: `/tmp/int64d-review.log`. Sintaxis del arnés y `git diff --check` correctos.

### 1. Independiente modificado y cobertura comercial

Secuencia: importar UID ficticio; declarar independiente; exportar al otro canal; reimportar mismo UID con otras fechas. Resultado: exportaciones **1 → 0**, resolución `pending`, bloqueo interno `blocked` con fechas nuevas. Se reproduce pérdida de protección comercial emitida por PANEL, aunque la disponibilidad interna sigue bloqueada. No implica haber consultado disponibilidad comercial real.

Causa: wrapper cambia `independent` a `pending` al variar fechas (migración, líneas 132–135); exportador excluye cualquier resolución distinta de `independent` (línea 266).

Corrección mínima propuesta: mantener la independencia ya confirmada para el mismo par calendario/UID ante cambios de fechas, actualizar su bloqueo y registrar una incidencia informativa revisable. Cambiar fechas no debe revocar por sí solo la autorización de propagación de esa identidad ya confirmada. Si se requiere conservar el estado visual `pending`, separar explícitamente la autorización de propagación acreditada de la revisión pendiente; no habilitar indiscriminadamente todos los `pending`. UID nuevo o calendario diferente continúan sin heredar identidad.

Regresión específica: mismo UID confirmado, ampliación, reducción y traslado de fechas; exportación inmediata de las fechas actuales hacia el otro canal, sin intervalo viejo residual, sin duplicar filas ni modificar reservas administrativas. Probar además una nueva coincidencia parcial y verificar que no se fusiona automáticamente.

El problema adicional solicitado originalmente en INT-64D sigue confirmado por definición: todo UID nuevo inicia `pending`, incluso sin candidatos, y queda excluido de exportación. **Ausencia de coincidencias o pertenencia a un feed no acredita por sí sola origen nativo**: puede ser un eco con UID transformado. Propuesta acotada: clasificar automáticamente solo si existe evidencia de origen nativo verificable para ese proveedor; conservar revisión para identidad ambigua, coincidencias o posible retorno. No se ha acreditado aún ese criterio en feeds reales ni se propone inferirlo solo por fechas/UID desconocido. Hasta resolverlo, la automatización de cobertura comercial no está aprobada.

### 2. Vínculo histórico pendiente

Secuencia: vincular evento a una reserva administrativa exacta; modificar únicamente las fechas administrativas en el fixture. El trigger vuelve el evento `pending`, restituye su bloqueo externo, pero conserva `linked_reservation_id`. La reserva administrativa con sus nuevas fechas **no se exporta al canal de origen**. Al otro canal se exporta una fila administrativa; el bloqueo pendiente también queda suprimido por el punto 1.

Causa: predicado de exclusión por vínculo en líneas 267–268 no exige `resolution='linked'` ni vigencia de la coincidencia.

Corrección mínima propuesta: exigir `resolution='linked'` en esa exclusión y limpiar el vínculo operativo al volver a `pending`, guardando su ID anterior en auditoría. Validar expresamente la coincidencia vigente antes de usar el vínculo para suprimir una reserva. No borrar trazabilidad ni modificar la reserva administrativa desde el importador.

Regresión específica: fecha, habitación y estado administrativos modificados; las nuevas fechas se exportan según las reglas ordinarias de esa reserva; las fechas externas conservan protección propia; el vínculo histórico solo permanece en auditoría. Incluir vínculo aún válido y cancelación externa para preservar sus reglas vigentes.

### 3. Raíz con copias reclasificada como copia

Fixture con dos raíces independientes y una copia confirmada de la primera. La acción de convertir esa primera raíz en copia de la segunda **se acepta**. La dependiente pasa a `pending`, incidencia `copy_changed`, bloqueo `blocked`; conserva `copy_of_event_id` hacia una raíz que ahora también tiene padre: quedan dos aristas históricas indirectas. Se reabre ocupación que antes estaba suprimida.

Se repitió creando primero la dependiente y creando primero la raíz, invirtiendo su orden de IDs. En ambos casos: raíz `copy`, dependiente `pending`, exportaciones al canal origen 0 / al otro 1, mismo estado tras segunda pasada. **No se reprodujo un ciclo activo ni diferencia de orden en esos dos casos**, y la raíz final conserva una exportación; no se afirma una pérdida total de cobertura en este fixture. Sí se confirma una reclasificación que genera dependencia indirecta retenida y reapertura inesperada.

Corrección mínima propuesta: rechazar convertir una raíz en copia mientras existan dependencias que la referencian; exigir resolverlas explícitamente antes, bajo el mismo candado y CAS. Mantener rechazo de copiar hacia una copia y limpiar referencias operativas al reabrir. No aplanar identidades ambiguas automáticamente.

Regresión específica: acción rechazada atómicamente sin cambiar bloqueos, auditoría de decisiones ni versiones de otros eventos; raíces/dependientes con IDs invertidos; dos decisiones concurrentes; intento de ciclo; reclasificación válida después de resolver las dependientes.

### 4. Rollback después de modificar una copia conciliada

Secuencia: confirmar raíz independiente y copia; cambiar fechas del feed de la copia mientras su reserva técnica permanece cancelada; desactivar calendarios y revertir. Evento vigente **2027-01-02 → 2027-01-06**; reserva técnica cancelada conserva **2026-12-23 → 2026-12-27**; rollback la vuelve `blocked` **con esas fechas históricas**. Habitación del fixture conservada; no se probó un cambio de habitación en este caso. Huella de todas las reservas administrativas locales idéntica antes/después.

Causa: rollback líneas 12–13 solo cambia estado/updated_at; no asigna habitación, fechas ni noches del evento vigente. La ocupación restaurada no cubre las fechas acreditadas por ese evento.

Corrección mínima propuesta: rematerializar cada bloqueo técnico necesario desde el calendario/evento actual, asignando `room_id`, `check_in`, `check_out`, `nights` y estado bajo marca de importación y candados. Validar fuente técnica y relación con su evento; contemplar bloque técnico ausente. Definir expresamente el tratamiento conservador de eventos `gone` retenidos antes de abandonar el modelo nuevo. Nunca tocar reservas administrativas.

Regresión específica: copia activa modificada mientras cancelada; vínculo modificado; habitación y fechas divergentes en fixture; bloqueo borrado; evento desaparecido pendiente; huellas administrativas y auditoría intactas; rollback repetido. Verificar cobertura por intervalos, no solo estado `blocked`.

### 5. Precondiciones y naturaleza de la reversión

Prueba: SQL rechaza calendarios activos con `DESACTIVE_CALENDARIOS_ANTES_DEL_ROLLBACK`. Tras desactivarlos, revierte. Se conservan tabla de auditoría y columnas nuevas; desaparece `review_ready`. Por tanto es **reversión funcional conservadora**, no restauración completa del esquema ni del historial de migraciones.

El SQL **no verifica** la variable del proceso `LB_ICAL_SYNC`, la ausencia de invocaciones en curso ni cron. El candado compartido serializa parte de la actividad; no prueba que hayan cesado todas las operaciones ni impide que una nueva solicitud quede esperando. La lectura inicial de calendarios activos tampoco constituye una barrera contra una activación concurrente.

Procedimiento obligatorio propuesto, antes de ejecutar un rollback corregido:

1. Apagar `LB_ICAL_SYNC` en todos los procesos de integración y reiniciarlos para hacer efectiva la configuración. Cerrar temporalmente importación, exportación y decisiones OTA; impedir nuevas activaciones o solicitudes.
2. Si hubiera planificadores/invocadores, suspenderlos en una futura intervención expresamente autorizada; **en esta revisión no se modificó cron**. Comprobar ausencia de nuevos disparos y drenar operaciones en curso, incluidas transacciones/API y revisiones administrativas.
3. Desactivar los calendarios del entorno autorizado y confirmar cero activos. Bajo una barrera de escritura común y candados en orden compatible con el importador, repetir la comprobación para evitar carrera con activaciones. Ante actividad o bloqueo no resuelto, abortar.
4. Respaldar definiciones y permisos afectados, huellas y auditoría sin secretos; ejecutar la reversión corregida en transacción; comprobar fechas/habitación/cobertura y reservas administrativas intactas.
5. Mantener integración apagada: el modelo anterior no acredita prevención de ciclos. Verificar coherencia del código/esquema y estado de historial de migraciones antes de una eventual reinstalación. Una restauración completa del esquema requeriría otro procedimiento específico y autorizado; no borrar columnas/auditoría por llamarlo rollback.

### 6. Dependencias y publicación

Comprobación directa actual: Next instalado **16.5.1**; `package-lock.json` registra **16.5.0**; no contiene entradas `node_modules/@emnapi/runtime` ni `node_modules/@emnapi/core`. Coincide con el fallo previo de `npm ci`. El lockfile tiene diff vacío. No se reinstalaron ni actualizaron dependencias en esta revisión.

Antes de cualquier publicación: resolver únicamente la consistencia necesaria entre manifiesto y lockfile, demostrar `npm ci` en copia limpia y completar compilación productiva exitosa con configuración aislada. No se acredita ninguna de esas dos condiciones ahora. Persisten los errores históricos de TypeScript documentados en INT-64C; no se corrigieron módulos ajenos ni se propone actualizarlos indiscriminadamente.

## Estado del entregable gestionado de INT-64D

| Elemento | Evidencia / pendiente |
|---|---|
| Identidad y aplicación | Testing acreditado por MCP; migración detenida antes de aplicar por defectos de cobertura/reversión. |
| Pruebas gestionadas | Solo lecturas de identidad, preestado, permisos y huellas. No se ejecutaron nuevas importaciones ni escrituras. PostgREST del esquema nuevo pendiente. |
| Conciliación | Reproducciones SQL locales descritas; no confundir con aceptación gestionada. |
| Clasificación | Brecha de cobertura comprobada; propuesta acotada anterior. No autofusión por fechas. |
| Permisos e interfaz | ACL anteriores registradas y RPC pública cerrada; sesión real/perfiles/UI integrada pendientes. Servidor local disponible, sin aprobar flujo conciliación. |
| Reservas anteriores | 29, huella intacta; cuatro bloqueos piloto conservados. |
| Seis calendarios Booking | No se añadieron H02–H06: H01 aún no supera las condiciones de integridad/cobertura. No se solicitan URLs antes de cumplir ese requisito. Las cuatro reservas/13 noches son evidencia previa de INT-64B, no una revalidación de feeds en esta revisión. |
| Airbnb | H01 conservado; sigue pendiente acreditar reserva nativa. No se cambió el anuncio ni se conectaron exportaciones de testing a canales reales. |
| Reversión | Defecto reproducido; propuesta y precondiciones explícitas anteriores. No ejecutar el SQL actual como reversión aprobada. |
| INT-64E | No autorizado técnicamente. Primero corregir y verificar regresiones focalizadas, registrar preestado completo, completar aplicación/pruebas gestionadas/UI y cobertura, resolver incorporación condicional y límites Airbnb; exigir instalación reproducible y build antes de publicación. Una eventual intervención productiva requiere autorización independiente. |
| Dictamen | NO APTO en la versión actual; INT-64D pendiente de correcciones y validación gestionada. Ningún cambio productivo. |

No se intervinieron copias históricas, producción, WEB, canales externos, reservas reales ni cron. Los únicos archivos nuevos de esta revisión son el arnés focalizado y este informe; la nota de resultados de INT-64C se actualiza para señalar el dictamen posterior.

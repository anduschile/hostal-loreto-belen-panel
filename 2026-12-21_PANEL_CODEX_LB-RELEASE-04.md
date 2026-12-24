# PANEL CODEX — LB-RELEASE-04 — 21 de diciembre de 2026

Resultado: **solución implementada y validada localmente; NO GO para intervenir producción en esta sesión**. La incompatibilidad tiene una salida concreta: publicar primero un puente cerrado sobre el PANEL productivo, aplicar las cuatro migraciones bajo ese cierre y publicar después el candidato consolidado con su guarda cerrada. Se detuvo todo trabajo antes de producción.

## Candidatos identificables

| Pieza | SHA / ubicación | Alcance |
|---|---|---|
| Productivo de referencia | `1ecca80ad548839b652289b13b8a747af0a2b62e` | No interpreta la guarda comercial; no es retorno seguro sin barrera adicional. |
| Consolidado aprobado | `14cea0c` / `release/lb-release-02-panel` | Se conserva esta rama en su SHA original. |
| **Puente implementado** | **`d3481e6afc907664b7d973191c7bb68074d3646c`** / `release/lb-release-04-bridge` | Padre exacto `1ecca80`; worktree `/tmp/lb-release-04-bridge`. Solo cambia la ruta pública y agrega su prueba. |
| Candidato final con evidencia nueva | **`aeb8e4b98b0ba74270afd2cc351ec0de674c2a31`** / `release/lb-release-04-panel` | Padre `14cea0c`; agrega arnés, evidencia y verificación SQL de lectura. Código de aplicación, cuatro migraciones, configuración y dependencias idénticos a `14cea0c`. El commit posterior de entrega agrega este informe. |
| B para Claude WEB | **`b808d92674ea5efbe15fcafdafa34b152be33ebc`** / `testing/lb-release02-direct` | Disponible en su worktree existente; no es ancestro del candidato final ni se fusionó. |

El puente es un candidato temporal independiente: **no fusionarlo sobre el candidato final**, porque sustituiría WEB-67A por un cierre permanente. Promover/publicar artefactos separados, con autorización futura. No se modificó master ni ninguna rama remota.

## Diagnóstico recuperado y decisión

Se recuperó íntegramente el diagnóstico de [release-plan.md](docs/lb-release-02/release-plan.md). En `1ecca80` la ausencia de `PUBLIC_API_RESERVATION_REQUESTS_ENABLED` no cierra nada. Su POST envía 12 argumentos; la migración 4 elimina esa firma y crea una de 13 con el último argumento default null. La llamada antigua **resuelve pero falla con `TARIFA_NO_ACEPTADA`**; el mapeo antiguo tampoco reconoce ese error. El ensayo PostgreSQL reprodujo exactamente ese resultado sin cambiar huéspedes, reservas ni secuencias.

Se evaluaron las alternativas:

| Alternativa | Comprobación y conclusión |
|---|---|
| Variable cerrada sobre deployment antiguo | Descartada: el código antiguo no la lee. |
| Nuevo candidato antes del SQL | Descartada para esta transición: recepción nueva invoca `applyParticularPricing` y availability consulta tarifas; antes de migración 1 faltan tabla/funciones. Se evita exponer recepción a esa dependencia. |
| Compatibilidad temporal aceptando llamadas de 12 argumentos | Descartada: omitir tarifa aceptada relaja WEB-67A; un wrapper que solo rechace no garantiza el cierre previo a las migraciones. Agregaría otro contrato y rollback SQL sin necesidad. No se implementó. |
| Puente sobre el código antiguo | **Seleccionada y comprobada**: cierra POST sin consultar ninguna función SQL; recepción y availability antiguas quedan intactas. Compila y funciona por HTTP local. |

El puente importa solamente CORS, conserva `OPTIONS` y devuelve siempre `503 {"error":"servicio_deshabilitado"}` con `Cache-Control: no-store`. No importa Supabase, correos, Turnstile ni los mecanismos de testing; no lee el cuerpo. Ni el literal de activación `"true"` puede abrirlo. Recuperar la creación pública exige publicar otro código autorizado.

No se modificó el contrato final de WEB-67A ni se agregó una quinta migración. Las escrituras de tarifas e historial de la migración 1 son deliberadas; las cuatro migraciones no deben modificar reservas operativas.

## Evidencia estrictamente focalizada

No se repitió la consolidación, la suite general, las pruebas visuales ni el build del candidato aprobado.

| Validación ejecutada | Resultado / evidencia |
|---|---|
| Puente: prueba directa de la ruta | PASS: 18 combinaciones de activación/origen dentro de un test, cuerpo y red prohibidos, CORS/no-store, OPTIONS 204. [Registro](docs/lb-release-04/bridge-unit-local.log); test versionado en el SHA del puente. |
| Build nuevo del puente | PASS, Next 16.5.0, `next build --webpack`, fixtures `127.0.0.1:9`, sin cargar secretos. [Log completo](docs/lb-release-04/bridge-build-local.log). Configuración existente omite validación TS; esto no acredita tsc limpio. Advertencias heredadas de middleware/Edge, sin upgrade ni cambio de dependencias. |
| Artefacto compilado servido en `127.0.0.1:31404` | POST local con activación `true`, sin Origin, con Origin permitido y no permitido: 503; OPTIONS 204; recepción sin sesión: 401. [Registro](docs/lb-release-04/bridge-http-local.log). Servidor detenido. |
| Guarda final y autorización existente de testing | 28/28 tests PASS: `tests/public-api-reservation-requests-gate.test.ts` y `tests/web67a-test-auth.test.ts`. [Log](docs/lb-release-04/gates-local.log). |
| Cuatro migraciones + rollback local real | **21 comprobaciones PASS**, PostgreSQL 16.16, cluster nuevo desechable, socket privado sin escucha TCP, sin `.env` ni acceso remoto. [Log](docs/lb-release-04/sql-local.log); [arnés reproducible](tests/db/run-lb-release04.mjs). |
| Preservación | Diff de runtime/SQL/config/dependencias final contra `14cea0c` vacío; puente difiere de `1ecca80` solo en ruta y test; PR #19 sigue ancestro; B no es ancestro. [Blobs y SHA256 de las cuatro migraciones](docs/lb-release-04/preservation.log). |
| TypeScript | Diez errores heredados, sin nuevos diagnósticos; exit 2. [Salida transcrita de la ejecución](docs/lb-release-04/typescript-local.log). Clasificación debajo. |

El arnés parte del esquema relevante sintético existente, reemplaza el stub público por la función versionada de `20261125_idempotencia_solicitudes_web.sql` y aplica SEG-01 y los default grants de Supabase. **No es un clon ni una restauración del proyecto productivo actual**. Inserta únicamente una reserva ficticia de referencia en ese cluster. Después de cada migración verifica igualdad completa de reservas, huéspedes, habitaciones y secuencias operativas; ejecuta una actualización sintética de recepción bajo `service_role` que siempre hace ROLLBACK.

Verifica firma única, cuatro tarifas CLP, SECURITY DEFINER/search_path, RLS y privilegios restringidos. Reproduce la llamada antigua incompatible. Después restaura las etapas 4+3 hasta el estado posterior a migración 2 y compara un `pg_dump --schema-only` completo (incluye DDL, propietarios, ACL, comentarios y políticas). Restaura luego el estado previo a las cuatro, compara otra vez esquema completo y datos/secuencias, y finalmente prueba reaplicar las cuatro. No se alteró ningún dato real.

Reproducción del ensayo: `LB_PG_BIN=/ruta/postgresql/16/bin node tests/db/run-lb-release04.mjs`. En esta sesión se reutilizaron binarios locales ya disponibles en `/tmp/lb-release02-postgres/usr/lib/postgresql/16/bin`; se creó y eliminó otro cluster, sin tocar el anterior.

## Seguridad comercial y continuidad por etapa

| Estado | Código servido / SQL | Garantía y condición |
|---|---|---|
| Estado histórico actual | `1ecca80` / SQL anterior | **Cierre no acreditado**. No se afirma seguridad presente del deployment remoto. No iniciar SQL aquí. |
| Antes de migrar | Puente / SQL anterior | POST cerrado por código, independientemente de variables. Recepción conserva exactamente su implementación productiva. Antes de SQL deben quedar bloqueadas todas las rutas hacia código antiguo y drenadas las peticiones previas. |
| Durante migraciones 1, 2 y 3 | Puente / etapas aditivas | POST sigue cerrado sin acceder a SQL. Cambian tarifas/funciones, no los contratos operativos de recepción. |
| Durante/después de migración 4 | Puente / firma 13 | El puente nunca llama a esa firma: no existe ventana de llamada incompatible. |
| Publicación final | `14cea0c` + evidencia / cuatro migraciones | Guarda original cerrada: variable ausente o distinta de `"true"`; `VERCEL_ENV=production`, destino productivo correcto, sin autorización de testing. No activar pagos, piloto ni OTA. |
| Rollback de aplicación | Puente / cualquier etapa SQL | Retorno seguro para POST; recepción antigua no depende de tarifas públicas. Mantener bloqueo de deployments antiguos. |

La guarda final conserva el mecanismo previo de autorización de backend **exclusivo de preview y destino testing**; sus tests comprueban el rechazo de producción. No se alteró esa lógica. Tampoco se incorporó el mecanismo B de candidato separado ni su SQL fuera de `supabase/migrations`.

**Cambiar el alias no bloquea necesariamente las URL inmutables o aliases alternativos de deployments antiguos.** El puente es viable como código; la suficiencia de la barrera operativa es un gate todavía no comprobado en Vercel. Inventariar y proteger esas URL con una barrera efectiva que cubra la ruta también para clientes sin navegador. Si no se puede acreditar, NO GO. Ocultar la WEB, CORS, GET/OPTIONS o ausencia de variable no sustituyen ese requisito. Drenar también HTTP y transacciones ya iniciadas; no dar por drenado solo por esperar un tiempo arbitrario.

El puente no agrega indisponibilidad de recepción por cambios de código. DDL puede esperar locks: coordinar un límite de espera y detener ante contención, sin matar sesiones a ciegas. Mantener recepción disponible; coordinar únicamente la quietud necesaria de escritores para una captura/rollback coherente. Las comprobaciones locales de actualización y el diff no son una certificación end-to-end de una sesión autenticada real de recepción.

## Publicación futura, pasos y dependencias

Estos pasos son instrucciones revisables para una ventana autorizada; **no se ejecutaron**.

1. Coordinador confirma identidad `uwvwxrjmbmpxvmjfltvr`, deployment/alias servido, permisos R2/R3/contingencia, responsables y criterio STOP. Renovar estado de la cola de builds e Ignored Build Step, sin modificar secretos. Mantener OTA maintenance, armado vacío, sincronizaciones/pagos off y sin escritores automatizados concurrentes.
2. Preparar artefacto del puente a partir del SHA indicado, respetando lockfile idéntico al de la base; revisar su diff de dos archivos. Publicarlo primero por el procedimiento autorizado. Conservar artefacto/ID del puente para rollback; este SHA no contiene la automatización nueva de PR #19, porque parte exactamente del código que ya estaba productivo.
3. Acreditar que todo ingreso público a la ruta ejecuta el cierre o queda bloqueado, incluyendo URLs antiguas/alternativas, y que no hay solicitudes antiguas en vuelo. Esta tarea tiene prohibidos POST remotos: la acreditación activa del rechazo queda para una autorización independiente del coordinador; no inventar un resultado ni usar una reserva real como prueba. Si no hay evidencia suficiente, detener antes de SQL.
4. Recibir de **AndusChile Infraestructura y Respaldos** la evidencia restaurable del proyecto correcto, con ensayo y metadata según LB-COORD-11. No se repitió ni se implementó un respaldo paralelo. Ese paquete debe permitir recuperar el preestado de funciones de 12 argumentos, funciones administrativas si existían, owner/ACL/RLS/default grants, tablas/filas de tarifas si existían, historial de migraciones y secuencias. Comparar preestado vivo con las precondiciones del ensayo: una firma antigua restringida, ausencia o estado reconciliado de objetos nuevos. Si difiere, NO GO y ajustar el rollback al estado realmente capturado.
5. Aplicar exclusivamente los cuatro archivos siguientes, respetando sus transacciones, uno a uno; abortar la secuencia ante error. No `db push` indiscriminado, no renombrar versiones ni reparar historial a ciegas. Registrar versión productiva efectivamente asignada y huella por separado.

| Orden | Archivo bajo `supabase/migrations/` | Versión conocida en testing (NO usar como identidad productiva) |
|---|---|---|
| 1 | `20261216120000_lb_tar_01_tarifas_publicas.sql` | `20261216202509` |
| 2 | `20261216130000_lb_tar_01_web67a_total_price.sql` | `20261216202611` |
| 3 | `20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql` | `20261216224223` |
| 4 | `20261216220000_web67a_fase5d_5e_tarifa_congelada.sql` | `20261216224333` |

6. Verificar por lecturas: [verify-after.sql](docs/lb-release-04/verify-after.sql), más comparación con preestado de reservas/huéspedes/secuencias y funciones ajenas, usando canal privado para datos sensibles. Resultado esperado: una firma de 13, EXECUTE solo owner/service_role, search_path fijo, cuatro tarifas 108000/108000/148000/188000 CLP, RLS sin políticas públicas, candado por tipo en creación y ambas administrativas. No invocar funciones mutadoras, cron ni creación pública para verificar. Verificar historial de versiones aplicado.
7. Publicar el candidato final desde `release/lb-release-04-panel` (runtime idéntico a `14cea0c`, conserva PR #19), en un paso separado. Confirmar build/deployment/alias y guarda cerrada en el artefacto/configuración realmente servidos. Validar health, availability, lectura de tarifas y LB-CAL-03 sin crear/editar reservas reales ni repetir la suite consolidada. No retirar protección de URLs antiguas mientras puedan escribir. No activar comercialmente reservas ni mecanismos de testing en producción.

## Rollback comprobado y límites

**Aplicación:** promover el artefacto del puente, no el histórico `1ecca80`. Este puente se probó compilado y su ruta no tiene dependencias SQL; funciona para el cierre con cualquiera de las cinco etapas del esquema. Renovar el ID de deployment futuro al publicarlo. Retornar a `1ecca80` solo sería admisible manteniendo una barrera externa equivalente; por sí solo reintroduce la exposición anterior. No usar force/reset de master ni fusionar B como contingencia.

**SQL parcial después de 4:** con el puente efectivo, restaurar la firma de 12 capturada inmediatamente antes de 4, retirando primero la de 13 dentro de la misma transacción y restaurando owner/ACL exactos. Evitar coexistencia ambigua de 12 y 13 con defaults. Para volver además antes de 3, restaurar las definiciones/ACL administrativas capturadas antes de 3. El ensayo comparó el esquema completo posterior al rollback 4+3 con el de etapa 2: idéntico.

**SQL total:** restaurar la función pública exacta previa a migración 1 y las administrativas previas si existían; después retirar funciones nuevas y tablas dependientes, sin CASCADE. Solo retirar tablas si realmente eran nuevas y se ha acreditado que no elimina datos posteriores legítimos; si hubo cambios de tarifas/historial, preservarlos y preparar compensación revisable antes de eliminar. El ensayo usó el rollback versionado de migración 1 únicamente tras restaurar el preestado de la función pública y comprobar que los objetos eran nuevos en su base sintética. Comparó esquema completo y reservas/huéspedes/habitaciones/secuencias con el preestado: idénticos.

**Reversión del conjunto completo 4→3→2→1 — procedimiento vigente (LB-COORD-25, 2026-12-24):** en producción el ACL previo de `hostal_public_create_request` es `{postgres=X/postgres}`: `service_role` no tiene EXECUTE hoy. Las migraciones 2 y 4 se lo conceden y los rollbacks individuales lo vuelven a conceder. Orden obligatorio:

0. **Antes de la migración 1:** capturar en vivo y conservar `pg_get_functiondef` y `proacl` de la firma de 12 argumentos.
1. Rollback de la 4 (bloque final comentado de `20261216220000`).
2. Rollback de la 3 (bloque final comentado de `20261216210000`).
3. Rollback de la 2 (`supabase/rollback/20261216130000_lb_tar_01_web67a_rollback.sql`).
4. Rollback de la 1 (`supabase/rollback/20261216120000_lb_tar_01_rollback.sql`), con la salvedad sobre tarifas/historial posteriores indicada arriba.
5. Ejecutar la definición capturada en el paso 0. El rollback versionado de la 2 es equivalente en lógica, pero omite un comentario de dos líneas y usa LF donde producción tiene CRLF.
6. Ejecutar [la corrección de ACL](docs/lb-release-04/rollback_full_correccion_ACL_service_role.sql) y verificar `proacl = {postgres=X/postgres}`.

La corrección se usa **solo** en esta reversión completa. No ejecutarla en la publicación normal ni en un rollback parcial (4, 4→3 o 4→3→2): quitaría a `service_role` un permiso que esas etapas requieren. No está en `supabase/migrations` ni la referencia ningún script, código o workflow.

**Ejecución manual en SQL Editor:** usar [docs/lb-release-04/produccion/](docs/lb-release-04/produccion/), archivos `00` a `06` en orden. Los `01`–`04` contienen el cuerpo exacto de cada migración, con guardas de orden y preestado dentro de la misma transacción. `99_ROLLBACK_COMPLETO_solo_emergencia.sql` reúne los pasos 1 a 6 en una sola transacción, desde cualquier etapa, y es la vía preferente para la reversión completa. Se detiene si hubo cambios de tarifas posteriores.

Evidencia (PostgreSQL 17.12 local, 2026-12-24): [19 comprobaciones con `AND-BACKUP-LB-02` descifrado y restaurado](docs/lb-release-04/coord25-respaldo-real-pg17.log) (3.823 filas en 25 tablas, idénticas al respaldo; 30 claves foráneas revalidadas), [19 sobre el esquema productivo con filas ficticias](docs/lb-release-04/coord25-esquema-real-pg17.log) y [26 del arnés sintético](docs/lb-release-04/coord25-arnes-pg17.log).

Límites: `AND-BACKUP-LB-02` no contiene claves foráneas ni otras restricciones, ni el último valor de las secuencias. La estructura se tomó del esquema del respaldo `bd02` del 2026-12-21 y las secuencias se ajustaron al ID máximo. Roles de Supabase simulados; sin usuarios de Auth, PostgREST, archivos de Storage, Realtime ni Vault. No es una restauración integral de Supabase.

**Fallo a mitad de aplicación:** cada archivo tiene BEGIN/COMMIT; comprobar si su transacción terminó y registrar la última etapa realmente completada antes de decidir. Después de 1 o 2 se puede mantener el puente y reintentar una vez resuelto el problema, o restaurar la función pública pre-1 y retirar únicamente los objetos nuevos con las condiciones anteriores. Después de 3 se restauran también las administrativas pre-3. No retirar tarifas dejando una función que aún las necesite, ni borrar registros de migración a ciegas.

Los bloques comentados/versionados de rollback son referencias de código, **no reemplazan DDL/ACL vivos**. Restaurar propietario y permisos a partir de la captura real, no ampliar EXECUTE para PUBLIC/anon/authenticated. El ensayo usa el owner/ACL del fixture restringido, no presume conocer los de producción. Mantener la guarda y verificar después firma, owner/ACL, RLS, preestado, disponibilidad y recepción. Conservar el historial aplicado y registrar la reversión conforme al procedimiento del coordinador.

No restaurar una snapshot global sobre reservas posteriores legítimas, no borrar por patrón, no resetear secuencias, no tocar #373 ni otra reserva real. Un rollback de código no deshace SQL ni datos. El respaldo/restauración del proyecto real sigue como dependencia externa; aquí se comprobó el mecanismo de reversión sobre PostgreSQL sintético.

## Clasificación de los diez errores TypeScript

Mismos seis archivos y blobs que `14cea0c`; los duplicados del formulario ya existen también en `1ecca80`. No se hizo una refactorización ni se relajó TypeScript. `ignoreBuildErrors: true` era configuración previa, no una solución agregada.

| # | Ubicación | Clasificación y efecto |
|---|---|---|
| 1–2 | `scripts/execute-corrections.ts:82,96`, TS2339 | Relación Supabase inferida como array, usada como objeto (`nombre`). Script de corrección fuera del runtime: puede producir comprobaciones equivocadas si se ejecuta. No ejecutado, no forma parte de publicación ni migraciones. |
| 3 | `src/app/api/reports/meal-services/export/route.ts:106`, TS2322 | Alineación vertical ExcelJS `center` en lugar del valor admitido `middle`. Riesgo funcional de formato/exportación de reporte de comidas; no guarda comercial ni escritura de reservas. No se declara inocuo para ese reporte. |
| 4 | `src/components/menus/MenuPriceManager.tsx:157`, TS2322 | Estado inferido demasiado estrecho por `"almuerzo" as const`; selector también usa cena. Defecto de tipado, no evidencia de bloqueo runtime del selector; fuera del contrato WEB-67A/recepción de reservas. |
| 5 | `src/components/menus/WhatsappPreviewModal.tsx:24`, TS2503 | Namespace JSX global no disponible con tipos React instalados. Anotación borrada al compilar; no efecto de seguridad ni de persistencia identificado. |
| 6–8 | `src/components/reservations/ReservationFormModal.tsx:743–745`, TS1117 | Tres claves duplicadas (`company_name_snapshot`, `billing_type`, `discount_type_snapshot`). **Están directamente en el payload de recepción**, pero las expresiones repetidas son idénticas: prevalece el mismo valor. No se identificó alteración de reservas causada por esos duplicados. Build previo aprobado; no se editaron. |
| 9–10 | `src/lib/data/payments.ts:199,227`, TS2322 | `method: 'pendiente'` no pertenece a PaymentMethod. **Riesgo funcional directo heredado en reservas EXTERNAL**, no simple ruido de tipado: el helper se invoca después de persistir la reserva y envía ese valor a BD; si BD lo rechaza, la ruta puede responder 500 tras haber guardado la reserva. También afecta interpretación de pagos si BD lo admite. No se comprobó el constraint vivo ni se afirma fallo productivo observado. |

Ninguno modifica o salta directamente la guarda comercial, permisos, tarifa aceptada o mecanismo B. **Sí hay riesgos funcionales heredados**: reporte Excel y, especialmente, pagos de derivaciones externas. Se conserva la aprobación previa en su alcance, sin extenderla a garantías de esos caminos. No cambiar `pendiente` por otro método arbitrario: alteraría semántica financiera y excedería esta transición. La nueva solución no activa ni depende de esos pagos; recepción EXTERNAL requiere resolución o aceptación explícita del riesgo heredado por su responsable antes de darle un GO funcional global.

## Condiciones GO / NO GO

**GO local para revisión:** puente implementado/compilado/probado, candidato consolidado intacto, cuatro migraciones y rollback sintético comprobados, evidencia y SHA disponibles. LB-TAR-01, LB-CAL-03, WEB-67A y PR #19 se conservan íntegros en el candidato final; B y su mecanismo de testing permanecen aislados.

**GO de ejecución futuro solo si se cumplen conjuntamente:** autorizaciones de publicación/SQL/contingencia; proyecto y preestado renovados; respaldo restaurable validado por Infraestructura; artefacto del puente disponible; cierre de todos los ingresos antiguos y drenaje acreditados; rollback ajustado al DDL/ACL real; control de escritores/locks; verificación posterior de lectura; guarda final cerrada, OTA maintenance/armado vacío y pagos off. No se concede GO global al camino EXTERNAL sin tratar su riesgo heredado.

**NO GO:** falta cualquiera de esas evidencias; deployment antiguo aún accesible para crear; activación `true` en candidato final; preestado diferente al reconciliado; fallo de migración/verificación; necesidad de restaurar eliminando escrituras legítimas; B incluido en SQL o release productivo. Mantener el puente y escalar al coordinador, sin continuar con la siguiente etapa.

**No ejecutado:** push, merge remoto, despliegue, lectura/intervención productiva, migración remota, POST remoto, cambios de secretos, reservas reales, sincronizaciones OTA ni nuevo respaldo productivo. La sesión termina antes de producción.

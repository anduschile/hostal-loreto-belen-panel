# INT-64D1 / INT-64D — informe consolidado

13-dic-2026, America/Santiago. Continuación de INT-64D, sin reiniciar etapas anteriores.

**Los cuatro defectos están corregidos y verificados; la migración corregida está aplicada exclusivamente en testing.** La validación gestionada H01, sesión, permisos, PostgREST e interfaz está aprobada en los casos descritos. Las URLs personales ya fueron guardadas por José y los seis Booking superaron las pruebas individuales y conjuntas de INT-64D. **INT-64E no queda aprobado para activación comercial o intervención productiva.** Persisten la clasificación inicial manual de UID sin identidad acreditada y las limitaciones Airbnb.

Este informe sustituye el dictamen de detención de `INT64D_controles_focalizados.md`; aquel documento conserva la evidencia de los defectos originales. No se presentan las reproducciones anteriores como pruebas de aceptación de la corrección.

## 1. Correcciones implementadas

Se conservan el motor LB37B, parser, exportador ICS, SSRF, permisos y componentes existentes. Cambios acotados en la migración y rollback INT-64C; mensaje de incidencia y error de dependencia en la interfaz/API. No se reconstruyó el módulo.

| Defecto | Corrección |
|---|---|
| Independiente modificado deja de exportarse | El mismo calendario/UID previamente confirmado conserva `independent` y las fechas actuales; `event_changed` exige revisión informativa sin suspender propagación. Ampliaciones, reducciones y cambios con conflictos no crean vínculos automáticos. |
| Vínculo histórico excluye reservas | Al invalidarse el vínculo se limpia su referencia operativa; el ID anterior queda en auditoría. El exportador solo usa vínculos `linked`, presentes y coincidentes en habitación, fechas y estado administrativo confirmado/check-in. Un vínculo desaparecido con `external_cancelled` no suprime por sí solo la exportación administrativa al origen. |
| Raíz con dependientes puede volverse copia | La acción se rechaza con `RAIZ_CON_COPIAS_DEPENDIENTES` si existe una referencia dependiente. Se mantiene la prohibición de copiar hacia una copia. Guardas, candados y CAS actúan en la misma transacción; no se aplanan identidades automáticamente. La API explica que primero deben resolverse las dependencias. |
| Rollback rematerializa fechas antiguas | Reconstruye habitación, fechas, noches y estado desde calendario/evento vigentes; recupera bloque técnico borrado y conserva los desaparecidos pendientes. Verifica fuente técnica acreditada; ante una relación incompatible aborta, sin escribir reservas administrativas. Conserva auditoría y reinstalación. |

Continuidad de un vínculo invalidado: se añadió `propagation_confirmed`, inicialmente `false`. Solo una decisión explícita `independent` o `link` acredita esa raíz. Si luego requiere revisión, su bloqueo conocido puede seguir propagándose conservadoramente; una coincidencia ambigua nunca se convierte por ello en vínculo. `copy` y `release` apagan la marca; reabrir una copia no la acredita como raíz. Esto evita corregir el vínculo histórico a costa de perder cobertura del intervalo externo conocido. El checkout continúa siendo exclusivo.

Cancelación: el independiente confirmado conserva la regla LB35 de tres feeds vacíos; una desaparición en feed no vacío se procesa por el motor existente. Cancela solo su bloqueo técnico; las copias confirmadas no prolongan la ocupación del origen. Un desconocido desaparecido retiene protección interna hasta decisión humana. Ningún fallo de red libera ocupación.

## 2. Evidencias de cierre y regresiones

Se ejecutaron primero las 12 verificaciones originales contra la propuesta sin corregir: reprodujeron los fallos documentados. Después se adaptó el arnés a aserciones de aceptación y se añadieron regresiones directamente relacionadas.

| Ejecución | Resultado | Alcance |
|---|---:|---|
| `tests/db/run-int64d-review.mjs` | 30 aprobadas | PostgreSQL 17.12 local descartable; continuidad/ampliación/reducción/cancelación, conflicto sin autofusión, vínculo/auditoría, dependencias en ambos órdenes y carrera real, rollback, recuperación, retención, reinstalación. |
| `tests/db/run-int64c.mjs` reutilizado | 53 aprobadas | Componentes SQL afectados, permisos, datos administrativos, CAS, feed/revisión concurrentes, estadísticas y reversión. Se actualizó únicamente la expectativa de continuidad del independiente y su cancelación. |
| Rutas iCal + guard + permisos RPC | 37 aprobadas | Rutas afectadas y cierres por bandera/migración, actor desde sesión, autorización y registro de huéspedes. |
| `tests/int64c-ui.mjs` | 10 aprobadas | Componente real con API/sesión ficticias, como regresión local de interfaz. |
| `tests/int64d1-managed.mjs` | 63 aprobadas | Testing gestionado, feeds reales H01, Auth real de perfiles ficticios, navegador → API → PostgREST → tablas, conciliación, modificaciones, cancelaciones y concurrencia. |
| Seis Booking, individual/conjunto | 35 aprobadas | Feeds reales, cobertura interna por UID/fechas, idempotencia, exportación al origen, presupuesto y frescura. |
| Comprobación final de interfaz gestionada | 21 aprobadas | Botones reales por perfil, privacidad en DOM/campos, auditoría no accesible directamente con JWT, rechazo SQL de actor housekeeping, registro real de huéspedes y visibilidad H02–H06. |

Evidencias concretas:

- Independiente: exportación al otro canal **1 → 1**, con fechas nuevas y aviso. Ampliación/reducción exportan únicamente intervalo actual; un conflicto conserva dos identidades sin autofusión ni alteración de fila administrativa.
- Vínculo invalidado: `linked_reservation_id=NULL`; nuevas fechas administrativas exportables al canal origen; intervalo externo conocido sigue protegido hacia el otro canal. El ID anterior se conserva en `hostal_ical_review_log.details`.
- Dependencias: rechazo conserva resolución, versiones y auditoría, sin bloques adicionales. Se probaron ambos órdenes de IDs y una carrera entre crear dependiente y convertir raíz: una sola operación compatible, cero cadenas de copias. Tras resolver explícitamente la dependiente, la reclasificación válida funciona.
- Rollback: evento vigente **2027-01-02 → 2027-01-06** se rematerializa con esas fechas y cuatro noches, aunque el bloque cancelado tuviera **2026-12-23 → 2026-12-27** y otra habitación ficticia. Recupera bloque borrado, conserva desaparecido pendiente, huella administrativa y auditoría. Rechaza calendarios activos; reversión repetida y reinstalación pasan.
- En gestionado, una acción de dos solicitudes concurrentes retorna 200 y la otra 409 por CAS; la raíz con dependientes devuelve 409 con explicación segura. No se imprimieron tokens, URLs privadas ni contenidos de feeds.

No se ejecutó la suite histórica completa del PANEL. Los clusters locales se detuvieron al terminar. ESLint de los componentes cambiados y `git diff --check` correctos.

## 3. Instalación y compilación reproducibles

Se añadieron **solo las dos entradas faltantes** `@emnapi/core` y `@emnapi/runtime` 1.11.3 al lockfile. Ninguna dependencia ya registrada cambió de versión; `package.json` mantiene sus versiones declaradas. El diff del lockfile es de 23 líneas añadidas.

- Node 22.22.3; npm 10.9.8.
- `npm ci --no-audit --no-fund` terminó correctamente en `/tmp/int64d1-repro`, carpeta inicialmente sin `node_modules`, y después en la copia de trabajo autorizada: 580 paquetes en cada instalación.
- Next instalado ahora **16.5.0**, coincidente con el lockfile. La instalación anterior 16.5.1 queda sustituida en la copia INT64 por `npm ci`; no se tocaron las copias históricas.
- `npm run build` terminó correctamente en la copia temporal de fuentes sin `.env`, credenciales, `.git` ni artefactos anteriores. Se usó `LB_ICAL_SYNC=0`, URL de testing y claves ficticias sin privilegios para satisfacer la configuración requerida durante evaluación de módulos. Un primer intento sin esas variables falló por configuración ausente; el intento configurado compiló y generó 23 páginas estáticas. No hubo deploy ni prueba de conexión comercial.
- La configuración preexistente `typescript.ignoreBuildErrors=true` permanece intacta. El build exitoso **no equivale a TypeScript limpio**. `tsc --noEmit --incremental false` sigue detectando los mismos diez errores históricos, sin errores en archivos de INT-64C/D1. No impiden este build porque la comprobación está omitida por la configuración existente.

Los diez diagnósticos siguen en `execute-corrections` (2), exportación de comidas (1), `MenuPriceManager` (1), `WhatsappPreviewModal` (1), `ReservationFormModal` (3) y `payments` (2). No se corrigieron aquí. Si se exige una compilación con verificación estricta antes de publicar, proponer aparte: normalizar el resultado de la relación `nombre`, corregir el valor vertical de Excel, el tipo de comida/JSX, eliminar claves repetidas conservando semántica y aclarar el tipo de método de pago. Cada ajuste requiere su validación focalizada independiente; no desactivar más controles ni actualizar paquetes indiscriminadamente.

## 4. Migración y aislamiento gestionados

- Directorio `/home/joseu/hostal-app-int64`; rama `feature/int64-integracion-canales`; HEAD base `dd40e39b2f85cabb7eb5b8ba0add6da8dd7f3205`. Cambios intencionales sin commit; no se declara worktree limpio.
- Proyecto acreditado por MCP: **anduschile-testing**, `fswcpfscdanufxqlubut`, cuenta Primary, `ACTIVE_HEALTHY`, PostgreSQL 17.12.0.002. No se accedió a producción para esta aplicación.
- Preestado completo de las seis funciones relevantes, ACL, columnas y triggers, junto con conteos/huella sin datos personales: `INT64D1_preestado_testing.json`. Las definiciones no incluyen URLs de los calendarios ni claves.
- Antes de aplicar: cero calendarios activos; sin extensiones `pg_cron`/`pg_net`, sin secretos locales de cron/correo; bandera local apagada y servidor local detenido. Reversión y regresiones locales aprobadas.
- Se aplicó **únicamente** el SQL corregido `20261213194921_int64c_ical_reconciliation.sql` mediante `apply_migration`, nombre `int64c_ical_reconciliation`. Supabase registró versión **20261214010726** (marca UTC generada por el servicio; fecha local aún 13-dic). No se reaplicaron migraciones anteriores. La correspondencia se registra por nombre y SHA; no ejecutar un `db push` general para intentar igualar marcas temporales.
- SHA-256 SQL aplicado: `05168ffe97fe5b7f68f3d7c7fce7730db8f35ab7f47c375c0e3e964614bd32a8`.
- SHA-256 rollback verificado: `d995eda30a6ad493d73bbdd534dff2c42ebb055e10e1936f9752682d77dd4619`.
- Se habilitó después únicamente el proceso local de testing para las pruebas manuales. Cron sigue sin configurar; final de pruebas: todos los calendarios inactivos.

## 5. Validación efectiva de sesión, permisos, PostgREST e interfaz

Se reutilizaron los tres perfiles ficticios existentes `@prueba.invalid`. Se verificó que sus IDs y correos coinciden con Auth antes de generar sesiones temporales mediante `generateLink` + `verifyOtp`. No se enviaron correos, no se crearon usuarios ni se cambiaron contraseñas/roles; no se usó ni alteró la sesión personal de José. Las sesiones de prueba se cerraron con alcance local al terminar.

- Superadmin consulta y decide; recepción consulta pero recibe 403 al decidir; housekeeping recibe 403 al consultar; sin sesión 401.
- Sus JWT no pueden ejecutar directamente las RPC privilegiadas. SQL también rechaza actor housekeeping aunque el transporte use service_role. Los helpers internos, trigger y motor LB37B preservado no tienen EXECUTE para service_role, anon ni authenticated.
- Auditoría con RLS y sin lectura directa para perfiles JWT; su historial resumido llega por la ruta autorizada. La RPC pública de solicitudes conserva definición y permisos cerrados; no se reabrió.
- La interfaz real confirma un vínculo sobre reserva sintética, muestra canal, fechas, incidencias e historial con actor/fecha. Sin errores JavaScript. Recepción carece de botones de decisión y de tokens de exportación. Importaciones privadas no aparecen en texto ni valores de campos; la exportación completa sigue siendo visible solo al superadmin por diseño, para su configuración personal. No se capturaron pantallas con esos enlaces.
- El endpoint real de registro de huéspedes excluye fuentes técnicas iCal.
- PANEL preparado en **http://localhost:3064/panel/calendarios-externos**, Next 16.5.0, loopback. Revisión visual personal pendiente de José, adicional a las pruebas de navegador realizadas.

## 6. H01 y conservación de datos

Booking H01 mantiene **4 eventos / 13 noches**: 28-dic–1-ene, 3–7-ene, 19–22-ene y 8–10-feb. Reimportación: cero altas y cuatro sin cambios. Una clasificación explícita en testing acredita esas cuatro raíces; exportador por PostgREST: Booking 0, Airbnb 4 / 13 noches. Esto acredita el contenido emitido por PANEL, **no la lectura ni cobertura efectiva en plataformas comerciales**, que no recibieron enlaces de testing.

El fallo de red simulado conservó íntegros los cuatro bloqueos y la lectura real posterior se recuperó. Airbnb H01 conservó configuración; lectura válida sin altas, manteniéndose la limitación previa del marcador de indisponibilidad y ausencia de reserva nativa acreditada.

Las pruebas sintéticas usaron habitación **264**, código con prefijo `INT64D1-`, y calendarios sin URL. Sus reservas son ficticias, sin huésped ni importe; modificaciones administrativas expresas se limitaron a esa habitación. Se probaron vínculo, rechazo, copias, modificaciones, cancelación, liberación y CAS. Al cierre todas sus reservas quedaron canceladas, habitación archivada y calendarios inactivos. Se conserva auditoría.

Las **29 reservas anteriores** conservan huella SQL `097b6bb1f82a8d1a635c8010c7d09380`; cuatro reservas piloto intactas en número. Comparación adicional de filas JSON ordenadas antes/después: SHA-256 `d82bae409b83832a67d01d18f103ba60a1fe52244dd8fdd0d3d261cabc7c1ce6`, idéntica para las 29. Tabla de huéspedes idéntica por huella; no se crearon pagos, facturas ni huéspedes. Los datos sintéticos no aportan ingreso y quedaron cancelados.

El servicio real de estadísticas cuenta H01 como una habitación ocupada el 28-dic, sin incrementar ocupación por duplicados de la misma habitación. El denominador de habitaciones de testing cambia por los fixtures y nuevas habitaciones: antes de H02–H06 devolvió 12 e incluye el fixture archivado. Es comportamiento existente del conteo; no se cambió el algoritmo ni se presenta un porcentaje de testing como indicador productivo.

## 7. Seis Booking: pruebas completas después del ingreso personal

José confirmó que guardó personalmente las cinco URLs. Se comprobó que los seis enlaces de Booking son distintos y que sus calendarios estaban inactivos antes de comenzar. No se imprimieron ni copiaron los enlaces a estos entregables.

`tests/int64d1-six-booking.mjs`: **35 comprobaciones aprobadas**. Cada calendario se activó temporalmente en testing, se importó y se compararon en memoria UID y fechas contra una segunda lectura independiente del feed; se verificó cada bloqueo técnico con habitación y fechas exactas, sin huésped ni importe. Después se ejecutó el conjunto de seis mediante `syncMany`, sin cron.

| Habitación | ID testing | Booking | Eventos importables | Noches-evento | Pendientes | Importación individual |
|---|---:|---:|---:|---:|---:|---:|
| INT64B-H01 | 263 | H01 acreditado previamente | 4 | 13 | 0 | 1.153 ms |
| INT64D-H02 Cuádruple | 266 | 199450906 | 0 | 0 | 0 | 909 ms |
| INT64D-H03 Triple | 269 | 199450908 | 0 | 0 | 0 | 937 ms |
| INT64D-H04 Doble | 268 | 199450901 | 2 | 7 | 2 | 1.239 ms |
| INT64D-H05 Doble | 267 | 199450909 | 0 | 0 | 0 | 940 ms |
| INT64D-H06 Triple | 265 | 199450907 | 1 | 9 | 1 | 908 ms |

Resultado conjunto: **6/6 `ok`, 5.858 ms de presupuesto 50.000 ms**, cero altas nuevas, cero actualizaciones y siete sin cambios. Cero conflictos, errores acumulados o advertencias del parser. Máxima antigüedad de la última lectura exitosa al comprobar: cinco segundos. Siete eventos importables / 29 noches-evento entre habitaciones distintas; no se interpreta el cero de un feed como prueba de que el anuncio no tiene reservas fuera de lo exportado.

Todos los bloqueos Booking están excluidos de su propia exportación de canal; no se devuelve un bloqueo al origen. H01 conserva su salida acreditada de cuatro eventos/trece noches al calendario Airbnb de testing. No se añadieron calendarios Airbnb a H02–H06 ni se conectó ningún enlace a las plataformas comerciales.

Los **tres eventos nuevos** H04/H06 se mantienen `pending`, con bloqueos internos y sin clasificación automática de identidad. No se fingió acreditar origen nativo por el solo hecho de leer Booking ni se fusionaron coincidencias. Su eventual propagación a otro canal requiere revisión explícita o un criterio de origen nativo previamente acreditado. Esta limitación queda en el dictamen comercial, no oculta por el estado técnico `ok`.

Al cierre **todos los calendarios están inactivos**. La bandera local permanece habilitada solo para la interfaz de testing; no hay cron. Resultados estructurados sin secretos en `/tmp/int64d1-six-result.json` y registro `/tmp/int64d1-six.log`.

## 8. Riesgos residuales y condición para INT-64E

1. UID nuevo sin identidad acreditada sigue requiriendo clasificación inicial. Ausencia de candidatos o pertenencia a un feed no demuestra origen nativo: puede ser retorno con UID transformado. Puede haber protección interna sin propagación comercial inicial. No se habilita exportación indiscriminada de pendientes. Se necesita acreditar un criterio específico y verificable de origen nativo, o resolver explícitamente cada caso ambiguo; no prometer automatización comercial integral mientras persista este límite.
2. Los seis Booking ya pasaron individualmente y en conjunto. Quedan tres identidades iniciales pendientes en H04/H06; la prueba de fallo de red H01 preservó bloqueos y las regresiones locales cubren el aislamiento de errores/presupuesto. No activar cron ni interpretar esta medición como garantía permanente de latencia de proveedores.
3. Falta acreditar reserva nativa Airbnb y su comportamiento real de UID/retorno; no generar reservas reales ni cambiar anuncio para forzarla.
4. iCal depende del sondeo de cada plataforma y tiene latencia: exportación correcta y `ok` no prueban cobertura comercial instantánea. No se conectaron feeds de testing a canales reales.
5. Instalación/build reproducibles logrados, pero TypeScript estricto sigue con diez errores históricos y el build usa su omisión preexistente. Resolver su tratamiento mediante trabajo separado antes de considerar una publicación bajo control estricto.

Para continuar INT-64E: resolver las tres clasificaciones pendientes y la política de clasificación comercial y límites Airbnb, revisar personalmente la interfaz, confirmar plan operativo/reversión y coherencia código/esquema/historial. Cualquier paso productivo requiere autorización independiente; este informe no lo autoriza.

## 9. Reversión actualizada

Se probó **localmente**, no se revirtió el testing gestionado ya validado. Reversión funcional conservadora: retira trigger/RPC de revisión y restaura motor LB37B y exportador LB35; conserva columnas, marca de propagación, vínculos y auditoría. No es restauración completa del esquema ni del historial de migraciones.

Precondiciones externas obligatorias:

1. Apagar `LB_ICAL_SYNC` en todos los procesos y reiniciarlos; impedir nuevas importaciones, exportaciones, decisiones y activaciones. Drenar solicitudes/transacciones en curso. El SQL no puede verificar una variable de entorno ni demostrar ese drenaje.
2. Confirmar que no hay cron/invocadores. Si existieran, detenerlos requiere la autorización correspondiente; en INT-64D1 no se modificó cron.
3. Desactivar calendarios, registrar cero activos y respaldar definiciones/permisos/huellas/auditoría. Ejecutar solo el rollback autorizado, en transacción. La barrera de tabla evita activaciones concurrentes dentro de la reversión y el SQL rechaza calendarios activos; lock timeout aborta ante contención. No sustituye el drenaje previo.
4. Validar habitación, fechas y noches vigentes de cada bloque recuperado, retención conservadora de pendientes desaparecidos, auditoría e integridad administrativa. Puede reaparecer ocupación técnica duplicada al volver al modelo antiguo; revisar antes de cualquier habilitación.
5. **Mantener integración desactivada después del rollback.** El exportador antiguo no acredita prevención de ciclos y el código nuevo falla cerrado sin `review_ready`. Antes de reinstalar, reconciliar explícitamente código, versión registrada y esquema; no aplicar todo el directorio de migraciones. Reinstalación corregida probada localmente; efectuar sincronización controlada y revisión antes de reactivar.

## 10. Dictamen y archivos

**INT-64D1: cuatro defectos cerrados; instalación y build reproducibles; migración y piloto gestionado aprobados con las limitaciones explícitas. INT-64D: pruebas gestionadas y seis Booking completados; tres identidades nuevas quedan pendientes de revisión antes de su propagación comercial. INT-64E productivo: NO APTO todavía.**

Archivos principales: migración y rollback INT-64C corregidos; `src/app/api/ical/review/route.ts`; mensaje en `IcalClient.tsx`; lockfile reparado; arnés focalizado actualizado; regresiones SQL existentes ajustadas; nuevos `tests/int64d1-managed.mjs` y `tests/int64d1-six-booking.mjs`; preestado y este informe. Los entregables INT-64C anteriores se preservan y señalan este dictamen posterior.

Registros locales sin secretos: `/tmp/int64d1-before.log`, `int64d1-after.log`, `int64d1-db.log`, `int64d1-routes.log`, `int64d1-ui.log`, `int64d1-ui-final.log`, `int64d1-ci.log`, `int64d1-ci-worktree.log`, `int64d1-build.log`, `int64d1-tsc.log`, `int64d1-managed.log` y `int64d1-managed-result.json`, `int64d1-six.log` y `int64d1-six-result.json`.

Sin modificaciones productivas, Booking/Airbnb, WEB, reservas reales, cron ni copias históricas. Sin commit, push, PR, merge ni deploy. No se guardaron credenciales, sesiones ni URLs privadas en estos entregables.

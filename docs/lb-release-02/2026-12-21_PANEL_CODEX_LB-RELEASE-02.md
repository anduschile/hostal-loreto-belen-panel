# ENTREGA — LB-RELEASE-02: consolidación PANEL y conectividad directa

## 1. Metadatos y dictamen

- Fecha: **2026-12-21, America/Santiago**. Agente: Codex WSL.
- Estado inicial: asignada, preparación local autorizada. Estado final: **implementación local completada; detenido antes de publicación/intervención productiva**.
- **APTO para revisión local:** consolidación A sin conflictos y mecanismo B implementado, probado y separado de A.
- **NO APTO para publicación/migración productiva ni para emitir la capacidad o ejecutar POST remoto:** faltan autorizaciones, respaldo restaurable del proyecto correcto, reconciliación de compatibilidad y acuerdo/ventana WEB. No se pretende completar esas intervenciones con este permiso.

Leídos el protocolo multiagente, plantilla de entrega, los cinco documentos centrales y las cuatro entregas indicadas. La de Claude se encontró en la ruta aportada por José: `/mnt/d/2026/Paginas Webs 2026/loretobelen-web/loretobelen-web-67a/docs/2026-12-20_WEB_CLAUDE_WEB67A_CONECTIVIDAD_DIRECTA.md`, leída sin modificarla. Durante el cierre se detectó la actualización central **LB-COORD-11** de Antigravity, con la réplica de ese informe y nuevas condiciones de respaldos; se releían esos cambios y su entrega. **Codex no editó ninguno de los cinco documentos centrales.** Sus hashes cambiaron por esa actualización externa; no se afirma que permanecieran iguales durante toda la sesión.

## 2. Referencias verificadas y worktrees

`git fetch origin master panel-testing-webintegracion` de solo lectura confirmó:

| Referencia | SHA observado |
|---|---|
| `origin/master` | `0b3dba795b34713b85105051e3a58244c67b4638` |
| `origin/panel-testing-webintegracion` y rama local testing | `c68ca3349690e7e684c3212aba800c44ebbc2517` |
| Rama local `master` (atrasada, intacta) | `dd40e39b2f85cabb7eb5b8ba0add6da8dd7f3205` |
| Worktree principal / feature INT64 (intacto, con pendientes preexistentes) | `52946b5adca38782a6ab667ad5c68f259caad567` |
| Watchdog local conservado | `237b1790433b1e3ceb181d499abf0f06c53bae71` (implementación `b4459e5` + documentación) |

| Candidato | Rama / worktree | Commits locales |
|---|---|---|
| **A: consolidación revisable** | `release/lb-release-02-panel` / `/home/joseu/hostal-app-lb-release-02-panel` | Merge `10fc25d` sobre master remoto; documentación `6a5d39e`; HEAD `14cea0c93f1934cb264cc3a4c2f9e0c540518989` |
| **B: excepción exclusiva testing** | `testing/lb-release02-direct` / `/home/joseu/hostal-app-lb-release-02-direct` | Base consolidada `10fc25d`; implementación `44c8ab1878d7200e82063ae84304e7e8577797ab`; esta entrega/ajuste de contrato se versionan después en un commit documental |

No se movió master local/remoto, no hubo push, PR ni deployment. No se recogieron pendientes de worktrees ajenos. A y B carecen de upstream de publicación. El watchdog no está incorporado en A/B: se mantienen íntegros los cuatro archivos ya fusionados de PR #19, y el candidato nuevo del watchdog continúa en su rama independiente.

## 3. Objetivo A — consolidación y migraciones

Merge controlado `--no-ff --no-commit` desde el worktree nuevo y commit local tras comprobar **4/4 blobs PR #19 idénticos** a master y **54/54 blobs del delta testing idénticos** a c68ca33. Conserva LB-TAR-01, LB-CAL-03, WEB-67A y sus evidencias. No hubo conflictos ni resoluciones manuales que alteraran producto. Prueba estructural registrada en `docs/lb-release-02/consolidation.json` de A.

Se verificó en **PostgreSQL testing** (`fswcpfscdanufxqlubut`) el historial efectivamente aplicado usando el perfil privado existente `lb_web67a_testing`, TLS verify-full, sesiones `BEGIN READ ONLY`/`ROLLBACK`, sin abrir pgpass ni imprimir credenciales. Correspondencia exacta de orden:

| Archivo versionado bajo supabase/migrations | Versión aplicada en testing | Función |
|---|---|---|
| `20261216120000_lb_tar_01_tarifas_publicas.sql` | `20261216202509` | Tablas/tarifas y administración |
| `20261216130000_lb_tar_01_web67a_total_price.sql` | `20261216202611` | Precio real en creación pública |
| `20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql` | `20261216224223` | Candado administrativo por tipo |
| `20261216220000_web67a_fase5d_5e_tarifa_congelada.sql` | `20261216224333` | Tarifa aceptada/congelada, firma única de 13 parámetros |

Archivo 2 e historial coinciden byte a byte. En 1/3/4 difieren comentarios de línea completa/líneas vacías; el resto del texto coincide exactamente. Se conservan huellas completas y resultado de ambas comparaciones en `migrations-testing.json`: no se oculta la diferencia de bytes ni se confunde nombre de archivo con versión instalada. No renombrar retroactivamente ni ejecutar todo `db push`.

Lectura focalizada del estado actual confirma firma única de creación con 13 parámetros, comprobación TARIFA_NO_ACEPTADA, candados en creación/administración, execute solo service_role y cuatro tarifas CLP vigentes 108000/108000/148000/188000. Evidencia `testing-functions.json`. No se consultaron datos personales ni se ejecutaron esas funciones para comprobarlas.

El plan completo de aplicación, respaldo/verificación, compatibilidad, barrera y rollback está en **`/home/joseu/hostal-app-lb-release-02-panel/docs/lb-release-02/release-plan.md`**. Requiere respaldo consistente e íntegro de `uwvwxrjmbmpxvmjfltvr`, catálogo y ensayo de restauración aislado, DDL/ACL anteriores, preestado de datos/secuencias/dependencias y coordinación con **AndusChile — Infraestructura y Respaldos / BD-04**. El antecedente `khryuvmashcqwsuhhsdd` y los respaldos testing no acreditan ese proyecto productivo; relación entre instancias pendiente según DEC-015/LB-COORD-11. No se generó ni se verificó un respaldo productivo en esta tarea.

**Hallazgo bloqueante de compatibilidad:** la ruta versionada del deployment servido `1ecca80` **no evalúa** `PUBLIC_API_RESERVATION_REQUESTS_ENABLED`. Una variable ausente no prueba guarda 503 en ese deployment. Además, su llamador público omite `p_accepted_nightly_rate_clp`: tras la migración 4 puede resolver a la firma nueva con default null, pero será rechazado con TARIFA_NO_ACEPTADA. Por eso no se puede declarar seguro el orden R2→R3 basándose solo en esa variable, ni considerar `promote` del deployment anterior como rollback completo. Es revisión estática del SHA acreditado, no prueba de exposición productiva en vivo. Se detiene toda publicación hasta reconciliar este hallazgo con el coordinador y autorizar una barrera efectiva/solución compatible.

El rollback propuesto detiene nuevos escritores mediante barrera efectiva, preserva maintenance y armado vacío, permite volver al deployment respaldado con las limitaciones anteriores y, si corresponde, restaura DDL/ACL previos en orden inverso de dependencias. Nunca restaura masivamente datos con escrituras posteriores legítimas, borra por patrones ni resetea secuencias. DDL/snapshot de otra instancia no son válidos. Cada acción y contingencia requiere permiso específico.

## 4. Objetivo B — autorización directa de un solo uso

**Archivos nuevos/modificados:** `src/lib/public-api/directTest.ts`, `src/app/api/testing/direct-authorization/route.ts`, ruta existente `src/app/api/public/reservation-requests/route.ts`, `src/lib/public-api/turnstile.ts`; SQL exclusiva `docs/lb-release-02/testing-only-direct-authorization.sql`, dos archivos de pruebas y contrato/evidencias de B.

- Emisión privada servidor con sesión de superadmin activo y mismo origen PANEL; nunca emisión pública desde WEB. Capacidad opaca aleatoria de 256 bits; solo hashes persistidos. No usa ni expone el secreto antiguo de backend.
- TTL decidido por PostgreSQL, 1–300 segundos. Slot único, sin renovación/reset por API, incluso tras consumir/expirar. Rechaza emisión si la idempotencia ya existe en reservas.
- Binding a todos los campos/valores originales del formulario y a UUID v4 de idempotencia; solo se ignora orden de claves JSON. Excluye el desafío Turnstile efímero. Identidad sintética obligatoria con prefijo PRUEBA LB-RELEASE-02 y dominio example.invalid.
- UPDATE condicional atómico para consumir, confirmado antes de Turnstile/reserva. Solo un consumidor concurrente obtiene autorización. No hay reutilización después del consumo ni retries. Fallo posterior quema el permiso; se garantiza como máximo un intento admitido, no éxito obligatorio. JSON/esquema/binding inválidos no autorizan ni consumen el grant; no habilitan otro formulario. Esto se precisa en el contrato respecto a la propuesta inicial de Claude.
- Guardia comercial permanece cerrada. Excepción falla cerrada si faltan Preview, rama exacta `testing/lb-release02-direct`, host PANEL testing y proyecto Supabase testing, correos false/off, OTA off, secreto Turnstile y ausencia de la credencial antigua. Producción y otros hosts/proyectos no pueden usarla, aunque se copie accidentalmente su interruptor.
- Cabecera única adicional **`X-LB-Direct-Test`**. CORS del ensayo solo permite origen WEB exacto de bba93b7, Content-Type y esa cabecera, POST/OPTIONS, sin credenciales cross-origin, cache-age 0. No modifica CORS global ni abre la cabecera antigua. El OPTIONS con Content-Type del 20-dic se reutiliza como historia: el preflight nuevo solo está probado localmente.
- El flujo normal de Turnstile se conserva y esta excepción exige además hostname de respuesta igual al **WEB testing**, donde se renderiza el widget. Dummy/otro hostname no bastan. Clave pública dedicada en WEB y secreto correspondiente solo en PANEL, pendientes de configuración/publicación autorizadas; sin tocar Cloudflare productivo.
- No hay secreto en bundles/URLs/documentación/logs: solo código servidor importa la emisión/verificación; la capacidad futura debe llegar privadamente al operador y mantenerse transitoriamente en memoria del navegador/cabecera. No VITE/NEXT_PUBLIC/storage, HAR, trazas ni volcado de headers. No se emitieron capacidades reales; las pruebas usan fixtures públicos locales.

La SQL B está deliberadamente **fuera de supabase/migrations** y fuera de A. Su instalación exige verificar la identidad real del destino y establecer un sentinel testing. Sus funciones SECURITY DEFINER con search_path vacío se otorgan solo a service_role; tabla RLS sin acceso directo ni borrado/reset de slot por ese rol. La protección depende también de no instalarla/apuntar la conexión fuera de testing; no constituye permiso de aplicación remota.

**Contrato para Claude WEB:** `docs/lb-release-02/contract-web.md` en B, replicado como **`2026-12-21_PANEL_CODEX_LB-RELEASE-02_CONTRATO_WEB.md`** en Entregas_agentes. Precisa transporte, payload congelado, idempotencia, presupuesto, cierre y diferencias respecto a su propuesta (opaco en vez de HMAC, cinco minutos y cabecera). Aclara que el hostname de la clave Turnstile es WEB, no PANEL. No se afirma ratificación de Claude: revisión/confirmación pendiente. No se modificó WEB ni se repitieron sus 345 pruebas.

## 5. Pruebas y evidencia

| Verificación ejecutada | Resultado / alcance |
|---|---|
| Igualdad estructural del merge A | PASS, 4 archivos OTA y 54 delta testing |
| Migraciones/funciones/tarifas testing, solo lectura | PASS focalizado; registros/ACL/firmas/SQL activo concordantes |
| `npm run build -- --webpack` en A | Compilación local y build final PASS con URL example.invalid y claves ficticias no funcionales; sin variables/credenciales heredadas del shell. Primer intento sin entorno falló al inicializar Supabase; se conserva ese log y el de la corrección de entorno. |
| TypeScript A y B | Los mismos **10 errores preexistentes** acreditados en continuidad 16-dic; **0 nuevos** tras corregir una anotación del test nuevo. Logs finales idénticos. No se declara typecheck limpio; ignoreBuildErrors ya existía. |
| `node --import tsx --experimental-test-module-mocks --test tests/lb-release02-direct.test.ts tests/public-api-reservation-requests-gate.test.ts tests/public-api-turnstile.test.ts` | **37/37 PASS**: 12 nuevos + 25 regresiones justificadas por cambiar guarda/ruta/Turnstile; no son la suite histórica OTA. Sin transporte remoto. |
| SQL B sobre PostgreSQL real local | **6/6 grupos PASS**: singleton/segunda emisión, binding incorrecto, dos sesiones concurrentes con un único ganador/replay, ACL, expiración de reloj, TTL/idempotencia previa. |
| ESLint archivos nuevos TS y test B | PASS, 0 errores |
| `git diff --check` | PASS en ambos candidatos |

PostgreSQL local 16.16 se extrajo de un paquete Ubuntu a `/tmp/lb-release02-postgres` **sin instalación de servicio global**, con socket privado y sin escuchar TCP. La prueba `tests/lb-release02-postgres.py` rechaza destinos remotos; usó tablas mínimas/roles/fixtures desechables y fue apagado al terminar. No se migró Supabase testing para probar B. Los logs/resultados están versionados en `docs/lb-release-02/evidence/` de B; los de consolidación/build/TypeScript están en el directorio homónimo de A. La prueba SQL no es un ensayo de restauración ni del motor completo de reservas.

No repetidos: 61 casos OTA, 11 watchdog, 6D/6F/6G remotos, auditorías generales, pruebas WEB acreditadas y OPTIONS remoto histórico. No se probó desafío Cloudflare real ni navegador remoto: requieren futura ventana autorizada.

## 6. Objetivo C, dependencias y punto de detención

Watchdog `237b179` conservado limpio en `/home/joseu/hostal-app-int64-watchdog`, sin cambios ni nuevas ejecuciones. No se modificaron controles remotos OTA; maintenance/armado vacío siguen como estado acreditado de continuidad, no como lectura administrativa renovada aquí. No se creó Environment, secretos ni D/E, ni se activaron calendarios. Los límites de avisos nativos Actions y recepción automática del watchdog siguen pendientes.

Autorizaciones/dependencias requeridas antes de continuar:

1. **A/productivo:** reconciliar ausencia de guarda en código antiguo y contrato SQL/rollback; aclarar inventario de instancias con infraestructura; generar/verificar respaldo restaurable del proyecto correcto; aprobar por separado barrera, migraciones, publicación y contingencia. El comando Vercel restaurado permite producción: un merge no es inerte por sí mismo.
2. **B/testing:** confirmar contrato con Claude, aprobar publicación exclusivamente Preview y SQL testing separada, configurar Turnstile dedicado/interruptor, verificar alias/SHA/proyecto/preestado y congelación de escritores. Publicar no emite ni autoriza la solicitud.
3. **Prueba real posterior:** permiso específico para emitir una única capacidad y un único POST sintético, José disponible para desafío real, plan de limpieza exacta y revocación/cierre. Ante respuesta ambigua, inspeccionar persistencia antes de otra decisión; no retry/segunda emisión automática.
4. **OTA:** alerta restringida real y exclusión de avisos Actions pendientes; autorizaciones D y E continúan no otorgadas. Ninguna decisión A/B las sustituye.

**Detenido antes de publicar o intervenir producción.** Cero push, deploy remoto, migraciones remotas, tokens reales, POST remotos, alertas, pagos o sincronizaciones. No se modificaron reservas, #373, datos ajenos, configuraciones productivas ni los cinco documentos centrales. El hallazgo de compatibilidad se entrega al coordinador; no se intenta corregir producción con este alcance.

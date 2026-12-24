# WEB-67A Fase 6B — preparación de ejecución controlada

Preparación local del PANEL en `panel-testing-webintegracion`. **No autoriza publicación,
configuración de secretos, POST remoto ni escrituras SQL.** La guarda comercial
`PUBLIC_API_RESERVATION_REQUESTS_ENABLED` sigue ausente/cerrada en todos los entornos.
No se necesita migración para el campo `reservation_id`.

## Transporte backend y CLI

`scripts/web67a/backend-transport.mjs` se ejecuta exclusivamente en Node. Sin argumentos
solo informa que está preparado; no lee el secreto ni hace red. El opt-in futuro
`--execute-testing` recibe **una** solicitud JSON sintética por stdin. El token de autorización
se obtiene exclusivamente de `process.env.LB_WEB67A_TEST_AUTH_TOKEN`, inyectado por un gestor
protegido en el proceso servidor/CLI. No escribir su valor en comandos, archivos del repositorio,
documentación, `.env` descargados, navegador, variables VITE/NEXT_PUBLIC, HAR, trazas o logs.
No pasar el secreto como argumento de CLI ni incluirlo en el JSON de entrada.

El destino fijo es exactamente:
`https://reservaslb-testing.anduschile.com/api/public/reservation-requests`, método POST.
No existe opción de host alternativo. Se rechazan otros hosts, puertos explícitos, credenciales
URL, query, fragmentos, rutas y métodos, y toda redirección. No se reenvían cabeceras del navegador,
cookies, IP artificial ni Authorization. Se conserva Turnstile en el cuerpo; no se omite su
verificación. El proceso añade `x-lb-test-auth` únicamente en su fetch externo.

Cada instancia admite cuatro intentos como máximo, incluidos reintentos y rechazos de PANEL,
sin reintento automático; cuerpo máximo 8.000 bytes, respuesta 16.000 bytes y timeout 30 s.
Este límite es conservador para UTF-8 respecto al límite de caracteres del endpoint.
El presupuesto **no es global entre procesos**: el operador debe impedir workers paralelos,
retries automáticos y nuevas instancias para eludir el lote autorizado o los límites de PANEL.
El CLI reduce la salida a status, ID e importes/código de error; el módulo Node devuelve
adicionalmente código de reserva, fechas, tipo y hold sanitizados para las aserciones/UI.
Nunca devuelve cabeceras remotas ni errores crudos. Si una respuesta refleja el token de
autorización o el de Turnstile, se rechaza completa. Un error del transporte deja resultado
transaccional **incierto**: consultar persistencia antes de reintentar o limpiar.

Conservar un manifiesto privado de corrida con número original de caso, idempotency key,
marcador, IDs verificados, SHA/deployment, timestamps e importes. No guardar cuerpos completos.
El CLI es un ejecutor, no un verificador automático de persistencia ni de toda la matriz.
Un 201 normal requiere ID y precios válidos contrastados con BD. El señuelo honeypot mantiene
su contrato sin ID; el transporte no inventa valores ni convierte un 201 incompleto en éxito.

## Contrato propuesto al responsable WEB para Playwright

La integración se prepara aquí; no se modifica el worktree WEB ni se envían mensajes a terceros.
El responsable WEB debe consumir este módulo **desde su proceso externo de pruebas Node**,
por una ruta local acordada fuera del bundle WEB. Ejemplo estructural para la futura ventana:

```js
// Solo dentro del test Node. execute:true únicamente tras autorización operacional.
const forward = createBackendTransport({ execute: true });
const handler = createPlaywrightHandler(forward);
const context = await browser.newContext({ serviceWorkers: 'block' });
await context.route('**/api/public/reservation-requests**', handler);
// Registrar antes de abrir la página. Sin extraHTTPHeaders con auth, evaluate ni initScript.
```

Las funciones se exportan desde `scripts/web67a/backend-transport.mjs`. No instalar Playwright
en PANEL: WEB conserva sus fixtures y configuración. Usar un worker y cero retries del test.
Desactivar trace, HAR, video de datos sensibles, debug HTTP, captura de cuerpos y volcado de env;
no utilizar `route.fetch`/`request` Playwright con auth, pues pueden incorporarlo a trazas.
El navegador solo recibe `route.fulfill` con JSON permitido; una cabecera test-auth originada
en navegador o un destino indebido aborta el caso. No existe listener/proxy público.
WEB debe añadir su barrera general de destinos productivos para las demás rutas, conservando
la lista vigente de orígenes de lectura y recursos Turnstile; este handler solo cubre el endpoint
de solicitudes. No ampliar CORS para admitir `x-lb-test-auth`.

Para caso 9 usar una instancia/handler con `{ authorize: false }`, sin abrir la guarda.
Para caso 3, tras comprobar la primera escritura en BD, el test puede descartar **la respuesta**
antes de fulfill; reintentar con igual clave/payload y Turnstile nuevo. No simular una caída
antes del envío y afirmar que se probó recuperación de una escritura confirmada.

**Clasificación de evidencia:** UI + backend real mediante transporte intervenido. No acredita
el transporte directo navegador–PANEL, sus preflights, CORS efectivo ni sus cabeceras/IP. La IP
que PANEL observa será la del runner; todos los casos comparten los límites correspondientes.
La compatibilidad con Playwright real queda pendiente de integración WEB; las pruebas locales
de este módulo usan un objeto route simulado. [Referencia Playwright](https://playwright.dev/docs/network).

## Reutilización de la matriz vigente

Referencia única: `docs/informe-web67a-fase5a.md`, matriz original 1–11 del worktree WEB-67A,
y sección B de `2026-12-19_PANEL_CODEX_WEB67A_FASE6A.md`. No reemplazar esa matriz ni repetir
sus evidencias históricas. Registrar cada variante bajo su número existente:

- **1:** `reservation_id`, code, hold futuro de 48 h, `pending`, `source=web`, noches y monto
  persistidos. Adjuntar vencimiento: preferir un hold sintético ya vencido de la corrida o una
  ventana de espera autorizada. Cualquier fixture que adelante solo SU vencimiento requiere
  permiso explícito por ID y no acredita el paso natural de 48 h. Verificar que deja de bloquear
  inventario; no asumir borrado automático ni renovación del hold por un reintento idempotente.
- **2/3:** doble clic, pérdida de respuesta posterior a commit, igual clave/payload y una fila;
  mismos ID/código/hold/precios. Añadir reintento después de cambiar la tarifa: devuelve R0
  persistida, no R1. Cambiar la tarifa aceptada en una prueba unitaria solo prueba proyección
  del RPC; la ejecución integrada conserva idéntico payload original.
- **4:** 201 señuelo, sin reserva/huésped/hold/correo. No exigir reservation_id ficticio.
- **5:** Turnstile siempre ejecutado; token fresco por intento. El par testing que siempre
  aprueba no demuestra rechazo por expiración/reuso. Falta ventana negativa controlada autorizada;
  no cambiar configuración para inducirla ahora.
- **6:** mantener no_disponible y variantes de cambio/retiro de tarifa, dos solicitudes,
  misma clave y última habitación, con pruebas psql descritas abajo. rate_changed sin detalle
  conserva fixture/intervención identificada: el SQL normal no lo genera naturalmente.
- **7/8:** reutilizar pruebas ya acreditadas. Un error desconocido para UI se inyecta en WEB
  como fixture explícito; el transporte rechaza errores desconocidos y no filtra mensajes crudos.
- **9:** sin autorización temporal, 503 servicio_deshabilitado; nunca abrir la guarda comercial.
- **10/11:** escritorio/móvil y consola/aislamiento requieren Playwright real en WEB, no CLI.

## Dos conexiones psql simultáneas

**Mecanismo requerido, aún no configurado ni conectado:** libpq service privado
`lb_web67a_testing`, fuera de repositorios y documentación. Un operador autorizado obtiene
desde Dashboard **del proyecto `fswcpfscdanufxqlubut`** los datos de conexión, sin compartirlos
por chat. Debe provisionarlos localmente mediante canal/gestor de secretos aprobado:
service file privado (sin password), passfile privado 0600 y CA de confianza local para
`sslmode=verify-full`. No es el token API ni la service-role HTTP: psql requiere credencial
de base de datos y permisos de ejecución/observación aprobados.

Antes de conectar, revisar localmente la entrada exacta de servicio, host, usuario, puerto,
dbname, CA y permisos sin imprimir contraseñas. Rechazar opciones/hostaddr alternativos,
listas multi-host, fallback, proxies ambiguos y overrides PG* no revisados. Preferir conexión
directa `db.fswcpfscdanufxqlubut.supabase.co:5432`. Si WSL solo dispone de IPv4, usar el
**session pooler** exacto copiado del Dashboard, puerto 5432, usuario vinculado al ref testing
(`postgres.fswcpfscdanufxqlubut` o rol autorizado con ese sufijo). No deducir región/cluster,
no usar pooler transaction/6543. Si falla verify-full o faltan permisos, detener sin reducir TLS,
crear roles, instalar extensiones, cambiar configuración PostgreSQL ni otorgar permisos ahora.
[Conexiones Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres),
[servicios libpq](https://www.postgresql.org/docs/16/libpq-pgservice.html),
[TLS libpq](https://www.postgresql.org/docs/16/libpq-ssl.html).

La entrada privada puede referenciar su passfile y sslrootcert por rutas locales; no se crea
ni se incluye un ejemplo de cadena con contraseña. El ref de destino debe comprobarse antes
de usar los SQL: `current_database()` o IP por sí solos no identifican el proyecto. Los archivos
SQL son fragmentos revisables, **no validan el host ni constituyen autorización de ejecución**.

Una vez autorizado, desde este worktree, abrir dos terminales WSL con procesos psql distintos:

```bash
# A (dejar abierta mientras se opera B)
PSQL_HISTORY=/dev/null psql 'service=lb_web67a_testing sslmode=verify-full application_name=LB67A_6B_A connect_timeout=10' -X -w -v ON_ERROR_STOP=1
# B (otra terminal, no ejecutar A y luego B secuencialmente)
PSQL_HISTORY=/dev/null psql 'service=lb_web67a_testing sslmode=verify-full application_name=LB67A_6B_B connect_timeout=10' -X -w -v ON_ERROR_STOP=1
```

Estos comandos no llevan contraseña; `-w` falla cerrado si no existe credencial local disponible.
No usar `-f session.sql`, porque al salir el proceso perdería la transacción. Las variables psql
solo contienen datos sintéticos aprobados: room_type, rate_next, actor, marker en A;
check_in, check_out, room_type, full_name, email, marker, client_ref, idem, accepted_rate en B;
aid/bid en A son los PIDs recién capturados. Preparar variables antes de BEGIN. No incluir secretos.

Secuencia mínima para cambio tarifario contra congelamiento:

1. Capturar preestado R0, disponibilidad, cupos y ausencia del marcador. Preparar R1=R0+1000
   en un único tipo autorizado. En ambas terminales `\i scripts/web67a/psql/session.sql`:
   PIDs distintos, READ COMMITTED; timeouts de lock 20 s, statement 30 s, idle 60 s.
2. A: `\i scripts/web67a/psql/rate-change.sql`. Mantiene tarifa R1 sin commit y candado por tipo.
3. B: `\i scripts/web67a/psql/request.sql` con accepted_rate=R0. Debe quedar esperando.
4. A, antes de 20 s: `\i scripts/web67a/psql/observe.sql`. Acreditar B en Lock/advisory,
   A dentro de pg_blocking_pids(B) y claves advisory coincidentes granted=true/false.
   Capturar PIDs/timestamps/claves; nunca texto completo de consultas ni conexiones.
5. Solo tras esa evidencia A hace COMMIT; B termina RATE_CHANGED con R1 y cero nuevas filas.
   En B: ROLLBACK TO SAVEPOINT request_attempt; ROLLBACK. Registrar SQLSTATE/DETAIL sanitizados.
6. A restaura R0 mediante función administrativa en una transacción nueva y motivo de
   restauración aprobado; COMMIT. Comprobar R0 y ausencia de filas sintéticas del intento.

Si no se observa bloqueo, el resultado es **NO ACREDITADO**. Si A revierte en vez de confirmar,
B podrá crear con R0: no es la variante RATE_CHANGED. Ante timeout/deadlock no repetir a ciegas;
cancelar solo el comando propio, ROLLBACK ambas sesiones y revisar. Los tiempos límite exigen
operación coordinada; no usar sleeps como evidencia ni alterar configuraciones del servidor.

Variantes de Fase 6A con las mismas dos sesiones: retiro de tarifa sin commit y posterior
TARIFA_PUBLICA_NO_CONFIGURADA; orden inverso (reserva conserva candados, administración espera);
dos solicitudes con misma clave (B espera a A y recupera idéntico ID); última habitación con
claves distintas solo si ya existe intervalo autorizado con una habitación libre (segundo
NO_DISPONIBLE). Los intentos exitosos con commit necesitan limpieza y verificación de una sola
fila/huésped. Los fragmentos no automatizan esas variantes ni su limpieza; usar el SQL revisado
de Fase 6A. Ni Promise.all sobre REST ni consultas MCP sucesivas acreditan esta concurrencia.

## Condiciones previas y cierre de la futura ventana

1. Autorización nueva y explícita para publicación **solo Preview/rama testing**, configuración
   efímera del token, lista de POST y escrituras sintéticas/commits, cambios/retiro/restauración
   de una tarifa, eventual fixture de hold, limpieza y retirada efectiva de deployments portadores.
2. Fijar SHA revisado y verificar alias/deployment Preview, rama y URL HTTPS Supabase testing
   canónica; credencial service-role correspondiente sin exponerla. Guarda comercial cerrada
   en todos los entornos, correos desactivados y LB_ICAL_SYNC=0; no cambiar OTA/calendarios.
   Si una guarda iCal existente impide el caso, detener, no omitirla ni activar sincronización.
3. Token solo scope `preview` + `panel-testing-webintegracion`, nunca scope compartido/production;
   inyección protegida en Node externo. Publicar el nuevo SHA en testing y comprobar bundle/logs
   sin mostrar valores; registrar todos los deployments que reciban el token. Retener retorno
   tokenless. No basta cambiar una variable para actualizar un deployment existente.
4. Acceso DB y lectura acotada de funciones/FKs vigentes; fechas/tipo disponibles, preestado y
   manifiesto sintético `LB67A-<fecha-Chile>-6B-<sufijo>` con claves de hasta 64 caracteres,
   emails únicos example.invalid y máximo cuatro intentos por lote. Respetar límites vigentes:
   5/IP-hash/hora, 3/email/día y 15 pendientes globales; no falsificar IP ni manipular inventario.
5. Integración WEB revisada, trazas/HAR/debug desactivados, destino productivo bloqueado,
   deployment WEB verificado independientemente, fixtures diferenciados de respuestas reales.
6. Limpieza: preferir rollback donde corresponda. Tras commit, previsualizar IDs exactos,
   source=web, clave/marcador y huésped/email de esta corrida, excluir #373, revisar FKs/triggers;
   DELETE por lista cerrada en transacción con RETURNING/conteos, primero reserva y después
   huésped creado por corrida solo si no tiene referencias. Ante relación inesperada, rollback
   y reporte de residuos. Sin cascadas, LIKE amplio, resets de secuencias ni borrado de auditoría.
7. Restaurar R0 por función administrativa con motivo y conservar historial. Verificar cero
   holds/reservas/huéspedes sintéticos residuales y flags cerrados. Retirar secreto del scope,
   destruir copia del runner, devolver alias al tokenless y revocar acceso a **todos** los
   deployments efímeros que lo contienen, con autorización/lista exacta. Retirar variable/alias
   solamente no revoca sus URLs. Cierre negativo autorizado posterior y evidencia sanitizada.

Detener ante destino/SHA/configuración inesperados, secreto expuesto, duplicado/sobreventa,
precio o ID incorrecto, guarda abierta, efecto externo, bloqueo no identificado o fallo de
restauración/limpieza. Un rollback no evita saltos de secuencia: no resetearlas.

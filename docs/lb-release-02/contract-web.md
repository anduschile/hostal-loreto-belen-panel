# PANEL → Claude WEB — contrato LB-RELEASE-02 / v1

21-dic-2026. Entrega compartida para revisión, sin autorización de emisión/POST/publicación.
Leída sin modificar la propuesta de Claude en:
`/mnt/d/2026/Paginas Webs 2026/loretobelen-web/loretobelen-web-67a/docs/2026-12-20_WEB_CLAUDE_WEB67A_CONECTIVIDAD_DIRECTA.md`.
Antigravity incorporó posteriormente ese informe al control compartido en `LB-COORD-11`; PANEL no lo duplica ni cambia el worktree WEB. El contrato HMAC/cabecera de esa entrega sigue siendo una propuesta: esta variante debe ser confirmada por Claude/coordinador antes de ejecutarse.

## Acuerdo técnico propuesto por PANEL

- Servidor PANEL emite y verifica una credencial opaca aleatoria de 256 bits; no se añade una clave HMAC permanente. La base guarda solo su hash y el del formulario. El registro necesario para uso único permite esta variante respecto a la propuesta HMAC de Claude.
- Vigencia decidida por el reloj PostgreSQL, de 1 a **300 segundos** (máximo cinco minutos, frente a los 15–30 minutos sugeridos). Un único slot en testing; segunda emisión denegada incluso si la primera expiró o fue consumida. No hay renovación/reset por API. No hay emisión anónima para visitantes WEB.
- Emisión privada: `POST /api/testing/direct-authorization` en el host PANEL testing, con sesión válida de superadmin activo y `Origin` del propio PANEL. Cuerpo `{request: <formulario exacto sin turnstile_token>, ttl_seconds: 300}`. Respuesta privada no-store: campos `authorization`, `expires_at`. Ningún valor de credencial aparece en este contrato. No se llama todavía al endpoint remoto.
- El operador entrega la capacidad por un canal privado al proceso de la prueba; en WEB se conserva solo en memoria durante la petición manual. No `VITE_*`, bundles, URL/query/hash, storage, clipboard persistido, HAR/trazas, capturas ni consola que imprima el valor. No copiarla a chat, entregas, issues o repositorios. Es una capacidad transitoria visible para el navegador autorizado que la envía, no una clave servidor incrustada en el cliente.
- Envío directo manual desde el contexto de la WEB publicada, sin interceptación/reenvío Node: `POST https://reservaslb-testing.anduschile.com/api/public/reservation-requests`, `Content-Type: application/json` y **`X-LB-Direct-Test`** con la capacidad. `credentials: 'omit'`, `cache: 'no-store'`, `redirect: 'error'`. Sin `X-LB-Test-Auth` ni secretos antiguos de backend. No exige cambio en el motor WEB si se usa un ejecutor manual privado; Claude debe confirmar el contrato antes de ejecutarlo.
- Origen único: `https://loretobelen-web-git-feature-w-df61e8-joseurraira-9244s-projects.vercel.app`, referido a WEB `bba93b760932b7e1ceb0cbbfc58404d046d142bb`. Si cambia el origen, revisar código/contrato, no ampliar a patrones ni comodines. La rama PANEL exclusiva es `testing/lb-release02-direct`, independiente de `panel-testing-webintegracion` y del release A.
- CORS de este ensayo permite exclusivamente ese origen, métodos POST/OPTIONS y `Content-Type, X-LB-Direct-Test`; max-age 0, sin Allow-Credentials. Las respuestas de otros orígenes no incluyen permiso CORS. El OPTIONS del 20-dic, sin esta cabecera, sigue siendo evidencia histórica; no acredita el preflight nuevo. La nueva variante solo se probó localmente.

## Formulario congelado y presupuesto

El servidor exige el esquema público existente. Deben pactarse **antes de emitir** fechas, habitación/tipo, adultos/niños, nombre sintético, correo sintético, tarifa aceptada, notas/teléfono y presencia de campos opcionales. Nombre comienza por `PRUEBA LB-RELEASE-02`; correo cumple `lb-release02…@example.invalid`; idempotency_key obligatoria, UUID v4 minúscula, nueva y no usada por reservas existentes. La RPC de emisión también verifica su ausencia en reservas.

El digest incluye todos los campos y valores originales del formulario (también `website` si WEB lo envía) y la idempotencia; únicamente el orden de claves JSON es irrelevante. Espacios/case/ausente frente a cadena vacía sí importan. WEB debe conservar el mismo objeto congelado, no reconstruirlo normalizando o añadiendo campos después de emitir. Se añaden solo `turnstile_token` y la cabecera transitoria al enviar.

`turnstile_token` se excluye deliberadamente del digest: es efímero y lo emite Cloudflare, no el operador PANEL. El servidor valida normalmente esquema, Turnstile, clientRef, disponibilidad, candados y tarifa persistida. El digest no sustituye esas validaciones.

El consumo válido se hace mediante un único UPDATE condicional en una transacción PostgreSQL confirmada independiente, **antes de Turnstile y de crear la reserva**. Dos consumidores concurrentes: solo uno obtiene true. Después de consumir no hay replay, ni siquiera con la misma idempotency_key. Un fallo posterior/timeout NO devuelve la autorización al estado utilizable. Esto limita a un intento admitido, **no garantiza una reserva exitosa**. Un formulario inválido o un binding que no coincide se rechaza sin autorizar la operación y sin consumir el grant; este continúa vinculado al formulario exacto hasta expirar. Es una precisión respecto a la propuesta de consumir ante cualquier intento inválido: no permite autorizar otro formulario ni dos ejecuciones.

Presupuesto futuro: **una sola solicitud sintética directa**; no reintentos automáticos, doble click, recarga/reenvío idempotente, POST negativos remotos ni una segunda emisión. Ante incertidumbre, detener y leer persistencia por la clave pactada antes de decidir otra autorización. La prueba 6G ya acreditó idempotencia tras recarga; no se repite aquí.

## Turnstile real: precisión para Claude/José

La sitekey dedicada debe autorizar el hostname **WEB** donde se renderiza el widget, es decir el alias WEB exacto anterior; el informe de Claude menciona el dominio PANEL testing para ese par y eso debe corregirse en la preparación, sin tocar su informe original. PANEL ejecuta Siteverify con el secreto correspondiente solo en servidor. Para esta excepción, además de success se exige que Cloudflare devuelva el hostname WEB exacto: un dummy que aprueba universalmente no basta.

Se reutiliza la opción WEB `VITE_TURNSTILE_SITEKEY` dedicada a preview-testing preparada por Claude. Su publicación/configuración y el secreto correspondiente en PANEL testing requieren permisos posteriores; la clave productiva permanece intacta. No se ejecutó Siteverify real. Ningún secreto viaja al bundle; la sitekey es pública por diseño, distinta del secreto verificador. Si la clave dedicada exige un nuevo build WEB, la afirmación de la propuesta de que no hace falta un nuevo deployment solo aplica al transporte de la capacidad, no a esa configuración de build.

## Dependencias antes de ejecutar

1. Revisión/confirmación del contrato por Claude WEB y coordinación del único formulario, idempotencia y ventana con José. No se declara respuesta de Claude recibida.
2. Autorización específica para publicar B solo Preview, aplicar su SQL **solo testing**, configurar su interruptor exclusivo y los pares de Turnstile. Mantener `PUBLIC_API_RESERVATION_REQUESTS_ENABLED` ausente/cerrada, `LB_WEB67A_TEST_AUTH_TOKEN` ausente, correos false/off y `LB_ICAL_SYNC=0`.
3. La SQL B está fuera de `supabase/migrations`; exige un sentinel de destino y comprobación humana previa de la conexión real. No se instala en producción ni forma parte de las cuatro migraciones del release A. Backup testing/preestado y procedimiento de limpieza exacta necesarios antes de cualquier alta real.
4. Renovar alias/deployment/SHA de ambos lados, proyecto testing y congelación de escritores; garantizar que el host PANEL ejecuta realmente B y que no existe invocador alternativo autorizado. No basta un alias histórico.
5. Autorización nueva de emisión y un POST, José disponible para el desafío real, sin HAR ni impresión de secretos; registrar solo estados/horas/ID sintético/código/resultado CORS. La autorización de 6G está agotada.
6. Cierre: deshabilitar la excepción, mantener guarda general cerrada, preservar el slot consumido para impedir reemisión accidental; limpiar solamente los IDs propios tras verificar dependencias y restaurar alias/configuración tokenless autorizados. Retirar los deployments/configuraciones temporales que correspondan, sin afectar producción ni trabajo ajeno. Si falla/expira, no renovar la capacidad sin nuevo permiso.

El código falla cerrado ante ausencia o discrepancia de Preview, rama exacta, host PANEL, Supabase testing, correos/OTA off, secreto Turnstile y guarda comercial cerrada. No depende solo de Origin/CORS: el secreto opaco y el estado transaccional del servidor son la autorización. No se publicó/configuró/emitió ninguna capacidad real ni se efectuó POST remoto en esta tarea.

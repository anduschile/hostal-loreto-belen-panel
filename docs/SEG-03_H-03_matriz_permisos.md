# SEG-03 / H-03 — Autorización por roles (IMPLEMENTADA en rama, pendiente de validación en Preview)

Rama `fix/seg-03-autorizacion-roles`, base 0548670. Roles reales (código y BD): `superadmin`, `recepcion`, `housekeeping`.
BD (solo lectura, 03/12/2026): `hostal_users.role` es `text` sin CHECK; 2 superadmin y 2 recepción activos, **0 housekeeping**. El rol efectivo sale **siempre** de `hostal_users` (servidor); nunca del cuerpo, parámetros, cookies o navegador.

## Mecanismo (fuente única de verdad)
| Pieza | Archivo | Función |
|---|---|---|
| Matriz | `src/lib/auth/permissions.ts` | `PERMISSIONS` (permiso → roles), `can()` (deniega por defecto), `PAGE_PERMISSIONS` (página → permiso), `ROLE_HOME` |
| API | `src/lib/auth/server.ts` | `requirePermission(permiso)`: 401 sin sesión; 403 sin fila activa, rol desconocido o sin permiso. Va **primero** en cada handler |
| Páginas | `src/lib/auth/page.ts` | `requirePagePermission(ruta)`: sin sesión/inactivo/rol desconocido → `/login`; sin permiso → inicio del rol |
| Menú | `components/layout/Sidebar.tsx` | `can(role, PAGE_PERMISSIONS[href])` — sin matriz propia |
| Middleware | `src/middleware.ts` | además de sesión + fila activa, exige rol conocido (403 en `/api`, `/login` en páginas). Sin cambios en el matcher: solo `/api/public/*` y `/login` quedan fuera |

## Matriz efectiva (permiso → roles)
- **superadmin + recepcion** (`F`): `dashboard:read, calendar:read, reservations:{read,write,send,delete}, daybook:{read,invoice}, guests:{read,write,delete}, companies:{read,write}, payments:{read,write,delete}, quotes:{read,write,send,delete}, menus:{read,write,delete}, meals:{read,write,delete}, reports:read, rooms:{read,write,status}`.
- **solo superadmin**: `users:admin` (usuarios), `quotes:settings` (tarifas y configuración del cotizador), `audit:read`. Son las mismas restricciones que ya existían (usuarios, quote-rates, quote-settings); auditoría es nueva por decisión.
- **los tres roles**: `housekeeping:{read,write}`, `session:me`.
- **housekeeping**: únicamente `housekeeping:read` y `housekeeping:write` (`GET/POST /api/housekeeping` y la página `/panel/housekeeping`). Todo lo demás: 403 / redirección.
- **Forzar solapamiento de reservas**: sin cambios; `overlapGuard` lee el rol en servidor y solo superadmin puede usar `allow_overlap`.

## Inventario de rutas (74 handlers privados protegidos + 1 autocomprobado + 3 públicas)
| Ruta | Métodos → permiso |
|---|---|
| calendar | GET calendar:read |
| companies | GET companies:read · POST companies:write |
| companies/[id] | PATCH, DELETE companies:write |
| daybook | GET daybook:read · PUT daybook:invoice |
| guests | GET guests:read · POST, PUT guests:write · DELETE guests:delete |
| guests/search, guests-log | GET guests:read |
| housekeeping | GET housekeeping:read · POST housekeeping:write (valida estado: sucia, en_limpieza, lista, mantenimiento) |
| meal-services, [id], consumption, manual, sync; meal-consumption/[id] | GET meals:read · POST/PUT meals:write · DELETE meals:delete |
| menus, menus/[id], menus/[id]/prices, menus/upload-photo | GET menus:read · POST/PUT/upload menus:write · DELETE menus:delete |
| payments | GET payments:read · POST, PUT payments:write · DELETE payments:delete |
| quote-rates, quote-settings | GET, PUT quotes:settings (solo superadmin) |
| quotes, quotes/context, quotes/[id], /pdf, /send | GET quotes:read · POST/PUT/PATCH quotes:write · DELETE quotes:delete · send quotes:send |
| reports/meal-services (+export) | GET reports:read |
| reservations | GET reservations:read · POST, PUT reservations:write · DELETE reservations:delete |
| reservations/overlaps, [id]/voucher | GET reservations:read |
| reservations/[id]/status | PATCH reservations:write |
| reservations/[id]/invoice | PATCH daybook:invoice |
| reservations/[id]/send-voucher, send-confirmation | POST reservations:send |
| rooms | POST, PUT rooms:write · PATCH rooms:status |
| rooms/status | POST rooms:status |
| stats/dashboard | GET dashboard:read |
| users, users/[id] | GET, POST, PATCH, DELETE users:admin |
| **me** | GET: sesión + fila activa + rol válido; devuelve solo el perfil propio (sin permiso adicional) |
| **public/health, availability, reservation-requests** | públicas, sin cambios (H-01 intacto; fuera del middleware) |

## Páginas protegidas (servidor)
Con guarda propia antes de consultar datos (12): `/panel`, dashboard, calendario, reservas, libro-dia, huespedes, registro-huespedes, pagos, reportes, habitaciones, housekeeping, auditoria.
Páginas de cliente (datos por `/api`) protegidas con `layout.tsx` de segmento (5 layouts → 7 páginas): cotizaciones (+`[id]`), cotizaciones/tarifas (solo superadmin), empresas, menus (+programar), usuarios.
Las 6 páginas placeholder de `src/app/(panel)/*` (servidas en `/usuarios`, `/pagos`…) solo muestran un título, sin datos, y pasan por el middleware (H-16).
Un layout no protege una página por sí solo (se renderizan en paralelo); por eso las páginas con datos llaman ellas mismas a `requirePagePermission`.

## Quién puede modificar hoy (y después) tarifas y precios
- Tarifa de habitación (`default_rate`, `POST/PUT /api/rooms`): antes cualquier usuario activo; ahora **superadmin y recepción** (conservado). Housekeeping pierde ese acceso.
- Precios de menú por empresa (`/api/menus/[id]/prices`): antes cualquier usuario activo; ahora **superadmin y recepción** (conservado).
- Tarifas/ajustes del cotizador y usuarios: solo superadmin (sin cambios).

## Housekeeping: decisiones técnicas
- `/api/housekeeping` devuelve solo `{housekeeping_id, room_id, room_name, room_code, status, notes}` (verificado en código y por prueba con datos sensibles inyectados): sin tarifas, capacidad ni datos de huéspedes. `notes` es texto libre: no debe contener datos personales.
- Las rutas de habitaciones (`/api/rooms*`) cambian el estado **comercial** (`disponible/ocupada/mantenimiento/fuera_servicio`) y la página de habitaciones lee `select *` (tarifa, capacidad): se **niegan** a housekeeping. El estado de limpieza vive en `hostal_housekeeping`, que sí puede actualizar.
- **No existe vista limitada de ocupación** (qué habitaciones salen/entran hoy, sin datos de huéspedes). Housekeeping no ve calendario ni libro del día. **Mejora futura** (no construida aquí).
- Housekeeping no dispone de dashboard: su inicio es `/panel/housekeeping`.

## Pruebas (tests/auth-permissions.test.ts, tests/auth-enforcement.test.ts)
Sobre los handlers y páginas reales con Supabase en memoria: 8 sesiones (sin sesión, inactivo, sin fila, rol desconocido, rol nulo, superadmin, recepción, housekeeping) × 74 handlers; rechazo sin tocar datos; rol en el cuerpo ignorado; solo `GET/POST housekeeping` pasan para housekeeping; páginas y layouts (URL directa) por rol; ausencia de bucles; correspondencia menú ↔ matriz; middleware con rol desconocido; API públicas intactas; fuga de datos en housekeeping; **detector de rutas nuevas sin autorización** (el inventario del test debe coincidir exactamente con las rutas del código).
**Al añadir una ruta privada:** declarar su permiso en `EXPECT` del test y usar `requirePermission` como primera sentencia; si no, el test falla.

## Limitaciones y pendientes
- Operaciones destructivas de recepción (eliminar pagos, reservas, huéspedes, cotizaciones) se conservan; si el negocio decide restringirlas, es solo cambiar `PERMISSIONS`.
- **H-04 ampliado** (sin corregir; intervención posterior): `PUT /api/guests`, `PATCH /api/companies/[id]` y `PUT /api/meal-consumption/[id]` pasan el cuerpo a `.update()` sin lista de campos autorizados.
- **H-06** (validación de `/api/users`: email, contraseña, rol, `is_active`; degradarse a sí mismo / último superadmin): pendiente.
- Página de auditoría: placeholder vacío, ahora solo superadmin.
- `requireUser`/`requireRole` siguen exportados (los usa `overlapGuard` y `/api/me` usa helpers de perfil); ninguna ruta los usa ya.
- La carga inicial de menú queda vacía un instante hasta resolver `/api/me` (el layout ya espera a la carga).

## Pauta de validación manual (Vercel Preview)
Reglas: no crear, modificar ni eliminar reservas reales; no forzar solapamientos contra producción; no crear usuarios temporales en la base de producción (es compartida con Preview). Solo navegación y lectura.
1. **Recepción** (cuenta real): iniciar sesión → entra a `/panel`; abrir dashboard, calendario, reservas, libro del día, huéspedes, empresas, pagos, cotizaciones (abrir y ver PDF), menús, reportes, habitaciones: cargan como antes y sin 403 en la pestaña Network. `/panel/usuarios` y `/panel/cotizaciones/tarifas` redirigen a `/panel`; el menú no muestra Usuarios ni Auditoría; `/panel/auditoria` redirige a `/panel`.
2. **Superadmin**: lo mismo que recepción, más Usuarios, Tarifas del cotizador y Auditoría (solo abrir las pantallas, sin guardar cambios).
3. **Sin sesión** (ventana privada): `/panel/pagos` → `/login`; `/api/payments` → 401; `/api/public/health` y `/api/public/availability` → 200.
4. **Housekeeping**: no hay cuentas reales (0) y no se crea ninguna. Se valida con las pruebas automatizadas (`tests/auth-enforcement.test.ts`: 8 sesiones × 74 handlers, páginas, menú, fuga de datos, validación de POST). Limitación declarada.
5. Revisar logs de Vercel: 403 inesperados de recepción indican un permiso mal asignado (corregir en `permissions.ts`).

## Notas de seguridad adicionales
- Caché: las páginas del panel son dinámicas (`force-dynamic` y lectura de cookies); las respuestas de `/api` dependen de la sesión. No hay `unstable_cache`/`use cache` ni `revalidate` que compartan datos entre sesiones.
- Las notas de housekeeping son texto libre y podrían contener datos personales escritos a mano: no usarlas para datos sensibles de huéspedes.
- TypeScript: 14 → 10 errores históricos (desaparecieron los 4 de `auth.response` en `/api/users*`).

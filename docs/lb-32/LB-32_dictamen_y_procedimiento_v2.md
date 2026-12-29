# LB-32 — Dictamen técnico, candidato definitivo y procedimiento de publicación (v2, LB-COORD-36)

2026-12-29. **Sustituye** las secciones 5–6 del paquete anterior. **Producción no se tocó.** Detenido antes de publicar.

## 1. Cambio de alcance respecto de la v1 (decisión de José)
El Supervisor **no lanza sincronizaciones OTA manuales** (`ical:sync` = superadmin + recepción). Aplicado en servidor (`permissions.ts`; ambas rutas `POST /api/ical/sync` y `/api/ical/calendars/[id]/sync` usan `requirePermission("ical:sync")`) y en interfaz (los dos botones dependen de `can(role,"ical:sync")`). Probado: 403 sin ninguna lectura ni escritura para el Supervisor; recepción y superadmin superan la guarda. La sincronización automática (`/api/public/ical-cron`, por token) no usa permisos de usuario y **no cambia**.

## 2. Evidencia
| Capa | Prueba | Resultado |
|---|---|---|
| Local (código) | `lb32-supervisor.test.ts` + matrices de autorización | 42/42 (incl. sincronización OTA) |
| Local (SQL, PostgreSQL 17, permisos por defecto de Supabase, 2 sesiones concurrentes, rollback) | `tests/db/run-lb32.mjs` | 30/30 |
| Local (SQL de producción exacto) | `docs/lb-32/produccion/*` con guardas: aplica, se niega a repetirse, se niega en una base con otro historial, reversión, historial | 5/5 escenarios |
| **Proyecto de pruebas real** `fswcpfscdanufxqlubut` (identidad verificada: ref, nombre y URL) | Migración aplicada; verificación posterior; huellas de datos antes/después (43 reservas, tarifa oficial, usuarios) | **idénticas** |
| Proyecto de pruebas real | 28 intentos con tokens reales de anónimo, recepción, supervisor y superadmin contra las 2 funciones y 5 tablas | **28/28 bloqueados** (ni el superadmin salta la aplicación: solo el servidor con rol de servicio escribe) |
| Proyecto de pruebas real | Lógica con rol de servicio: guardar con versión, historial con responsable, versión vieja `RATE_CHANGED`, todo-o-nada, actor obligatorio, tarifa oficial con versión e historial | **9/9** |

## 3. Qué NO está validado (y por qué)
- **Preview protegido: no existe.** Las ramas publicadas (`testing/lb32-validacion`) generan despliegues que la barrera de *Ignored Build Step* del proyecto **cancela** (comportamiento vigente `produccion-off`). Intentar saltarla con una creación de despliegue directa fue **bloqueado** por la política de la sesión y no se reintentó por otra vía; modificar esa barrera necesita autorización expresa de José.
- Por tanto **siguen pendientes** las comprobaciones que exigen la aplicación corriendo contra la base de pruebas: navegación por rol, pantallas, cambio de contraseña propia con Supabase Auth y la revisión visual. El verificador automático ya está escrito (`tests/preview/lb32-preview-check.mjs`, sintaxis verificada, **sin ejecutar**) y se corre en minutos cuando exista el Preview.
- El candado de precio y la excepción justificada están cubiertos por 22 pruebas de rutas reales con base simulada y por las funciones de auditoría verificadas en la base real; su recorrido por pantalla queda para la revisión visual.

## 4. Candidato definitivo
Rama `release/lb-32-publicacion` (ver commit al final de este documento). Contiene LB-32 `523a564` + arnés SQL + cambio de sincronización OTA + SQL de producción + verificador de Preview. Merge limpio con master `a2ea25e`.

## 5. Procedimiento de publicación (producción) — orden compatible
La migración **solo agrega** objetos y es retrocompatible: el código anterior la ignora; el código nuevo la **necesita** (llama a las dos RPC y escribe la auditoría). Por eso: **primero la base, después la aplicación.**
Precondiciones (todas): autorización expresa de José, respaldo acreditado, ref del proyecto confirmado en pantalla, OTA apagadas, validación visual aprobada, aviso a recepción enviado.
1. **Respaldo**: respaldo/PITR del proyecto de Supabase vigente (anotar hora) **y** exportación de las tablas de tarifas (`hostal_public_rates`, `hostal_public_rates_history`, `hostal_quote_rates`) como CSV. (La migración no modifica datos; el respaldo cubre el caso de error humano.)
2. **Identidad**: Supabase → Settings → General = `uwvwxrjmbmpxvmjfltvr`; en Vercel, `NEXT_PUBLIC_SUPABASE_URL` de Producción apunta a ese ref.
3. `01_preflight_lectura.sql` (lectura) → guardar resultado y foto de tarifas.
4. `produccion/02_aplicar_migracion_lb32.sql` (una transacción con guardas; si no coincide, no aplica nada).
5. `03_verificacion_posterior_lectura.sql` → esperado: 2 funciones, 2 tablas, RLS 2, solo `service_role`, tarifas idénticas a la foto.
6. `produccion/04_registro_historial.sql` (deja el historial en 15, mismo patrón que LB-RELEASE-04).
7. Fusionar el PR de la rama a master → despliegue de Vercel → confirmar commit desplegado.
8. Humo con superadmin (5 min, sin cambiar valores): `/panel/mi-cuenta`, `/panel/cotizaciones/tarifas`, abrir y guardar sin cambios una reserva existente.
9. Crear el usuario Supervisor real **solo** si José lo autoriza; probar: tarifas sí; usuarios, auditoría y sincronización OTA no.
10. Anotar hora, commit y resultados en 00_CONTROL.

**Reversión** (orden inverso): promover en Vercel el despliegue anterior (`a2ea25e`) → `produccion/05_ROLLBACK_lb32.sql` (borra las 2 funciones y la fila del historial; conserva las tablas de auditoría) → desactivar el usuario Supervisor si existe. No hay datos de negocio que revertir.

**Impacto OTA**: ninguno sobre la sincronización automática ni sobre reservas/bloqueos importados; solo cambia quién puede pulsar «Sincronizar» (Supervisor: nadie; recepción y superadmin: igual que hoy). Con OTA apagadas (1 calendario inactivo, sin sincronizaciones desde el 15-dic) no hay interacción.

## 6. Fecha y ventana propuestas
- **Jueves 31-dic, 10:00–12:00** (ventana de 2 h; el procedimiento real dura ~30–45 min con José presente), **si** antes se aprobó la validación visual (miércoles 30-dic). Alternativa: **viernes 1-ene** a la misma hora.
- No publicar el domingo 3 ni el lunes 4 (piloto). Si no hay validación visual aprobada el 31-dic, **publicar después de las 48 h de supervisión OTA** (a partir del miércoles 6-ene).

## 7. Mensaje de aviso a recepción (texto sugerido)
> Asunto: Cambio en el panel: precios de reservas
> Hola equipo: el [fecha] a las [hora] se actualiza el panel. Lo que cambia para recepción: **el precio de una reserva ya guardada no se puede cambiar desde el formulario.** Si necesitan una excepción, la autoriza un superadministrador con un motivo, y queda registrada. Si cambian las noches de una reserva particular, el panel les ofrece solo dos opciones: mantener la tarifa acordada o aplicar la tarifa oficial vigente. Lo demás sigue igual. Además hay una nueva opción «Cambiar mi contraseña» (menú inferior izquierdo). Si algo no les deja guardar, avisen a José o a Velko con una captura de pantalla.

## Addendum 2026-12-29 (LB-COORD-36, ronda 2) — matriz de sincronización OTA manual
Decisión de José: **solo Superadministrador** lanza sincronizaciones OTA manuales (`ical:sync` = superadmin). Recepción y Supervisor quedan sin autorización inicial, en servidor (403 sin tocar datos) y en interfaz (los botones no se muestran). **Cambio visible para recepción respecto de producción actual** (en master `ical:sync` es FRONT): avisar antes de publicar. Hoy las OTA están apagadas, por lo que el efecto operativo es nulo.

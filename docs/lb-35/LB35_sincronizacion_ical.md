# LB-35 — Sincronización iCal con Booking y Airbnb

**Estado:** implementado y probado en local. **Desactivado por omisión.** La migración es una PROPUESTA: no se aplicó a producción, a testing remoto ni al proyecto de migración (`uwvwxrjmbmpxvmjfltvr`). Sin push, PR, merge ni despliegue.
Rama local: `feature/lb35-ical-sync` (worktree `hostal-app-ical`, desde `origin/master` = `30f10b4`).

## 1. Cómo funciona

```
Booking ──(su URL iCal)──► [Importar] ─┐                    ┌─► [Exportar] ──(nuestro enlace)──► Booking
Airbnb  ──(su URL iCal)──► [Importar] ─┼─► hostal_reservations ─┼─► [Exportar] ──(nuestro enlace)──► Airbnb
                                        │   (status 'blocked')   │
                          libro hostal_ical_events (uid ↔ reserva)
```

- **Un calendario por habitación y canal** (`hostal_ical_calendars`, único por `room_id+channel`). La asignación es configurable en el panel; no se infiere nada por categoría.
- **Importar:** cada ocupación externa se materializa como una reserva `status='blocked'`, `source='ical:booking|ical:airbnb'`, sin huésped ni importe. `blocked` ya existía en el sistema (el calendario lo pinta en rojo, el listado dice «Bloqueada», el dashboard no lo cuenta) y **`hostal_free_rooms`, la API pública de disponibilidad y la guarda de solapamiento ya lo tratan como habitación ocupada**: la disponibilidad existente respeta a los canales sin reescribir ninguna función (`hostal_public_availability` no está versionada en el repositorio, por eso no se toca).
- **Exportar:** `GET /api/public/ical/<token>.ics` entrega las ocupaciones futuras de esa habitación (reservas propias activas, holds web vigentes, bloqueos manuales y los bloqueos que vinieron del **otro** canal). Solo fechas, resumen fijo «No disponible».
- **Anti-ciclo:** los bloqueos que vinieron de Booking no se exportan a Booking (ni los de Airbnb a Airbnb); además los eventos que lleven nuestro UID (`lb-res-<id>@hostal-loreto-belen.ical.invalid`) se descartan al importar.
- **Identidad y duplicados:** clave `(calendario, UID)` en el libro (única). Un UID repetido en el mismo feed con otras fechas (pasa en Airbnb) se distingue por sus fechas. Sincronizar 1 o 100 veces da el mismo resultado.
- **Cambios y cancelaciones:** fechas distintas → se actualiza la misma reserva; evento ausente del feed → la reserva pasa a `cancelled` (se conserva el historial); si reaparece, se revive la misma fila. Solo se gestionan filas que creó la sincronización y que siguen `blocked`: **lo que el personal cambió a mano (confirmó, canceló) no se pisa ni se revive**.
- **Conflictos:** `hostal_ical_conflicts()` lista los bloqueos importados que se cruzan con otra ocupación de la misma habitación (reserva propia, hold web vigente u otro canal = posible sobreventa). Se muestran en un recuadro rojo en la página y cada sincronización informa el número. **No se cancela nada propio automáticamente.** (No se envían correos: la alerta es visual; ver §7.)
- **Sincronización:** manual (por calendario o «Sincronizar todo») y programada (`/api/public/ical-cron`, §5). Cada sincronización queda en `hostal_ical_sync_log`; el calendario guarda última sincronización, último éxito, estado (`never/ok/error/held`), error y fallos consecutivos.
- **Alcance de la interfaz:** `/panel/calendarios-externos` («Calendarios OTA» en el menú).

## 2. Reutilización de Artebrisa (repositorio `artebrisa-patagonia`, solo lectura)

Revisados: `supabase/functions/sync-ical/index.ts`, `supabase/functions/export-ical/index.ts`, `supabase/migrations/20260222_ical_sync.sql`, `src/data/admin/icalSync.js`. **No se modificó nada.**

| Aspecto | Artebrisa | En LB-35 |
|---|---|---|
| Parser | Regex por bloque `VEVENT`; DATE/DATETIME | Reutilizado el enfoque (desplegado de líneas, fechas), **reescrito** con estructura validada, zona horaria, DURATION, STATUS, TRANSP, RRULE (aviso) |
| Marcador `Airbnb (Not available)` | Se ignora (confirmado empíricamente allá) | **Reutilizado**, solo en el canal Airbnb. En Booking no se filtra: Booking publica sus reservas como «CLOSED - Not available» |
| Idempotencia por UID + calendario | `external_uid/external_calendar_id` en `core_reservations` + índice único | **Reutilizado el principio** con un libro aparte (sin alterar `hostal_reservations`) |
| Reserva `blocked` | Sí | Sí (ya existe en el hostal) |
| Anti-ciclo en exportación | Excluye por `channel_id` | Excluye por canal del calendario **y** UID propio al importar |
| Cancelaciones | Marca `cancelled` lo que no está en el feed; guarda solo contra feed vacío | Igual, pero con **3 vacíos consecutivos** antes de aceptar y solo para eventos vigentes (futuros) |
| Descarga | `fetch` sin tope de tiempo/tamaño, **sin protección SSRF** | **Rehecho**: allowlist por canal, https, resolución verificada, redirecciones revalidadas, tiempo y tamaño acotados (§4) |
| Exportación | Público por **código de unidad** (adivinable) y **publica el nombre del huésped y las notas** | **Rehecho**: token de 256 bits por habitación y canal; solo fechas |
| IDs de canal y de huésped «SISTEMA» | Codificados en el código | No aplica (el modelo del hostal no los necesita) |
| Registro de errores | `core_ical_sync_errors` | `hostal_ical_sync_log` + estado en el calendario; mensajes sin URL |

**Fuera del repositorio de Artebrisa (no inventado):** quién y con qué frecuencia invoca `sync-ical` (la función acepta `x-ical-cron-token` o JWT de admin, pero la programación no está en el repo: no hay `pg_cron`, `vercel.json` ni workflow que la defina); la cadencia real con que Booking/Airbnb leen el enlace exportado («no verificada», dice su propio código).

## 3. Decisión comercial pendiente (único bloqueo real para producción)

La implementación asigna cada calendario a **una habitación concreta**. Eso es correcto cuando el canal publica **un anuncio/unidad por habitación**. Si en Booking una **categoría** (p. ej. «Doble») agrupa varias habitaciones físicas con un solo calendario, el feed trae reservas **sin saber en qué habitación caen**: asignarlas a una habitación sería inventar. Por eso no se asumió y queda configurable. Hay que definir con el hostal, canal por canal: ¿un anuncio por habitación o por categoría? Para categorías con varias habitaciones se necesita una regla (p. ej. conectar solo una habitación «espejo», o cupo por categoría), que **no** está implementada. Hasta decidirlo, conectar solo habitaciones con anuncio propio.

## 4. Seguridad

- **URL privadas protegidas:** `import_url` y `export_token` viven en tablas con RLS activo, sin políticas y sin privilegios para `anon`/`authenticated` (solo `service_role`, el servidor). La API nunca devuelve la URL de importación (solo `host/…1234`); la URL de exportación completa solo la ve el superadmin. Ninguna URL ni token aparece en errores, historial ni respuestas (probado).
- **SSRF:** solo `https`, puerto 443, sin usuario/clave, sin IP literal, dominio dentro de `booking.com` / `airbnb.<tld>` (el punto antes del dominio evita `evilbooking.com`), **cada dirección resuelta se verifica en el momento de conectar** (rechaza loopback, privadas, link-local/metadatos de nube, CGNAT, multicast, IPv6 mapeadas/NAT64/6to4; basta una dirección no pública para rechazar), redirecciones revalidadas (máx. 3), 15 s de tiempo, 2 MiB de tamaño, sin compresión.
- **Sin datos personales en la exportación:** solo id numérico y fechas; `SUMMARY:No disponible`. De la importación solo se leen UID y fechas (DESCRIPTION, teléfonos y enlaces nunca se leen).
- **Endpoints:** administración con `requirePermission` (nuevos permisos `ical:read`/`ical:sync` = superadmin+recepción; `ical:admin` = solo superadmin; housekeeping nada). Exportación autenticada por token (404 uniforme: token desconocido, inactivo o función apagada). Programada autenticada por `Authorization: Bearer` con comparación en tiempo constante; sin credencial configurada (o < 24 caracteres) el endpoint no existe (404); el token por URL no vale.
- **Desactivado hasta validar:** `LB_ICAL_SYNC=1` es la bandera maestra (sin ella toda ruta iCal responde 503/404 y no toca la base); además cada calendario nace `is_active=false` y sin URL.
- **Funciones SQL:** `SECURITY DEFINER`, `search_path` fijo, `EXECUTE` revocado a `public/anon/authenticated` (lección SEG-01/H-01) y concedido solo a `service_role`.
- **Concurrencia:** la sincronización toma el mismo candado que `hostal_public_create_request`: una solicitud web y una sincronización no deciden en paralelo (probado con dos sesiones).

## 5. Variables de entorno y programación

| Variable | Valor | Efecto |
|---|---|---|
| `LB_ICAL_SYNC` | `1` | Activa la función (página, importación, exportación, sincronización) |
| `ICAL_CRON_TOKEN` (o `CRON_SECRET`) | ≥ 24 caracteres aleatorios | Habilita `/api/public/ical-cron` |
| `ICAL_PUBLIC_BASE_URL` | `https://<dominio público>` (opcional) | Dominio con el que se muestran los enlaces de exportación (por omisión, el de la petición) |

**Programada** — `POST https://<dominio>/api/public/ical-cron` con `Authorization: Bearer <token>`. Salta calendarios sincronizados hace < 10 min y trabaja con un presupuesto de 50 s. Opciones: (a) Vercel Cron (`vercel.json` → `crons`, cada 30–60 min; **los planes sin Pro limitan la frecuencia**: verificar el plan; Vercel envía `Authorization: Bearer $CRON_SECRET`); (b) GitHub Actions / cron-job.org con `curl -H "Authorization: Bearer …"`. **No se modificó `vercel.json`** (límite de este trabajo). Frecuencia sugerida: cada 30 min.

> **INT-64E7:** la llamada programada exige un cuerpo JSON con el conjunto exacto de calendarios (`{"room_id":31,"calendars":[{"id":"…","channel":"booking"}]}`). Si los calendarios activos no coinciden o alguno se sincronizó hace menos de 10 min responde 409 y no escribe nada; sin cuerpo (también por `GET`) responde 400. Por eso Vercel Cron, que invoca por `GET`, ya no sirve como disparador.
>
> **LB-COORD-28:** con la migración `20261228140000_int64e7_proteccion_inmediata.sql`, un evento sin clasificar bloquea también en el otro canal. La automatización se detiene solo ante conflicto, `uncovered_nights > 0` (noche vendida sin cobertura en el PANEL) o respuesta inválida. `pending_review` avisa por correo y no detiene. Tolera hasta 1 feed vacío o 3 errores de lectura seguidos, sin tocar ocupación; al siguiente se detiene. Un feed con eventos ilegibles no se aplica. Reloj recomendado, no aplicado: `supabase/operacion/int64e7_disparador_activar.sql`.

## 6. Instrucciones para conectar los calendarios reales (cuando se autorice)

Prerrequisitos: (1) decidir §3; (2) aplicar `supabase/migrations/20261207120000_lb35_ical_sync.sql` **primero en un proyecto de ensayo** y luego en el proyecto del hostal (`uwvwxrjmbmpxvmjfltvr` tras su migración), tras comparar `pg_get_functiondef('hostal_free_rooms')` con la copia de `tests/db/00_base.sql` y confirmar que `hostal_reservations` no tiene CHECK que rechace `adults=1`/`nights` o triggers que exijan huésped; (3) definir variables (§5) y desplegar.

Por cada habitación y canal:
1. En `/panel/calendarios-externos` (superadmin): **Configurar** (se crea inactivo).
2. En el canal, copiar la **URL de exportación iCal** del anuncio (Booking: *Tarifas y disponibilidad → Sincronizar calendarios → Exportar calendario*; Airbnb: *Calendario → Disponibilidad → Sincronización de calendarios → Exportar calendario*; los nombres de menú son orientativos, cambian). Pegarla en «Importar desde…» y **Guardar**.
3. **Activar** y **Sincronizar**. Revisar en el calendario del panel los bloqueos rojos y que **no haya conflictos**. **Todavía no** pegar nuestro enlace en el canal.
4. Cuando la importación sea correcta: copiar el **enlace de exportación** del panel y pegarlo en el canal (Booking/Airbnb → *Importar calendario*). El enlace no entrega datos mientras el calendario esté inactivo.
5. Comprobar con una fecha de prueba que el otro canal queda bloqueado (esperar la lectura del canal: horas).
6. Activar la sincronización programada (§5).

Si un enlace se filtra: **Regenerar** (el anterior deja de funcionar al instante) y pegar el nuevo en el canal. Si se filtra la URL de importación: regenerarla en el canal y guardarla de nuevo.

## 7. Limitaciones propias de iCal (decirlas al hostal)

- **No hay actualización instantánea garantizada.** Cada canal lee nuestro enlace cuando quiere (típicamente cada varias horas, no verificado ni configurable por nosotros) y nosotros leemos el suyo cuando sincronizamos (≥ cada 30 min si se programa). Entre una reserva nueva en un canal y el bloqueo en el otro hay una **ventana de horas con riesgo de doble reserva**; la detección de conflictos solo la **avisa**, no la evita.
- iCal transmite fechas, no huéspedes: no se pueden distinguir reservas de bloqueos manuales del canal ni conocer la habitación dentro de una categoría (§3).
- Recurrencias (`RRULE`) no se expanden (se importa la primera ocurrencia y se avisa); es inusual en estos canales.
- Una cancelación solo se detecta cuando el evento desaparece del feed. Si el canal tarda en publicarla, el bloqueo persiste; un feed vacío legítimo (última reserva cancelada) se acepta recién en la **3.ª** sincronización vacía seguida.
- Desactivar un calendario **no** libera lo ya importado (adrede); hay que revisarlo y cancelarlo a mano.
- La alerta de conflicto es visual (página). Un aviso por correo o en el dashboard queda como mejora (no se envían correos en este trabajo).
- Las estadísticas del panel cuentan los bloqueos importados como noches ocupadas con importe 0, igual que cualquier bloqueo manual `blocked` existente.
- Habitaciones en mantenimiento / fuera de servicio no se exportan como ocupadas (la exportación refleja reservas y bloqueos, no el estado de la habitación).

## 8. Pruebas

Ver `LB35_resultados_pruebas.md`. Resumen: `npm test` 456/456 (incluye 5 archivos nuevos); `npm run test:db-ical` 151/151 en PostgreSQL local descartable (migración, alcance exclusivo, idempotencia, 84 comprobaciones SQL, concurrencia con 2 sesiones, 46 de integración con el código real del servidor, rollback y reinstalación); verificación de mutación (romper la protección de feed vacío hace fallar la prueba); la app real corrió en local contra un Supabase simulado con datos ficticios (capturas en `lb35-entrega/capturas`). Calendarios, fechas y personas **ficticios**; ninguna petición de red, reserva real ni correo.

## 9. Archivos

- Migración: `supabase/migrations/20261207120000_lb35_ical_sync.sql` · Rollback: `supabase/rollback/20261207120000_lb35_rollback.sql` (no borra reservas; avisa de los bloqueos que quedan).
- Código: `src/lib/ical/{config,parser,builder,ssrf,sync,db,admin}.ts`, `src/app/api/ical/**`, `src/app/api/public/ical/[token]`, `src/app/api/public/ical-cron`, `src/app/panel/calendarios-externos/`, permisos en `src/lib/auth/permissions.ts`, menú en `Sidebar.tsx` (resaltado por segmento).
- Pruebas: `tests/ical-*.test.ts`, `tests/db/70_ical.sql`, `tests/db/run-ical.mjs`, `tests/db/ical-integration.ts`; ajustados `tests/auth-enforcement.test.ts`, `auth-permissions.test.ts`, `rpc-permissions.test.ts` (inventarios de rutas públicas, permisos y uso de `.rpc()`).

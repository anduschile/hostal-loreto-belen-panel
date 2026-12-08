# LB-35 · 35A — Candidato para ensayo controlado y procedimiento de activación

Rama `feature/lb35-ical-sync`. **Nada de esto está aplicado ni desplegado.** Producción, Vercel y Supabase no se tocaron.

## 1. Compatibilidad con el Supabase nuevo (`uwvwxrjmbmpxvmjfltvr`)
Contrastado contra `docs/lb-34/esquema-selectivo.sql` (esquema migrado en LB-34, solo lectura). El conector de Supabase de esta sesión **no tiene permiso** sobre ese proyecto, por lo que no se consultó en vivo: **antes de aplicar, repetir las consultas de la §4 paso 2**.
- `hostal_reservations`: sin CHECK ni triggers; columnas usadas por la migración existen (`fulfillment_type` NOT NULL default 'INTERNAL', `adults`/`children` NOT NULL, `code` único: los bloqueos usan `IC`+12 hex del hash).
- `hostal_free_rooms` / `hostal_public_availability` / `hostal_public_create_request`: idénticas a las copias probadas en `tests/db/00_base.sql`; `blocked` cuenta como ocupado. No se redefine ninguna.
- La migración sigue siendo aditiva (3 tablas + 5 funciones `hostal_ical_*`). **No hay migraciones nuevas en 35A.**

## 2. Habitaciones ↔ anuncios
- **Soportado con seguridad:** un anuncio/calendario por **habitación física** y canal.
- **No soportado:** anuncio por categoría con varias habitaciones (el feed no dice cuál). 35A lo protege: el panel rechaza (409) la misma URL de importación en dos habitaciones, error típico al pegar el feed de una categoría.
- Para una categoría con N habitaciones físicas: dejarla **sin conectar** (se gestiona a mano) o, en el canal, separar en un anuncio por habitación. Decisión comercial pendiente por canal.

## 3. Cambios, duplicados, cancelaciones, conflictos, exportación
Sin cambios respecto a LB-35 (ya aprobados: 151/151 en BD local, ver `LB35_resultados_pruebas.md`): idempotencia por (calendario, UID), cambio de fechas actualiza la misma reserva, ausencia del feed cancela (feed vacío exige 3 corridas), no pisa lo editado a mano, conflictos listados sin cancelar nada. La exportación incluye reservas del panel, solicitudes web vigentes (`pending` con hold), reservas confirmadas y bloqueos del **otro** canal; excluye cancelada/rechazada/salida y holds vencidos.

## 4. Guarda de calendario desactualizado (NUEVO, `src/lib/ical/guard.ts`)
Con `LB_ICAL_SYNC=1`, para cada habitación con calendario **activo y con URL**:
- Si nunca sincronizó con éxito o su último éxito supera `ICAL_MAX_STALE_MINUTES` (por omisión **120**, mínimo 30), su **tipo de habitación** pasa a «no verificable».
- `GET /api/public/availability`: ese tipo sale `available:false` + `verify:true` (campo nuevo, aditivo).
- `POST /api/public/reservation-requests`: 503 `disponibilidad_no_verificable`; no se crea la solicitud.
- Si no se puede leer el estado (error de base): **todos** los tipos quedan no verificables (falla cerrado).
- Con la bandera apagada: sin efecto ni consultas. Habitaciones sin calendario activo: sin efecto.
- **Consecuencia operativa:** la sincronización programada (§5) debe estar corriendo **antes** de activar calendarios; si no, la web se cierra a las 2 h. El sitio web (`loretobelen-web`) debería mostrar «consulte por teléfono/WhatsApp» ante `verify:true` o 503 `disponibilidad_no_verificable` (cambio del sitio, fuera de este repositorio).
- La web actual solo crea solicitudes `pending` (el personal confirma); la guarda evita además acumular solicitudes sobre disponibilidad incierta.

## 5. Sincronización periódica gratuita
`.github/workflows/ical-sync.yml`: cada 30 min llama `POST <ICAL_CRON_URL>` con `Authorization: Bearer <ICAL_CRON_TOKEN>`. Falla (y GitHub avisa por correo) si el endpoint responde distinto de 200 o algún calendario da error. Inerte mientras no existan los secretos. Vercel Cron no sirve: el plan Hobby solo permite 1 vez al día. Limitaciones: GitHub puede retrasar corridas varios minutos; solo corre desde la rama por defecto (tras el merge); en repos sin actividad por 60 días GitHub desactiva los programados (reactivar a mano).

## 6. Enlaces reales (sin exponerlos)
Los enlaces de Booking/Airbnb **no se escriben en el repositorio, `.env`, documentación ni logs**: se pegan solo en el panel (`/panel/calendarios-externos`, superadmin), que los guarda en `hostal_ical_calendars` (RLS sin políticas, solo servidor). La API los devuelve enmascarados; los errores y el historial no los incluyen. Si uno se filtra: regenerarlo en el canal y volver a pegarlo; el enlace de exportación propio se regenera desde el panel.

## 7. Procedimiento de activación (cuando se autorice)
1. **Ensayo en un proyecto Supabase descartable/rama** (no el de producción): aplicar `20261207120000_lb35_ical_sync.sql`.
2. En el proyecto del hostal, antes de aplicar, verificar en vivo (solo lectura): `pg_get_functiondef('hostal_free_rooms')` igual a `00_base.sql`; `select conname from pg_constraint where conrelid='hostal_reservations'::regclass and contype='c'` vacío; `select tgname from pg_trigger where tgrelid='hostal_reservations'::regclass and not tgisinternal` vacío.
3. Aplicar la migración en el proyecto del hostal (autorización explícita).
4. Merge de la rama y despliegue **con `LB_ICAL_SYNC` sin definir** (todo sigue apagado). Probar que la web pública y el panel siguen igual.
5. Vercel: definir `ICAL_CRON_TOKEN` (≥ 24 caracteres aleatorios, y mismo valor como secreto de GitHub), opcional `ICAL_MAX_STALE_MINUTES`, `ICAL_PUBLIC_BASE_URL=https://reservaslb.anduschile.com`.
6. GitHub → Settings → Secrets → Actions: `ICAL_CRON_URL` = `https://reservaslb.anduschile.com/api/public/ical-cron`, `ICAL_CRON_TOKEN`. Lanzar el workflow a mano (Actions → ical-sync → Run workflow): debe dar «no hay calendarios» (200, `synced:0`).
7. Definir `LB_ICAL_SYNC=1` en Vercel y redesplegar.
8. **Una habitación piloto, un canal:** Configurar → pegar URL del canal → Guardar → Activar → Sincronizar. Revisar bloqueos rojos en el calendario del panel y 0 conflictos. Recién entonces pegar **nuestro** enlace de exportación en el canal.
9. Con fecha de prueba, confirmar que el otro canal la bloquea (puede tardar horas). Probar la guarda: desactivar el cron un rato > 2 h o fijar `ICAL_MAX_STALE_MINUTES=30` y comprobar `verify:true`.
10. Extender habitación por habitación y canal por canal. Plan de retroceso: quitar `LB_ICAL_SYNC` (todo se apaga al instante, los bloqueos importados quedan como reservas `blocked` revisables) y/o `supabase/rollback/20261207120000_lb35_rollback.sql`.

## 8. Lo que requiere tu intervención
1. Decidir por canal y habitación: ¿anuncio por habitación o por categoría? (§2).
2. Obtener los enlaces iCal de exportación de cada anuncio: Booking → Extranet → Tarifas y disponibilidad → Sincronizar calendarios → *Exportar calendario*; Airbnb → Calendario → Disponibilidad → Sincronización de calendarios → *Exportar calendario* (los menús cambian). Guardarlos en un gestor de contraseñas; **no enviarlos por chat/correo ni a Git**.
3. Autorizar: aplicar migración (ensayo y luego hostal), push/PR/merge/despliegue, variables de Vercel, secretos de GitHub y `LB_ICAL_SYNC=1`.
4. Dar permiso al conector de Supabase sobre `uwvwxrjmbmpxvmjfltvr` (o ejecutar tú las consultas del paso 2).
5. Pedir al sitio `loretobelen-web` que trate `verify:true` / 503 `disponibilidad_no_verificable` como «consultar».
6. Aceptar la limitación de iCal: ventana de horas entre una reserva en un canal y el bloqueo en el otro; los conflictos solo se **avisan** en el panel.

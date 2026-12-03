# Respaldo y restauración del Supabase del hostal

Proyecto: `khryuvmashcqwsuhhsdd` (us-east-1, PostgreSQL 17, organización en **plan Free: sin respaldos automáticos**). Base de ~55 MB.
Estado: procedimiento preparado el 02/12/2026; **la restauración no se ha ensayado** (pendiente BD-04).

## 1. Qué hay que respaldar y por qué no basta con las tablas `hostal_*`

El proyecto es **compartido** con otras aplicaciones (120 tablas en `public`, solo 20 son `hostal_*`). Dependencias del hostal con el resto:

| Dependencia | Detalle | Consecuencia |
|---|---|---|
| `auth.users` | 57 usuarios en total; solo 4 son del panel (`hostal_users.supabase_user_id`, sin FK). | Las tablas `hostal_*` solas no devuelven los inicios de sesión. |
| `public.handle_updated_at()` | Función compartida usada por el trigger de `hostal_companies`. | Una restauración parcial deja ese trigger roto. |
| Funciones del hostal | `hostal_free_rooms`, `hostal_public_availability`, `hostal_public_create_request`, `hostal_is_panel_user`, `hostal_is_superadmin`; sus **permisos** y las políticas RLS de cotizaciones dependen de ellas. | Restaurar solo datos no reconstruye el acceso. |
| Storage | Bucket público `menu-photos` (5 archivos, ~1,3 MB). Los otros buckets son de otras apps. | Los archivos no viajan en `pg_dump`. |
| Roles `anon`, `authenticated`, `service_role` y privilegios por defecto del esquema `public` | Los crea Supabase en cada proyecto; los GRANT sí van en el dump. | No hace falta respaldar los roles, sí verificar los permisos tras restaurar. |
| Edge Functions y `pg_cron` | El job `ical-sync-15min` y las funciones son de otras apps; **la definición del job contiene un token**. | Fuera del respaldo del hostal. No se vuelcan `cron`, `vault` ni `realtime`. |
| Variables de Vercel y claves | `SUPABASE_SERVICE_ROLE_KEY`, Turnstile, Resend, etc. | No están en la base: guardar su inventario (solo nombres) aparte. |

Dos niveles de respaldo (el script genera ambos):

- **Completo del proyecto compartido** (`01_…dump`): esquemas `public`, `auth`, `storage`, `supabase_migrations`. Es el único que permite reconstruir el sistema completo, otras apps incluidas.
- **Específico del hostal** (`02_hostal_tablas.dump` + `03_esquema_public.sql`): útil para recuperar datos del hostal sin tocar a las demás. No reconstruye por sí solo autenticación ni Storage.

## 2. Herramientas en este equipo (Windows 11 Home)

| Herramienta | Estado |
|---|---|
| `pg_dump`, `psql`, `pg_restore` | 17.10 en `C:\Program Files\PostgreSQL\17\bin` (compatibles con el servidor 17.6). **Solo cliente**: no hay servidor local (falta `share/`). |
| Supabase CLI | 2.39.2 (scoop). `supabase db dump` usa Docker; no se usa. |
| Docker Desktop | No instalado. |
| GnuPG 2.4.8 / OpenSSL 3.5.4 | Disponibles: cifrado simétrico AES-256. |
| 7-Zip | No. |
| Cifrado de disco/EFS | No disponible (Windows Home): se usa GnuPG + permisos NTFS. |

**Alternativa más simple: `pg_dump` nativo** contra el *Session pooler* (la conexión directa suele requerir IPv6). Necesita la contraseña de la base: se pide por teclado y no se guarda. No hay que restablecerla; si no se recuerda, es una decisión aparte.

## 3. Procedimiento de respaldo

1. Dashboard → *Connect* → copiar **host** y **usuario** del *Session pooler* (el usuario es `postgres.khryuvmashcqwsuhhsdd`). No pegar la contraseña en ningún chat ni archivo.
2. En PowerShell:
   ```powershell
   cd "<repo>\docs\respaldo"
   .\respaldo-hostal.ps1 -DbHost <host-del-pooler> -DbUser postgres.khryuvmashcqwsuhhsdd -Cifrar
   ```
   El script: exige que el usuario termine en la referencia del proyecto; crea `C:\Users\<usuario>\Respaldos-Hostal\hostal_<fecha>` **fuera de Git** con acceso solo para su usuario; vuelca (solo lectura) los dos niveles, esquema, permisos, conteos y el bucket `menu-photos`; escribe `MANIFEST.json` con SHA-256; comprueba que los `.dump` se pueden leer (`pg_restore --list`); y con `-Cifrar` crea `.zip.gpg` (AES-256, la frase se escribe en la ventana de GnuPG).
3. Guardar la frase de cifrado en un gestor de contraseñas, **separada** del archivo.
4. Copiar el `.zip.gpg` a un segundo soporte (disco externo o nube privada). Mientras tanto no se sube nada a servicios externos desde este flujo.
5. Eliminar la carpeta en claro y el `.zip` **solo después** de descifrar una copia y comprobar el manifiesto.
6. Frecuencia: antes de cada cambio de base y, mientras no exista automatización (BD-03), semanal.

No se ha ejecutado todavía el script contra producción (requiere la contraseña); su sintaxis fue verificada.

## 4. Procedimiento de restauración verificable (ensayo BD-04)

Nunca restaurar sobre producción para probar. Destino: **un proyecto Supabase nuevo y vacío** (puede ser Free; hay un cupo de proyectos por organización) o, si no, un PostgreSQL 17 de pruebas.

1. Descifrar: `gpg --decrypt hostal_<fecha>.zip.gpg > hostal_<fecha>.zip` y descomprimir.
2. Verificar integridad: comparar los SHA-256 de `MANIFEST.json` (`Get-FileHash -Algorithm SHA256`).
3. Restaurar el esquema `public` y los datos en el proyecto de prueba (cadena de conexión del nuevo proyecto en `$URL`; la contraseña se escribe al pedirla):
   ```powershell
   pg_restore --list 01_proyecto_public-auth-storage.dump | Out-Null          # legible
   pg_restore -d $URL --no-owner --clean --if-exists -n public 01_proyecto_public-auth-storage.dump
   pg_restore -d $URL --no-owner --data-only --disable-triggers -n auth -n storage -n supabase_migrations 01_proyecto_public-auth-storage.dump
   ```
   Si el proyecto destino ya trae datos en `auth`/`storage`, restaurar con cuidado y revisar los errores de duplicados; lo esperado es que `auth` y `storage` del proyecto nuevo estén vacíos.
4. Archivos de Storage: crear el bucket `menu-photos` (público, 5 MB, `image/jpeg`, `image/png`, `image/webp`) y subir `06_storage_menu-photos\*` (Dashboard o CLI de Storage con `--linked`).
5. Comprobar: `psql $URL -At -F ' | ' -f docs/respaldo/conteos.sql` y comparar con `05_conteos.txt`; ejecutar `supabase/validation/seg01_h01_validacion.sql`; comparar `pg_get_functiondef` y ACL con `03_esquema_public.sql` y `04_permisos_funciones.txt`; iniciar sesión en el panel apuntado al proyecto de prueba con un usuario de prueba.
6. Documentar duración, errores y diferencias. Un respaldo solo cuenta como válido después de este ensayo.

## 5. Advertencias

- Los respaldos contienen datos personales de huéspedes y hashes de contraseña de `auth.users`: tratarlos como secretos. El volcado de `auth` no incluye contraseñas en claro pero sí hashes.
- No incluir respaldos en Git ni en carpetas sincronizadas sin cifrar. `.gitignore` no protege fuera del repositorio: la carpeta de destino debe quedar fuera.
- Restaurar `auth` en otro proyecto no traslada las claves JWT; las sesiones activas se invalidan.
- El plan Free **no** incluye respaldos automáticos ni recuperación a un punto en el tiempo.

## 6. Aplicación controlada de H-01 (sin `db push`, `db reset` ni `migration repair`)

Solo se ejecuta el archivo `supabase/migrations/20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web.sql`; las demás migraciones del repositorio (que no figuran en el historial) **no** se aplican.

1. Respaldo previo hecho y comprobado (sección 3), o aceptación expresa de no tenerlo: H-01 solo cambia permisos y no toca datos.
2. Ejecutar `supabase/validation/seg01_h01_validacion.sql` y guardar el resultado "antes".
3. Ejecutar el archivo completo en el SQL Editor del proyecto `khryuvmashcqwsuhhsdd` (ya trae `begin`/`commit` y comprobaciones internas: si algo no queda como se espera, se revierte solo).
4. Registrar en el historial, con una sola fila (solo documenta lo ya ejecutado):
   ```sql
   insert into supabase_migrations.schema_migrations (version, name, statements)
   -- Antes: select version, name from supabase_migrations.schema_migrations order by version desc limit 3;
   -- La versión coincide con el prefijo del archivo: 20261202230000 (14 dígitos, única y mayor que la última existente, 20261202200236, de otra app).
   -- Si al aplicar ya existe una versión igual o mayor, renombrar el archivo y esta fila a un valor nuevo antes de registrar.
   values ('20261202230000', 'seg01_h01_revocar_ejecucion_rpc_solicitudes_web',
           array['revoke execute ... from public, anon, authenticated; grant execute ... to service_role']);
   ```
5. Repetir la validación y comparar con la columna "después" del propio archivo (usar `acl_ordenada`; los volúmenes de reservas y huéspedes pueden variar por la actividad normal).
6. Comprobar la continuidad sin escribir datos: `GET https://reservaslb.anduschile.com/api/public/health` → `{"ok":true}`; `GET …/api/public/availability?check_in=<fecha futura>&check_out=<fecha posterior>` → 200; `POST …/api/public/reservation-requests` con `{}` → 400 `solicitud_invalida` (no llega a la base). Revisar en los logs de la API de Supabase que no aparezcan llamadas anónimas a `/rest/v1/rpc/hostal_public_create_request`.
7. La próxima solicitud web real debe crearse y notificarse; esa es la prueba de extremo a extremo.
8. Reversión (`supabase/rollback/…`): **vuelve a habilitar la exposición anónima**; no usarla de forma automática ante cualquier incidencia (la API usa `service_role` y no depende de esos permisos).

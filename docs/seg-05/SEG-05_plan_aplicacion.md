# SEG-05 / H-06 — Plan de aplicación, verificación y procedimientos administrativos

Estado al **06/12/2026, cierre en producción**: SEG-05 aplicada en testing (`fswcpfscdanufxqlubut`) y producción (`khryuvmashcqwsuhhsdd`), luego fusionada y desplegada vía PR #16. Prueba autenticada de lectura confirmada por José. §6 conserva las evidencias históricas 33D; §7 registra el cierre definitivo.

## 1. Principio de aislamiento (instancia compartida)

La instancia de Supabase Auth de producción la comparten varias aplicaciones de AndusChile. `auth.users` es una identidad **global**.
Los endpoints ordinarios del hostal:
- **no** borran, bloquean, ni modifican identidades de Auth (credenciales, metadatos, sesiones);
- **solo crean** una identidad nueva (`POST /api/users`) cuando el correo no existe; si ya existe → 409 sin vincular ni cambiar nada;
- retiran el acceso **solo** sobre la fila de `hostal_users` (membresía). `DELETE` elimina la fila o, si está referenciada por una clave foránea (p. ej. `hostal_meal_services.created_by`), la conserva **desactivada**;
- no escriben `user_metadata` global (el rol/nombre autoritativos viven en `hostal_users`).
Prueba de regresión: `tests/seg05-usuarios.test.ts` (la API admin simulada lanza `PROHIBIDO` ante cualquier operación distinta de `createUser`; hay una prueba de código que lo exige).

## 2. Migración SQL (aplicada en testing y producción)

`supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql` · rollback `supabase/rollback/20261205120000_seg05_h06_rollback.sql`.

**Correspondencia de historial (33D):** el archivo local conserva la versión **`20261205120000`**; en testing se registró como **`20261206032641_seg05_h06_proteger_ultimo_superadmin`** (versión `20261206032641`, nombre `seg05_h06_proteger_ultimo_superadmin`). Producción: `20261206042859_seg05_h06_proteger_ultimo_superadmin`. La diferencia de identificadores no implica una migración pendiente: **NO volver a aplicarla en ninguno de los dos entornos**. No se renombró el SQL ni se reparó el historial. El comentario local «NO APLICADA» es histórico y quedó intacto; este documento registra el estado vigente. La continuidad no comparó el cuerpo SQL remoto byte a byte con el archivo local. Antes de automatizar futuras migraciones, conciliar esta correspondencia mediante una revisión específica del historial, sin ejecutar `db push` indiscriminadamente.

Alcance exclusivo: 2 funciones `hostal_guard_*` y 2 triggers sobre `public.hostal_users`. No toca `auth`, `storage`, otras tablas, políticas ni privilegios.
- Precondición: aborta si no hay ningún superadmin activo.
- READ COMMITTED (el de PostgREST/Supabase): garantía por candado consultivo transaccional + recuento posterior.
- REPEATABLE READ / SERIALIZABLE: **rechaza** retirar a un superadmin (fallo seguro, `ultimo_superadmin_aislamiento_no_soportado`).
- Operaciones masivas: rechazadas si dejarían 0 superadmins activos. `TRUNCATE`: **rechazado incondicionalmente** (no depende de ninguna instantánea ni recuento; para mantenimiento excepcional se deshabilita deliberadamente `hostal_users_guard_truncate`).
- **Instalación segura (33C):** la migración corre en `READ COMMITTED` explícito, con `lock_timeout = 5s`, y toma `LOCK TABLE public.hostal_users IN SHARE ROW EXCLUSIVE MODE` **antes** de comprobar la precondición: ninguna escritura concurrente puede colarse entre la comprobación del superadmin activo y la instalación del trigger (las lecturas continúan). Con contención de más de 5 s aborta sin cambios; reintentar en un momento de baja actividad.
- SECURITY DEFINER, `search_path` fijo; EXECUTE revocado a `public/anon/authenticated`.

### Verificación en PostgreSQL aislado

`LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:<puerto>/lbtest_seg05_<sufijo> LB_PSQL=<psql> node tests/db/run-seg05.mjs`
Salida 0 = todo verificado · 1 = fallo · 2 = destino rechazado · 3 = **no ejecutado** (nunca cuenta como aprobado).
Cubre: precondición, **instalación concurrente con dos sesiones** (escritor que ya confirmó → la migración aborta por la precondición; contención > `lock_timeout` → aborta sin cambios; escritor que llega durante la instalación → espera y queda sujeto al trigger), alcance exclusivo (inventario de triggers/funciones/políticas/tablas/privilegios y hash de `auth.users` antes/después), degradar/degradar, eliminar/eliminar, desactivar/eliminar, degradar/desactivar, masivas, RLS, 3 niveles de aislamiento, idempotencia y rollback.

## 3. Orden de despliegue (la API nunca queda expuesta sin su protección SQL)

1. **Respaldo** de `hostal_users` (y de la base, según el procedimiento vigente de BD-02).
2. **Testing (`fswcpfscdanufxqlubut`) — completado en 33D:** migración ya instalada, 2 triggers activos y pruebas reales 39/39, incluidas 30 carreras de los dos últimos superadmins (ver §6). **No reaplicar ni repetir la suite completa** en esta continuidad: las evidencias son suficientes para el cierre documental. Los hashes completos cambiaron durante las pruebas; no usar una igualdad de hashes como conclusión de restauración que no ocurrió.
3. **Producción**: confirmar ≥ 1 superadmin activo (precondición); aplicar **primero la migración**; verificar los 2 triggers; **solo entonces** fusionar/desplegar la API nueva.
   - Si por error se despliega la API sin la migración, el aviso previo funciona pero la carrera sigue abierta (documentado en la prueba «sin el trigger…»).
   - La API antigua con el trigger activo no se rompe: un intento de retirar al último superadmin recibe un error de base.
4. **Reversión**: ver la sección 3.1 (no revertir de forma que queden operativas las rutas vulnerables).

## 3.1. Rollback seguro

Principios (en orden de preferencia):
1. **Rollback de aplicación conservando el trigger.** Si hay que volver a una versión anterior de la API, dejar la migración instalada: el trigger no rompe a la API antigua (solo rechaza dejar 0 superadmins).
2. **No volver a una API anterior a SEG-05** (la que llama a `auth.admin.deleteUser`/`updateUserById` desde `/api/users`) mientras esté desplegable: esa versión puede **eliminar o modificar identidades globales de Auth compartidas con otras aplicaciones** y dejaría operativas las rutas vulnerables. Si no hay alternativa, deshabilitar antes `/api/users` (bloqueo al nivel de la plataforma o un despliegue mínimo que responda 503 en POST/PATCH/DELETE de `/api/users`) y mantener la administración de usuarios por SQL administrativo hasta restaurar una versión segura.
3. **Retirar el trigger solo si es imprescindible** (`supabase/rollback/20261205120000_seg05_h06_rollback.sql`, no cambia datos). Antes de ejecutarlo **bloquear las operaciones de administración de usuarios** (PATCH/DELETE de `/api/users`, y POST si se desea) hasta restaurar la garantía atómica: sin trigger, dos retiradas simultáneas pueden dejar 0 superadmins (documentado en la prueba «sin el trigger…»). Reinstalar la migración (idempotente) en cuanto sea posible.
4. Tras cualquier rollback, verificar: ≥ 1 superadmin activo en `hostal_users`, `auth.users` sin cambios atribuibles al rollback (conteo/hash contra una instantánea inmediatamente anterior a este, separando los efectos de pruebas o autenticación), y los 2 triggers presentes o la administración de usuarios bloqueada.

**Limitación funcional — readmitir usuarios retirados o desactivados.** `DELETE` elimina la membresía (la identidad global sigue existiendo) o, si la fila está referenciada, la conserva desactivada. La API **no** ofrece readmitir: un correo que ya existe como identidad global devuelve 409 en `POST` (no se vincula automáticamente). Procedimiento administrativo seguro, fuera de los endpoints: un administrador, tras comprobar que la identidad es la del usuario correcto, (a) para un usuario conservado desactivado, ejecuta `update hostal_users set is_active = true, role = '<rol>' where supabase_user_id = '<uuid>'`; (b) para uno sin membresía, inserta la fila en `hostal_users` con su `supabase_user_id`. Ambas acciones son solo sobre `hostal_users`; no se toca `auth.users`.

## 4. Casos pendientes de conciliación y procedimientos administrativos (fuera de los endpoints ordinarios)

- **Alta con identidad sin fila:** si `POST` crea la identidad y la inserción en `hostal_users` falla de forma definitiva, **no se borra** la identidad (la compensación automática no es demostrablemente segura en una instancia compartida). Queda en el registro del servidor la línea `[SEG05-RECONCILE] identidad de Auth <uuid> creada SIN fila…`. Procedimiento: un administrador confirma en el panel de Supabase (fecha de creación, correo) que la identidad es la recién creada y que ninguna otra aplicación la usa; entonces la vincula insertando la fila en `hostal_users` o la elimina manualmente. Mientras tanto reintentar con ese correo devuelve 409.
- **Identidades de Auth sin membresía** (resto de bajas del hostal): no se limpian automáticamente. Una identidad solo debe borrarse tras comprobar que ninguna aplicación de la instancia la usa; no se puede inferir desde el hostal.
- **Reactivar** un usuario conservado desactivado (por FK): no existe en la API; requiere SQL administrativo (`update hostal_users set is_active = true …`) hasta que se decida añadirlo al contrato.

## 5. Pendientes separados

- **Contraseñas:** el mínimo sigue en 6 caracteres por compatibilidad (el máximo ahora es 72 **bytes** UTF-8). Fortalecer el mínimo es un pendiente separado; no se cambian contraseñas existentes.
- Desactivar/activar usuarios por la API/UI (`is_active`) no forma parte del contrato actual.
- H-11 (errores internos en otras rutas).

## 6. Cierre de Prompt 33D y revisión de evidencias (06/12/2026)

### 6.1. Resultado aceptado de la segunda corrida

`resultado_u05c_33D.log`: **TOTAL 39 · OK 39 · FALLO 0**. Sus 39 mensajes y modalidades coinciden exactamente con las 39 entradas `ok: true` de `resultados_s05c_33D.json`: **30 API + 5 NAV + 4 DB**. Son 39 comprobaciones agregadas, no 39 solicitudes HTTP. Se revisó el guion sin ejecutarlo y la captura `08_retirar_acceso_mensaje_33D.png`, donde se lee «Acceso al hostal retirado. La cuenta global de acceso no se modificó.».

Cobertura real: aislamiento de las 4 clases de identidad, altas y edición por formulario, retirada de membresía sin alterar Auth, límites UTF-8 (72 bytes aceptados, 74/75 rechazados), cuerpos prohibidos, último superadmin, FK con desactivación, permisos de recepción/housekeeping y acceso sin sesión. El trigger directo rechaza degradación, desactivación y eliminación del único superadmin por REST de servicio (400/400/400; filas sin cambios).

### 6.2. Concurrencia real de los dos últimos superadmins

La distribución detallada está en el **log**, no en un campo de distribución del JSON:

| Operaciones | Rondas | HTTP observados | Superadmins activos al terminar cada ronda |
|---|---:|---|---:|
| PATCH/PATCH | 10 | 200+409 | 1 |
| PATCH/DELETE | 9 | 200+409 | 1 |
| PATCH/DELETE | 1 | 200+403 | 1 |
| DELETE/DELETE | 10 | 200+409 | 1 |

Nunca se observaron 0 superadmins activos ni respuestas 500. El 403 es compatible con una solicitud cuyo actor perdió su rol antes de comprobar permisos (`requirePermission` consulta la membresía activa); no se convierte documentalmente en 409 ni se atribuye al trigger sin trazas individuales. El contador de restauración de PRIMARY registra 5 reconstrucciones en esta segunda carrera.

Hay **otra** prueba de 10 ediciones concurrentes del mismo usuario: 5 × 200/409 → housekeeping, 3 × 200/200 → superadmin y 2 × 409/200 → superadmin. No es la carrera de los dos últimos superadmins. Su aserción comprueba las combinaciones agregadas de respuestas y rol final; la evidencia no registra una cronología individual para reconstruir las intercalaciones con 200+200.

### 6.3. Primera corrida y límites del guion

`resultado_u05c_33D_corrida1_incidencias_script.log` conserva **TOTAL 38 · OK 35 · FALLO 3**. El guion no capturó el mensaje transitorio; las otras dos aserciones incluyeron 8 rondas `PATCHOFF/PATCHOFF` con `is_active` (campo prohibido en PATCH), que devolvieron 400+400 y mantuvieron 2 superadmins. No se observó pérdida del último superadmin. El guion final espera el mensaje y sus 30 rondas usan solo las tres combinaciones del contrato. La primera corrida no se oculta ni cuenta como aprobada.

La comprobación final de limpieza del guion verifica conteos, 1 superadmin y un prefijo S05B en `hostal_users`, aunque sus datos son S05C; no compara todas las filas ni demuestra ausencia de residuos S05C en Auth. La frase del log «estado inicial restaurado» tiene ese alcance limitado. La verificación posterior comunicada en la continuidad aporta la comprobación específica de originales y residuos de §6.4. No se ejecutó otra suite, build, test unitario ni consulta remota en este cierre exclusivamente documental.

### 6.4. Estado final de testing y trazabilidad de la restauración

Según la **verificación posterior de ChatGPT en Supabase informada en el traspaso**, no una nueva consulta de esta continuidad:

- 3 usuarios originales activos y con sus roles correctos.
- 3 identidades Auth originales correspondientes a sus UUID y correos iniciales.
- 0 usuarios S05C residuales; 0 servicios de comidas S05C residuales; 1 servicio de comidas preexistente.
- 2 triggers SEG-05 activos: `hostal_users_guard_last_superadmin` y `hostal_users_guard_truncate`.
- El superadmin original conserva sus datos funcionales, pero su fila fue reconstruida y cambiaron `created_at` y `updated_at`.
- Cambiaron los hashes completos de Auth y `hostal_users`. **No afirmar restauración byte a byte de ambas tablas.** No se corrigieron artificialmente fechas ni metadatos.

### 6.5. Servidor local y archivos de evidencia

El puerto 3100 no tenía listener en WSL; sí en Windows, PID **23080**, con `start-server.js` de `hostal-app-seg05`. Su padre **22852** ejecutaba `next dev -p 3100`; el lanzador de Claude (`start.mjs`) configuraba el proyecto de testing. Tras revalidar PID, comando y parentesco, la detención se dirigió a esa CLI y su árbol. La comprobación posterior confirmó puerto 3100 libre en Windows y WSL y ausencia de los procesos servidor/CLI. No se detuvieron servidores de otros worktrees ni se inició otro servidor.

Evidencia externa al repositorio en `../_evidencia_seg05/`, conservada sin modificaciones ni incorporación de credenciales al commit. SHA-256 calculados en esta revisión:

| Archivo | SHA-256 |
|---|---|
| `u05c.mjs` | `b78b07cdb2903181322dbdaf249f40eaf0b912ced15743d69c12321801c722e9` |
| `resultado_u05c_33D.log` | `9170cc2a820c4545555c80b7a35743383c6dbc16b91d2ac85012936776580aad` |
| `resultado_u05c_33D_corrida1_incidencias_script.log` | `00f36056c38adc9511e78dd2ae9308a2ef05b3c9cfe0c91fe9a5ae23bf064c6b` |
| `resultados_s05c_33D.json` | `67a7768e22a45d6ff2756be8e99a7fcb043a3a8153a02be053af40c47c817352` |
| `08_retirar_acceso_mensaje_33D.png` | `166e6a82fd00846b001c9c4a581e7e9387e3cf3889587cfa7005168550450b24` |

### 6.6. Dictamen y siguiente prioridad

**APTO técnico condicionado para publicación de SEG-05**, según las evidencias de testing disponibles y con los límites de §6.3–6.4. **NO APTO para despliegue inmediato sin cumplir §3:** revisión independiente del código, autorización y respaldo de producción, precondición de superadmin, migración en producción, verificación de los 2 triggers antes de publicar la API y smoke test autenticado posterior. No hay certificación de producción en este cierre.

Esta continuidad solo cambia `MEJORAS_PENDIENTES.md` y este plan y crea un commit local documental. No reaplica la migración de testing, modifica código funcional, restaura metadatos, hace push, PR, merge ni despliegue. **Prompt 34 — Separación de Loreto Belén a un proyecto Supabase independiente** se mantiene como siguiente prioridad técnica; no iniciado aquí.


## 7. Cierre en producción — 06/12/2026

- Autorizaciones separadas de José: respaldo/migración, luego fusión/despliegue. Respaldo BD-02 `hostal_2026-12-06_0122.zip.gpg` generado con seis etapas, manifiesto y `pg_restore --list`; no verificado descifrado, segunda copia ni restauración integral en esta intervención.
- Migración exacta del PR (blob `6eeb1cbccabeb8b013cd9e23791360ab45b7049d`), historial producción `20261206042859`. Dos funciones y dos triggers activos sobre `hostal_users`, definiciones y ACL iguales a testing, EXECUTE denegado a anon/authenticated. No reaplicar ni reparar historial indiscriminadamente.
- Antes/después y tras despliegue: 4 membresías, 2 superadministradores, 62 identidades globales; huellas completas de ambas tablas idénticas. Huellas de funciones/triggers ajenos, políticas, privilegios por defecto y ACL/RLS de relaciones también idénticas tras migración. No se escribieron usuarios reales de prueba.
- PR #16 fusionado: `30f10b46d2667d8798c9ac4ab9d5ba7c915c753b`, Vercel `dpl_3tnPr7WPtji31QjFMQgnhxeYtwqD` READY, dominio `reservaslb.anduschile.com`; sin errores/fatales en la consulta inicial (no certifica ausencia futura).
- José confirmó el smoke test autenticado de lectura en /panel/usuarios: cuatro usuarios, dos superadmins y dos recepción. No se probaron altas, bajas o degradaciones reales en producción; quedaron validadas en testing. H-06 cerrado en su alcance.
- Prompt 34A: inventario y plan en `docs/lb-34/PLAN_SEPARACION_SUPABASE.md`. Ningún cambio de producción adicional.

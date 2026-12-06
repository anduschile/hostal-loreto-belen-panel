# SEG-05 / H-06 — Plan de aplicación, verificación y procedimientos administrativos

Estado: **propuesta para revisión independiente. Nada se ha aplicado a ningún Supabase remoto.**

## 1. Principio de aislamiento (instancia compartida)
La instancia de Supabase Auth de producción la comparten varias aplicaciones de AndusChile. `auth.users` es una identidad **global**.
Los endpoints ordinarios del hostal:
- **no** borran, bloquean, ni modifican identidades de Auth (credenciales, metadatos, sesiones);
- **solo crean** una identidad nueva (`POST /api/users`) cuando el correo no existe; si ya existe → 409 sin vincular ni cambiar nada;
- retiran el acceso **solo** sobre la fila de `hostal_users` (membresía). `DELETE` elimina la fila o, si está referenciada por una clave foránea (p. ej. `hostal_meal_services.created_by`), la conserva **desactivada**;
- no escriben `user_metadata` global (el rol/nombre autoritativos viven en `hostal_users`).
Prueba de regresión: `tests/seg05-usuarios.test.ts` (la API admin simulada lanza `PROHIBIDO` ante cualquier operación distinta de `createUser`; hay una prueba de código que lo exige).

## 2. Migración SQL (propuesta)
`supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql` · rollback `supabase/rollback/20261205120000_seg05_h06_rollback.sql`.
Alcance exclusivo: 2 funciones `hostal_guard_*` y 2 triggers sobre `public.hostal_users`. No toca `auth`, `storage`, otras tablas, políticas ni privilegios.
- Precondición: aborta si no hay ningún superadmin activo.
- READ COMMITTED (el de PostgREST/Supabase): garantía por candado consultivo transaccional + recuento posterior.
- REPEATABLE READ / SERIALIZABLE: **rechaza** retirar a un superadmin (fallo seguro, `ultimo_superadmin_aislamiento_no_soportado`).
- Operaciones masivas y `TRUNCATE`: rechazadas si dejarían 0 superadmins activos.
- SECURITY DEFINER, `search_path` fijo; EXECUTE revocado a `public/anon/authenticated`.

### Verificación en PostgreSQL aislado
`LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:<puerto>/lbtest_seg05_<sufijo> LB_PSQL=<psql> node tests/db/run-seg05.mjs`
Salida 0 = todo verificado · 1 = fallo · 2 = destino rechazado · 3 = **no ejecutado** (nunca cuenta como aprobado).
Cubre: precondición, alcance exclusivo (inventario de triggers/funciones/políticas/tablas/privilegios y hash de `auth.users` antes/después), degradar/degradar, eliminar/eliminar, desactivar/eliminar, degradar/desactivar, masivas, RLS, 3 niveles de aislamiento, idempotencia y rollback.

## 3. Orden de despliegue (la API nunca queda expuesta sin su protección SQL)
1. **Respaldo** de `hostal_users` (y de la base, según el procedimiento vigente de BD-02).
2. **Testing (`fswcpfscdanufxqlubut`)**: aplicar la migración; comprobar `select tgname from pg_trigger where tgname like 'hostal_users_guard%'` (2 filas) y que `auth.users` no cambió (conteo y hash); repetir las pruebas funcionales (`u05b`) y una carrera real de dos degradaciones simultáneas (esperado: una 200 y una 409; nunca 0 superadmins).
3. **Producción**: confirmar ≥ 1 superadmin activo (precondición); aplicar **primero la migración**; verificar los 2 triggers; **solo entonces** fusionar/desplegar la API nueva.
   - Si por error se despliega la API sin la migración, el aviso previo funciona pero la carrera sigue abierta (documentado en la prueba «sin el trigger…»).
   - La API antigua con el trigger activo no se rompe: un intento de retirar al último superadmin recibe un error de base.
4. **Reversión**: rollback SQL (no cambia datos). La API conserva su comprobación previa.

## 4. Casos pendientes de conciliación y procedimientos administrativos (fuera de los endpoints ordinarios)
- **Alta con identidad sin fila:** si `POST` crea la identidad y la inserción en `hostal_users` falla de forma definitiva, **no se borra** la identidad (la compensación automática no es demostrablemente segura en una instancia compartida). Queda en el registro del servidor la línea `[SEG05-RECONCILE] identidad de Auth <uuid> creada SIN fila…`. Procedimiento: un administrador confirma en el panel de Supabase (fecha de creación, correo) que la identidad es la recién creada y que ninguna otra aplicación la usa; entonces la vincula insertando la fila en `hostal_users` o la elimina manualmente. Mientras tanto reintentar con ese correo devuelve 409.
- **Identidades de Auth sin membresía** (resto de bajas del hostal): no se limpian automáticamente. Una identidad solo debe borrarse tras comprobar que ninguna aplicación de la instancia la usa; no se puede inferir desde el hostal.
- **Reactivar** un usuario conservado desactivado (por FK): no existe en la API; requiere SQL administrativo (`update hostal_users set is_active = true …`) hasta que se decida añadirlo al contrato.

## 5. Pendientes separados
- **Contraseñas:** el mínimo sigue en 6 caracteres por compatibilidad (el máximo ahora es 72 **bytes** UTF-8). Fortalecer el mínimo es un pendiente separado; no se cambian contraseñas existentes.
- Desactivar/activar usuarios por la API/UI (`is_active`) no forma parte del contrato actual.
- H-11 (errores internos en otras rutas).

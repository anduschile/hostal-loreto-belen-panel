-- LB-COORD-23: addendum de corrección al rollback completo (deshacer 1→2→3→4) de LB-RELEASE-04
-- contra producción real (uwvwxrjmbmpxvmjfltvr).
--
-- Hallazgo: verificado en vivo (2026-12-24) vía pg_get_functiondef + pg_proc.proacl que la
-- función hostal_public_create_request HOY en producción tiene proacl = '{postgres=X/postgres}':
-- NINGÚN rol (ni siquiera service_role) tiene execute concedido explícitamente. Las migraciones
-- 2 y 4 hacen "grant execute ... to service_role" presentándolo como una RE-AFIRMACIÓN de un
-- permiso ya existente -- pero en producción real ese grant NO existe todavía: aplicar las
-- migraciones lo CREA por primera vez.
--
-- Consecuencia: los bloques de rollback ya escritos dentro de las migraciones 2, 3 y 4 (cada uno
-- termina re-otorgando execute a service_role) son correctos para deshacer SOLO esa migración
-- individual dentro de una secuencia donde el resto sigue aplicado. Pero si se deshacen las 4
-- migraciones EN CONJUNTO (reversión completa 4→3→2→1) para volver exactamente al estado de
-- producción previo a cualquiera de ellas, falta un paso final explícito que NINGÚN rollback
-- documentado incluye: revocar el execute de service_role sobre
-- hostal_public_create_request, para restaurar el ACL original de un único rol con privilegio
-- (postgres, el owner) y ninguno más.
--
-- Este addendum NO reemplaza los rollbacks ya escritos en cada migración: se ejecuta DESPUÉS de
-- aplicar, en orden, los 4 rollbacks individuales (el de la migración 4, luego 3, luego 2; la
-- migración 1 no tiene rollback de permisos sobre esta función, no la toca). Orden de reversión
-- verificado: 4 → 3 → 2 → 1 (cada rollback depende únicamente de objetos que la migración
-- anterior en ese orden ya dejó en su lugar; no se detectaron dependencias cruzadas adicionales
-- entre las 4 migraciones más allá de las ya documentadas en sus propios encabezados).
--
-- NO SE EJECUTA AUTOMÁTICAMENTE. Preparado para revisión humana antes de cualquier migración
-- productiva. No toca datos, solo el ACL de una función.

begin;

revoke execute on function public.hostal_public_create_request(
  date, date, text, integer, integer, text, text, text, text, text, integer, text
) from service_role;

commit;

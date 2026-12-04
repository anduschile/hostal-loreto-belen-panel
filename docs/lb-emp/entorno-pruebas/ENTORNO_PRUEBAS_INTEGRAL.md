# Entorno integral de pruebas (Auth + PostgREST + PostgreSQL) para LB-EMP

Objetivo: probar la aplicación REAL en un navegador contra una base REAL de Supabase **aislada** (`anduschile-testing`, ref `fswcpfscdanufxqlubut`, plan Free), con cuentas y datos ficticios. No se simula Supabase. Producción (`khryuvmashcqwsuhhsdd`) solo se lee; Artebrisa (`ntaobqzmlkfnsskidhth`) no se toca.

## Cómo se montó (procedimiento real, 2026-12-04)

1. **Verificar el destino.** Antes de cualquier escritura, comprobar que el ref del proyecto es `fswcpfscdanufxqlubut` (`get_project` o la URL del dashboard). El conteo de registros no es protección suficiente.
2. **Esquema mínimo, no el volcado completo.** El respaldo del 2-dic (`03_esquema_public.sql`, 120 tablas de todas las apps) **no sirve tal cual**: es anterior a H-01 y SEG-03B. Se filtró a lo que necesita el hostal (`hostal_*` + `handle_updated_at`: 20 tablas, 6 funciones, 1 trigger, índices) y luego se aplicaron a mano en el SQL Editor `supabase/migrations/20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web.sql` (H-01) y `docs/seg-03b/01_rls_cotizaciones.sql` (SEG-03B). Se comparó con producción en solo lectura (columnas, restricciones, índices, ACL de tablas/secuencias/funciones, RLS, políticas): idéntico. Las únicas diferencias de huella en funciones fueron saltos de línea CRLF/LF.
3. **Usuarios de Auth ficticios** (`superadmin@`, `recepcion@`, `housekeeping@prueba.invalid`): `crear_usuarios_ficticios.mjs` con `TEST_SUPABASE_URL`, `TEST_SERVICE_ROLE_KEY` y `TEST_PASSWORD` (el script rechaza las URL de producción y Artebrisa). La clave de prueba se obtiene con `supabase projects api-keys --project-ref fswcpfscdanufxqlubut` y la contraseña se genera localmente; ambas viven solo en `.env.test.local` (ignorado por git). Nunca en chat, docs ni commits.
4. **Datos ficticios:** `seed_ficticio.sql` (3 usuarios del panel, 6 habitaciones, 3 empresas, 5 huéspedes, reservas `PRB-001..010` con fechas relativas a hoy en `America/Punta_Arenas`, acompañantes identificados y pendientes). Se niega a correr con más de 50 reservas o sin los 3 usuarios. Si el día cambió desde la carga, `refrescar_fechas.sql` reancla las fechas.
5. **Compatibilidad previa a E01** con `LB_EMP_DOC_CONTROL=0`: `e2e/t1.mjs` recorre login, dashboard, empresas, reservas, Libro del Día, cotizaciones, housekeeping, calendario, usuarios y documentos con los 3 perfiles (sin 5xx ni tablas faltantes).
6. **E01** (`docs/lb-emp/migraciones/E01_empresas_control_documental.sql`) y **`E01_verificacion_posterior.sql`** ejecutados a mano en el SQL Editor de testing. No se aplican las migraciones 02 ni 03 de LB-COT-02. Resultado final 37/37 (ver la sección siguiente sobre el ajuste de permisos).
7. **App local** con `.env.test.local` (URL/anon/service_role de testing, `LB_EMP_DOC_CONTROL=1`, `QUOTES_EMAIL_MODE=off`, sin `RESEND_API_KEY`):
   `set -a; . ./.env.test.local; set +a; unset TEST_PASSWORD; npx next dev -p 3100` y abrir http://localhost:3100.

## Pruebas de navegador (Playwright + Edge headless)

`npm i --no-save playwright-core` y, desde la raíz del repo: `node docs/lb-emp/entorno-pruebas/e2e/<script>.mjs` (las capturas salen en `caps/`; `LB_BROWSER` cambia el navegador). Los guiones son la secuencia ejecutada y **no son idempotentes** (E01 deja las referencias como historial inmutable): para repetirlos desde cero hace falta un proyecto de pruebas nuevo. Capturas necesarias para la documentación en `capturas/`; el resto de la evidencia queda fuera del repositorio.

Orden: `t1` (previa a E01) → `t2d` (persistencia de la configuración; la configuración se hizo por el modal de Empresas) → `t3` (incorporar vigentes) → `t5` (actualización periódica, documentos) → `t6a`/`t6b` (check-out completo y con pendientes, alertas) → `t7c` (cambio de empresa, ingreso histórico) → `t8`/`t9` (recepción y housekeeping).

## Reutilizar el entorno

- Free pausa el proyecto tras 7 días sin actividad: reactivar desde el dashboard.
- Antes de probar otro día: `refrescar_fechas.sql` en el SQL Editor de testing.
- Si el proyecto debe repetirse: crear otro proyecto de pruebas (no el de producción ni Artebrisa) y seguir el procedimiento; nunca reutilizar claves.

## Repetir las pruebas con datos ficticios nuevos (sin borrar el historial)

E01 conserva referencias, eventos y condiciones como historial inmutable y `service_role` no puede borrarlos; **no se limpia nada ni se hace rollback**. Para repetir:
1. SQL Editor de testing (confirmar el ref `fswcpfscdanufxqlubut`): editar `v_t` en `nueva_tanda_ficticia.sql` (T2 ya existe; usar T3, T4...) y ejecutarlo. Crea 2 empresas, 4 habitaciones y 4 reservas `PRB-<tanda>-01..04` (salida hoy, salida mañana con acompañante pendiente, futura, 2 pasajeros).
2. Si pasó algún día desde la carga: `refrescar_fechas.sql` (reancla todas las reservas `PRB-%`).
3. Repetir los pasos de navegador sobre las empresas y reservas de la tanda nueva (configuración por el modal de Empresas, incorporación, documentos, check-out, cambio de empresa, ingreso histórico). Los guiones de `e2e/` apuntan a `PRB-001..010`: adaptar los códigos y los nombres de empresa de cada guion (`resId("PRB-...")`, `Condiciones de ...`).
4. El ingreso histórico por el formulario real está en `e2e/h2_ingreso_historico_formulario.mjs` (cambiar las fechas y el huésped para no coincidir con reservas previas) y `e2e/h4_historico_persistencia.mjs`.

## Cierre técnico del Prompt 30 (2026-12-04)

- Testing `fswcpfscdanufxqlubut`: esquema mínimo + H-01 + SEG-03B verificados contra producción (solo lectura); E01 aplicada a mano en una transacción, verificación posterior **37/37** tras el ajuste de permisos; migraciones 02 y 03 **no** aplicadas; producción y Artebrisa sin cambios.
- Navegador real (3 perfiles): configuración de empresas, OC/HES alternativos, CECO común e individual, registro e invalidación de referencias, incorporación de vigentes, alertas, actualización periódica, check-out completo y con pendientes, alertas tras la salida, cambio de empresa (salida próxima y lejana), facturación pendiente, ingreso histórico (permitido con salida anterior a hoy; rechazado con salida de hoy o futura), permisos de recepción y housekeeping. El ingreso histórico se verificó **desde el formulario real**: al guardar sin motivo el servidor responde 409 y aparece el campo «Motivo del ingreso histórico»; con motivo guarda (200), queda en el historial (`historical_entry`) y persiste tras recargar.
- Regresión: unitarias 349/349; base aislada de LB-EMP 367/367; composición con LB-COT-02 y SEG-03B (02 y 03 solo en la base aislada) 665/665; `next build` correcto.
- Evidencia: 31 capturas locales fuera del repositorio (carpeta `Evidencia-Prompt30` del usuario); en el repositorio solo las 4 de `capturas/`.

### Limitaciones restantes
- El cambio de empresa se ejecutó con `fetch` autenticado (ruta, sesión y permisos reales), no con el formulario de edición.
- Los guiones de `e2e/` son la secuencia ejecutada, no son idempotentes y requieren `npm i --no-save playwright-core`.
- El check-out por el formulario de edición de reservas (`doc_review` en el PUT) no se recorrió en pantalla; sí el de Libro del Día.
- `tsc` conserva 10 errores y ESLint errores `no-explicit-any` que ya existían en la rama (en `CompanyTermsModal.tsx`, los mismos 4 que en `HEAD`).
- **Pendiente de Fernando:** las 20 estadías corporativas en casa con estado `pending` (origen web) quedan fuera del control; no se cambió esa lógica.
- **Hallazgo para LB-COT-02 (no modificado):** con los privilegios por defecto de Supabase, `service_role` hereda escritura directa sobre las tablas que crearía la migración 02 y `42_privileges.sql` («los tokens solo se escriben mediante las RPC») falla. En la base aislada sin esos privilegios pasa; en Supabase real habría que revocarlos expresamente antes de aplicar 02/03.

## Incidencias reales halladas en esta validación

1. **Permisos de funciones (E01, sección 9)**: B3 daba 26 en vez de 18 (ver más abajo). Corregido en E01 y con ajuste para testing.
2. **`CompanyTermsModal`: marcar un documento en un grupo nuevo lanzaba `groups[gi] is not iterable`** y rompía la página de Empresas, de modo que no se podía configurar ninguna empresa con documentos. Corregido (`groups[gi] ?? []`).
3. **`CompanyTermsModal`: «Guardar condiciones» siempre respondía 400** (`Unrecognized key: "updated_at"`): la lectura devuelve `updated_at` y el modal lo reenviaba al PUT estricto. Corregido (se excluye del cuerpo).
Ninguna de las dos últimas la detectaban las pruebas unitarias ni las de base de datos; solo apareció en el navegador real.

## Diferencia entre PostgreSQL aislado y Supabase real: privilegios por defecto de funciones

En Supabase, el esquema `public` tiene `ALTER DEFAULT PRIVILEGES` (dueños `postgres` y `supabase_admin`) que conceden `EXECUTE` sobre **toda función nueva** a `anon`, `authenticated` y `service_role` (en tablas y secuencias, también). Una base PostgreSQL aislada no los tiene.

Consecuencia observada en testing (2026-12-04): la sección 9 de E01 revocaba a `PUBLIC, anon, authenticated` pero no a `service_role`, así que 8 funciones internas (triggers y auxiliares) quedaron ejecutables por `service_role` y la comprobación B3 dio 26 en vez de 18 (36/37). La suite aislada no lo detectaba porque no replicaba esos privilegios.

Medidas:
- `E01_empresas_control_documental.sql` (sección 9) revoca expresamente `EXECUTE` a `service_role` en las 8 internas. Los triggers y las RPC `SECURITY DEFINER` siguen funcionando: corren como dueño y los triggers no exigen `EXECUTE` al dispararse.
- `E01_ajuste_permisos_testing.sql`: corrección transaccional e idempotente para una base donde E01 ya estaba aplicada (falla si E01 no está; se deshace si el resultado no es 18 / 0).
- `tests/db/01_privilegios_supabase.sql` replica los privilegios por defecto en la suite aislada (`run-emp.mjs`); con ellos la regresión reproduce el 26 y el ajuste lo lleva a 18.
- Regla general: toda migración que restrinja funciones debe revocar a `service_role` lo que no deba ejecutar, no solo a `PUBLIC/anon/authenticated`.

# SEG-03B — Protección de acceso directo a cotizaciones

**Estado: CERRADO Y VALIDADO EN PRODUCCIÓN (3-dic-2026).** Integrada en `master` mediante el PR #13 (commit `4911f260baa5a784cfd6926cb2f4ddd1760b90a3`), desplegada en Vercel y **aplicada manualmente** en Supabase (ver §7). Intervención independiente: no depende de LB-COT-02 ni de ningún cambio de código.

## 1. Hallazgo (consulta de solo lectura a producción, 3-dic-2026)
- `hostal_quotes` tiene la política `quotes_all` (`FOR ALL`, rol `authenticated`, `using/with check hostal_is_panel_user()`): **cualquier usuario activo del panel, también `housekeeping`, puede leer, insertar, actualizar y borrar cotizaciones directamente contra PostgREST con su JWT**, saltándose la matriz de permisos H-03 y las reglas de las rutas `/api`.
- `authenticated` tiene todos los privilegios de tabla (incluido `TRUNCATE`, que no está sujeto a RLS) sobre `hostal_quotes`, `hostal_quote_rates` y `hostal_quote_settings`. `anon` no tiene privilegios. RLS está activo en las tres.
- En el código publicado (`master`) **ningún componente consulta estas tablas con un cliente autenticado**: el único acceso es `src/lib/quotes/repository.ts` con el cliente de servidor (`service_role`). El cliente de navegador (`AuthContext`) solo usa `supabase.auth.*` y llama a `/api/me`. Por eso retirar el acceso de `authenticated` no cambia ninguna pantalla ni ruta.

## 2. Qué hace (`01_rls_cotizaciones.sql`, solo estas tres tablas y su secuencia)
1. Elimina las políticas permisivas (`quotes_all`, `quote_rates_*`, `quote_settings_*`) con `drop policy if exists`.
2. `REVOKE ALL` de las tres tablas y de `hostal_quote_number_seq` a `anon`, `authenticated` y `public`.
3. `GRANT select, insert, update, delete` (y uso de la secuencia) a `service_role`.
4. Mantiene RLS activo: sin políticas para clientes = acceso denegado.

**No toca:** privilegios globales ni por defecto, otras tablas, políticas de otras aplicaciones, `hostal_is_panel_user` / `hostal_is_superadmin` (otras políticas pueden depender de ellas). Es idempotente (se puede ejecutar dos veces) y transaccional.

## 3. Pruebas (base aislada; `LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54329/lbcot_test node tests/db/run-seg03b.mjs`)
172 comprobaciones, 0 fallidas:
- **Antes** (réplica del estado de producción): el hueco existe (8 comprobaciones: recepción, superadmin y housekeeping escriben/borran/truncan directo).
- **Compatibilidad con el código publicado:** las consultas y escrituras que hace el servidor (listado, conteos, creación y edición de borradores, envío y reenvío, cambios manuales de estado, tarifas y ajustes; reservas, estado de habitaciones, disponibilidad y solicitud pública) funcionan igual **antes y después** de la 01 con el rol `service_role` (21 comprobaciones ×2).
- **Después:** recepción, superadmin y housekeeping autenticados no leen ni escriben las tres tablas ni la secuencia (incluido `TRUNCATE`); usuario inactivo y `anon` tampoco; `service_role` conserva el acceso; las funciones helper y las demás tablas no cambian (61 comprobaciones ×2, la segunda tras re-ejecutar el script).

## 4. Procedimiento de aplicación (lo ejecuta una persona autorizada; nada de esto se hizo)
1. **Antes (solo lectura)** — guardar el resultado:
   ```sql
   select tablename, policyname, cmd, roles from pg_policies where schemaname='public' and tablename in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings');
   select grantee, table_name, privilege_type from information_schema.role_table_grants where table_schema='public' and table_name in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings') and grantee in ('anon','authenticated','PUBLIC') order by 1,2,3;
   ```
2. Aplicar `01_rls_cotizaciones.sql` primero en una copia o rama de base de datos (Preview) y repetir las comprobaciones; después en producción, fuera de horas de uso.
3. **Después (solo lectura):** las políticas listadas deben ser 0 y los privilegios de `anon`/`authenticated`/`PUBLIC` sobre las tres tablas, 0 filas.
4. **Verificación manual con el código publicado:** con un usuario de recepción y uno superadmin: abrir Cotizaciones, crear un borrador, editar, descargar el PDF, enviar a un correo de prueba, cambiar un estado; abrir Tarifas del cotizador (superadmin). Con housekeeping: confirmar que no ve Cotizaciones (H-03) — y que un acceso directo a PostgREST con su JWT devuelve vacío o 401/403.
5. Si algo del panel dejara de funcionar, **no revertir**: revisar primero los registros de la ruta afectada; el único acceso legítimo es el servidor con `service_role`.

## 5. Reversión (solo incidencia verificada y con aprobación expresa)
El bloque `ROLLBACK` al final del SQL recrea las políticas y los privilegios anteriores, es decir, **reabre el hueco**. No se ejecuta automáticamente ni como parte de ningún otro rollback (tampoco el de LB-COT-02). Ante una incidencia es preferible corregir hacia adelante.

## 6. Independencia
No depende de LB-COT-02. LB-COT-02 solo lo recomienda como primer paso porque sus tablas nuevas nacen ya sin acceso para clientes. El mismo archivo vive en ambas ramas con contenido idéntico, de modo que la fusión de ambas no genera conflicto.

## 7. Cierre definitivo (3-dic-2026)
**Aplicación.** El archivo `01_rls_cotizaciones.sql` (sin modificaciones respecto del integrado en el PR #13) se ejecutó **manualmente en el SQL Editor** de Supabase, proyecto `khryuvmashcqwsuhhsdd`. Resultado: *Success. No rows returned.* **No se aplicó con `supabase db push` ni con la integración Supabase–GitHub, y no figura en `supabase_migrations.schema_migrations`** (se registrará al conciliar el historial: hallazgo **H-17**; no se modificó el historial).

**Respaldo previo.** `hostal_2026-12-02_2247.zip.gpg` (procedimiento `docs/respaldo/respaldo-hostal.ps1`): integridad de 10 archivos comprobada con el manifiesto SHA-256; cobertura de las tres tablas, políticas, privilegios y la secuencia verificada en los dos volcados; descifrado AES-256 satisfactorio y SHA-256 del ZIP original y del descifrado idénticos; copia temporal eliminada. **Pendientes (proyecto de infraestructura y respaldos):** restauración completa BD-04 y verificación independiente de la copia remota.

**Verificación posterior (solo lectura).**
| Comprobación | Antes | Después |
|---|---|---|
| Filas `hostal_quotes` / `rates` / `settings` | 23 / 4 / 1 | 23 / 4 / 1 |
| `hostal_quote_number_seq.last_value` | 24 | 24 |
| RLS activo (3 tablas) | sí | sí |
| Políticas sobre las 3 tablas | 5 permisivas | 0 |
| `anon`, privilegios de tabla/columna | ninguno | ninguno |
| `authenticated`, privilegios de tabla/columna | los 7 (incluido TRUNCATE) | ninguno |
| PUBLIC | ninguno | ninguno |
| `anon`/`authenticated` sobre la secuencia | SELECT, UPDATE, USAGE | ninguno |
| `service_role`, tablas y secuencia | conserva | conserva |
| Acceso efectivo de clientes (`SELECT` en transacción de solo lectura) | permitido a `authenticated` | SQLSTATE 42501 (`authenticated` y `anon`) |
| Lectura con `service_role` | 23 / 4 / 1 | 23 / 4 / 1 |
Las comprobaciones usaron `has_table_privilege`, `has_any_column_privilege`, `has_sequence_privilege` y `aclexplode`; **nunca `nextval`/`setval`** (los incrementos de secuencias no se revierten). No se detectaron cambios inesperados en las demás estructuras comprobadas (reservas, huéspedes, funciones helper, historial de migraciones). `service_role` conserva además `TRUNCATE`/`REFERENCES`/`TRIGGER` por defecto de Supabase (el script no los otorga ni los revoca; es solo servidor).

**Pruebas funcionales en producción: 8/8.** Recepción: listado, consulta, descarga de PDF, formulario de nueva cotización sin guardar, y `/api/quote-rates` denegado. Superadministrador: tarifas, configuración, sin errores inesperados en consola. Evidencia: PDF de COT-0022 generado correctamente (no se incorpora al repositorio).

**Dictamen final: SEG-03B CERRADO Y VALIDADO EN PRODUCCIÓN.**

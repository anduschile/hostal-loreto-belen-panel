# LB-35 — Resultados de pruebas (local, 7-dic-2026)

- `npm test`: **456 pruebas, 456 aprobadas, 0 fallidas** (incluye 5 archivos ical nuevos y los inventarios de permisos/rutas/rpc ajustados). Log: `lb35-entrega/log_npm_test.txt`.
- `node tests/db/run-ical.mjs` (PostgreSQL 19 local descartable, embedded-postgres, puerto 54335, base `lbtest_ical_b`): **151 comprobaciones correctas, 0 fallidas** (84 SQL + 46 integración + alcance, concurrencia, rollback y reinstalación). Log: `lb35-entrega/log_test_db_ical.txt`.
- Nota de honestidad: en una primera ejecución del runner de BD, el proceso terminó con código 1 durante la concurrencia (b), sin imprimir error; no se reprodujo. La repetición inmediata dio 151/151. Si reaparece, revisar el temporizado de las sesiones psql (esperas de 500 ms/2 s) en `tests/db/run-ical.mjs`.
- Verificación de mutación (sesión anterior): romper la guarda de feed vacío hace fallar la prueba.
- `tsc`: solo errores preexistentes. ESLint del código nuevo en `src`: limpio.
- No se hizo ninguna petición de red real, reserva real ni envío de correo. Producción, Supabase remoto, Vercel y los worktrees LB-34/EMP/COT/seguridad no se tocaron.
- Los Postgres de Windows (17/18) instalados no tienen `share/`, por eso se usó embedded-postgres.

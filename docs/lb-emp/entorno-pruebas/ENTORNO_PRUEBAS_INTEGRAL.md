# Entorno integral de pruebas (Auth + PostgREST + PostgreSQL) para LB-EMP

Objetivo: probar la aplicación REAL en un navegador contra una base REAL de Supabase **aislada**, con cuentas y datos ficticios. No se simula Supabase.
Requisitos del encargo: sin proyecto de pago, sin tocar ni reutilizar Artebrisa (`ntaobqzmlkfnsskidhth`, hoy pausado), sin datos personales de producción, migraciones solo sobre la base de pruebas.

## Comparación

| | A. Supabase local (Docker) | B. Proyecto Supabase independiente (plan Free) |
|---|---|---|
| Qué es | `supabase start` levanta Auth, PostgREST y PostgreSQL en contenedores locales | Un proyecto nuevo y vacío creado desde el dashboard |
| Instalación | **Docker Desktop** (hoy NO instalado; Windows 11 Home exige WSL 2) + imágenes (~2 GB) | Ninguna |
| Costo | 0 | 0 (la organización tiene 2 proyectos: producción activo y Artebrisa **pausado**; el plan Free admite 2 activos) |
| Datos | Nunca salen del equipo | En la nube de Supabase, pero solo ficticios |
| Reutilizable | Sí, se apaga y se enciende a voluntad; sin límite de pausa | Sí, pero Free **pausa el proyecto tras 7 días sin actividad** (se reactiva con un clic) |
| Riesgo de error | Ninguno sobre producción (todo local) | Mezclar claves con las de producción: mitigado por las guardas de los scripts |
| Esfuerzo | ~1 h la primera vez | ~15 min |

**Recomendación: B** por ser la alternativa más sencilla. Use **A** si prefiere que nada salga del equipo o si el dashboard le pide pagar por el tercer proyecto (en ese caso detenga el proceso: no cree uno de pago).

## Esquema sin datos personales

El archivo `03_esquema_public.sql` del respaldo `C:\Users\<usuario>\Respaldos-Hostal\hostal_2026-12-02_2247\` es un volcado **solo de estructura** (0 filas `COPY`/`INSERT`; 120 tablas de todas las apps). Reproduce exactamente las tablas, restricciones, funciones y permisos reales (SEG-01/SEG-03B incluidos). No contiene datos de huéspedes.

## Pasos comunes (después de tener el entorno)

Todos los comandos se ejecutan en PowerShell desde la carpeta del repositorio. `<URI>` es la cadena de conexión **del entorno de pruebas**; la contraseña se escribe al pedirla.

1. **Esquema** (los errores `schema "public" already exists` y de extensiones ajenas son esperables):
   `psql "<URI>" -f "$env:USERPROFILE\Respaldos-Hostal\hostal_2026-12-02_2247\03_esquema_public.sql"`
   Compruebe que existen las tablas del hostal: `psql "<URI>" -At -c "select count(*) from pg_tables where schemaname='public' and tablename like 'hostal\_%'"` → **20**.
2. **Usuarios de Auth ficticios** (superadmin, recepción, housekeeping):
   ```powershell
   $env:TEST_SUPABASE_URL='<URL del entorno de pruebas>'; $env:TEST_SERVICE_ROLE_KEY='<service_role del entorno de pruebas>'; $env:TEST_PASSWORD='<contraseña de prueba>'
   node docs/lb-emp/entorno-pruebas/crear_usuarios_ficticios.mjs
   ```
   El script se niega a ejecutarse contra el proyecto del hostal o Artebrisa.
3. **Datos ficticios** (habitaciones, empresas, huéspedes, reservas con fechas relativas a hoy, usuarios del panel):
   `psql "<URI>" -f docs/lb-emp/entorno-pruebas/seed_ficticio.sql`
   (se niega a ejecutarse si la base tiene más de 50 reservas o faltan los usuarios).
4. **Migración E01 solo sobre la base de pruebas**:
   `psql "<URI>" -v ON_ERROR_STOP=1 -f docs/lb-emp/migraciones/E01_empresas_control_documental.sql`
   y luego `psql "<URI>" -f docs/lb-emp/migraciones/E01_verificacion_posterior.sql` → todas las filas `ok = t` (como el esquema viene del volcado de producción, también deben coincidir las huellas «sin cambios»).
5. **Aplicación apuntada a las pruebas** (archivo `.env.test.local`, **no** versionar; jamás las claves de producción):
   ```
   NEXT_PUBLIC_SUPABASE_URL=<URL de pruebas>
   NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon de pruebas>
   SUPABASE_SERVICE_ROLE_KEY=<service_role de pruebas>
   LB_EMP_DOC_CONTROL=1
   ```
   `npm ci` y `npx next dev` (copiando ese archivo como `.env.local` en una copia del worktree o con variables de entorno de la sesión). Entrar con `superadmin@prueba.invalid`, `recepcion@prueba.invalid` y `housekeeping@prueba.invalid`.

## Opción B — crear el proyecto (dashboard)

1. https://supabase.com/dashboard → organización actual → **New project**. Nombre: `hostal-pruebas-lbemp`; región cualquiera; plan **Free**; contraseña de base propia (guárdela en un gestor).
2. Si el dashboard muestra un costo mensual o pide pasar a un plan de pago: **cancele**; use la opción A.
3. *Project Settings → API*: copie URL, `anon` y `service_role` (solo del proyecto de pruebas). *Connect → Session pooler*: copie la `<URI>`.
4. No toque Artebrisa ni el proyecto de producción.

## Opción A — Docker local

1. Docker Desktop: `winget install -e --id Docker.DockerDesktop`; reinicie; abra Docker Desktop y acepte la activación de **WSL 2** (si Windows indica que WSL requiere actualización: `wsl --update` y `wsl --set-default-version 2`). La virtualización ya figura habilitada en este equipo.
2. En una carpeta de pruebas **fuera** del repositorio: `supabase init` y `supabase start` (Supabase CLI 2.39.2 ya instalada). Imprime URL (`http://127.0.0.1:54321`), claves `anon`/`service_role` y la base (`postgresql://postgres:postgres@127.0.0.1:54322/postgres`), que es la `<URI>` de los pasos comunes.
3. Apagar: `supabase stop`. Encender de nuevo: `supabase start` (los datos persisten).

## Qué probar una vez disponible (lista del Prompt 28)

Configuración de empresas · CECO común e individual · registro e invalidación de OC y HES · incorporación de estadías vigentes · dashboard y actualización periódica · check-out con documentación completa y con pendiente + justificación · alertas tras la salida · cambio de empresa y su resolución · facturación pendiente · restricciones de recepción y housekeeping · **ingreso histórico**: crear una reserva en «Check-out» con salida anterior a hoy (el formulario pide el motivo), y comprobar que una salida de hoy o futura se rechaza y debe usar el check-out normal.

## Estado de este entregable

Los scripts se verificaron contra PostgreSQL aislado (semilla y guardas) y por sintaxis; **no se ejecutaron contra Supabase** porque Docker no está instalado y crear el proyecto es una acción del dashboard. La prueba integral de navegador sigue pendiente hasta completar uno de los dos caminos.

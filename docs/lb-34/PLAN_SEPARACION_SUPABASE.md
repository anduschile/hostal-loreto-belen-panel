# Prompt 34A — Separación selectiva de Supabase: Loreto Belén
**Fecha:** 06/12/2026 · **Base:** master 30f10b46d2667d8798c9ac4ab9d5ba7c915c753b · **Estado:** inventario read-only; destino pendiente.
## Objetivo y restricción
Aislar panel, API web, datos, Auth y Storage del hostal en un proyecto dedicado, conservando servicio y las otras aplicaciones. No clonar la instancia compartida ni copiar todo auth/storage. No tocar producción, flags, DNS, cron, usuarios globales ni otras ramas sin autorización. No incluir E01/02/03 todavía no aplicadas en producción; migrar lo vigente, no el testing (tiene E01 y datos ficticios).
## Inventario observado en producción
Origen `khryuvmashcqwsuhhsdd`, PG 17.6, us-east-1, Free. Tablas 20 con RLS y 0 políticas; secuencias 19; 24 FKs, todas entre tablas hostal; 7 funciones hostal_*, 3 triggers (on_company_update → handle_updated_at, los 2 SEG05). 0 vistas public con referencias hostal en búsqueda textual; 0 cron activos cuyo comando contiene hostal_ (4 cron activos generales, no inspeccionar secretos). 13 Edge Functions globales, ninguna con nombre hostal explícito; consumidores/dependencias de código pendientes de verificar, no copiar automáticamente.
| Tabla | Filas exactas |
|---|---:|
| `hostal_audit` | 0 |
| `hostal_audit_log` | 0 |
| `hostal_companies` | 94 |
| `hostal_guests` | 890 |
| `hostal_housekeeping` | 0 |
| `hostal_housekeeping_tasks` | 0 |
| `hostal_meal_consumption` | 63 |
| `hostal_meal_services` | 13 |
| `hostal_menu_prices` | 4 |
| `hostal_menus` | 10 |
| `hostal_payments` | 35 |
| `hostal_quote_rates` | 4 |
| `hostal_quote_settings` | 1 |
| `hostal_quotes` | 23 |
| `hostal_rate_plans` | 0 |
| `hostal_reservation_guests` | 0 |
| `hostal_reservation_notes` | 0 |
| `hostal_reservations` | 2523 |
| `hostal_rooms` | 12 |
| `hostal_users` | 4 |
| **Total** | **3676** |
Tamaño físico de tablas e índices + secuencias: 2.473.984 bytes (2,36 MiB). 18 de 19 secuencias tienen ACL explícito anon/authenticated; revisar uso real y revocar en destino donde no es necesario, sin cambios al origen. Preservar RLS y ACL de funciones; sin políticas abiertas. Catalogar y validar el helper compartido handle_updated_at, dependencias, extensiones y grants; prohibir llamadas directas a RPC privilegiados excepto roles previstos.
Auth: 4 membresías enlazadas a 4 identidades email, las cuatro con hash de contraseña presente, 0 factores MFA; 2 superadmins. 62 identidades globales en origen: **solo copiar las 4 vinculadas**, nunca 58 ajenas. No transferir sesiones, refresh tokens, secretos JWT ni metadata de otras apps; preservar UUID y hash únicamente si se prueba importación selectiva segura compatible con Auth del destino, de lo contrario altas administradas con reset coordinado y mapeo UUID. No extraer hashes a chat ni a Git. No eliminar identidades de origen. Re-autenticación con claves nuevas.
Storage: menu-photos público, 5 objetos, 1.370.648 bytes; 10 filas de menus, 0 foto_url no vacías, 0 URLs antiguas en columna; revisar referencias en código y preservar rutas y bytes. Copiar archivos reales via Storage API/CLI, no insertar objetos metadata como sustituto; mantener restricciones MIME/tamaño y no copiar otros 6 buckets. No hay políticas storage que mencionen menu-photos explícitamente; revisar ACL general y restricciones en destino.
## Cupo y decisión
Organización conectada Free; origen activo, anduschile-testing `fswcpfscdanufxqlubut` activo; Artebrisa `ntaobqzmlkfnsskidhth` pausado. Límite Free dos activos por propietario/administrador incluso entre organizaciones (https://supabase.com/docs/guides/platform/billing-on-supabase). No crear otra organización del mismo owner suponiendo cupo. Preferir un proyecto de titularidad real del cliente con capacidad disponible y acceso delegado, conservando testing; alternativa: pausar testing previa copia/validación y autorización expresa, ensayar localmente. No borrar ni reutilizar Artebrisa. Pro solo alternativa si se aprueba costo.
## Etapas y puertas
1. **34A inventario (presente):** catálogo y conteos agregados; faltan analizar código web/panel, funciones externas y settings de buckets/auth, variables Vercel (solo nombres/entornos), referencias URL hardcodeadas y dependencias de jobs. H06 cerrado. 
2. **34B paquete reproducible:** worktree nuevo basado en master, no tocar COT/EMP. Usar respaldo cifrado BD-02 como fuente fuera de Git; pg_dump/pg_restore selectivo de 20 tablas/19 secuencias, funciones, índices, FKs, RLS, 3 triggers y helper; validar orden: pre-data, datos, post-data; preparar Auth selectivo por membresías vigentes, esquema compatible, funciones habilitadas después de datos y precondición de superadmin; no ejecutar db push indiscriminado. Hacer primero ensayo con datos sintéticos y cuatro usuarios ficticios, pruebas H01/H03/SEG04/SEG05. Script exige refs fuente/destino explícitas distintas, destino vacío/dedicado, dry-run, aborta si origen de escritura o destino incorrecto. No secretos/logs/dumps en Git. No copiar auth completo. Ver documentos oficiales https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects y https://supabase.com/docs/guides/platform/migrating-within-supabase.
3. **34C destino autorizado:** crear proyecto vacío Free con titularidad y cupo confirmados. Preparar esquema, usuarios sintéticos y entorno de ensayo aislado; no cambiar variables del panel productivo. Validar permisos efectivos, RLS, secuencias y guardas; no disparar correos/WhatsApp. Ensayar export/import y conciliación; si usa datos reales, destino privado y acceso restringido, autorización separada. Verificar restauración BD-04 de alcance hostal; no restaurar dump compartido íntegro.
4. **34D preparación de corte:** confirmar 4 credenciales/roles y posibilidad de login sin reset o plan de reset (sin compartir passwords); inventario de dependencias web y panel, variables públicas y de servidor nuevas, redirect URLs/Auth SMTP. Usar nuevas claves, no claves JWT compartidas. Plan ventana corta con Fernando/recepción, detener escrituras del hostal en todos los clientes/API antes del snapshot final y mantener otras apps operativas. Respaldo inmediato cifrado; descifrado/manifest/pg_restore/ensayo de recuperación. Volcado selectivo transaccional y hashes/conteos por tabla, secuencias, FK, archivos SHA256; excluir tráfico de prueba. No copiar datos de clientes a testing. 
5. **34E corte (autorización nueva, no ahora):** confirmar snapshot final y destino, comparación exacta de filas + checksums salvo transformaciones explícitas; detectar cambios origen durante congelación; actualizar juntas las variables de Supabase productivas del panel, despliegue controlado, web/API mismas rutas si no tiene acceso directo; prueba autorizada de lectura y flujos acordados, luego desbloquear escrituras. No activar E01, cotizaciones ni envío de correo como efecto colateral. 
6. **34F estabilización:** monitorizar errores/conteos/reservas y respaldo nuevo durante una semana según hito. Mantener original intacto y sin escritores del hostal después del corte. Rollback antes de permitir nuevas escrituras: volver a variables y despliegue anterior. Si ya hubo nuevas escrituras, congelar y reconciliar cambios antes de volver, no perder reservas. Retiro de tablas/identidades antiguas es proyecto posterior, no incluido ni autorizado. Actualizar infraestructura/backups y MEJORAS_PENDIENTES.
## Criterios de aceptación
- 20 tablas y dependencias exactas, 24 FKs válidas, 19 secuencias/valores correctos (incl. cotizaciones), 3 triggers; 7 funciones hostal y helper, RLS y permisos efectivos revisados; sin objetos/datos ajenos.
- 4 usuarios identificados por membresía, dos superadmins, Auth nuevo independiente, acceso de recepción según H03, no acceso de otra app; sesiones del origen no reutilizables.
- Hash/filas por tabla comparadas con snapshot final, cinco archivos verificados con hashes y paths; no pérdida de reservas/pagos/cotizaciones. Cambios explícitos (URLs/UUID si procede) documentados.
- Pruebas sintéticas, luego autenticadas acordadas en destino, sin emails/WhatsApp reales; disponibilidad pública y reservas con flujo habitual; flag E01 apagada. Retorno probado sin afectar apps restantes.
- No iniciar copia real ni crear destino hasta decisión sobre cupo/titularidad. Este plan no autoriza corte.


## 34B — Preparación del control de integridad (06/12/2026)
José confirmó disponer de una cuenta alternativa con proyectos de prueba y sin aplicaciones operativas. La conexión visible aún corresponde a la cuenta anterior; el destino y su cupo no están confirmados. No se ha creado ni pausado ningún proyecto. No se ha extraído ninguna fila real.

Paquete de verificación en `docs/lb-34/`:
- `manifest-integridad.sql`: SELECT de solo lectura; devuelve métricas y huellas operativas, no filas personales ni claves. Probado contra el origen real: 20 tablas/3.676 filas, 19 secuencias, 8 funciones (incluye helper), 3 triggers, 63 constraints, 46 índices, 253 columnas, 0 políticas de tablas hostal, 39 relaciones, 4 identidades vinculadas sin huérfanos, 2 superadmins, 5 objetos. Bucket público, límite 5 MiB, JPEG/PNG/WebP.
- `compare-manifests.mjs`: comparador estricto offline, sin dependencias externas. Devuelve estado por sección sin imprimir valores de huellas, datos o credenciales. Código 0 = coincidencia estricta; 1 = diferencias/inventario insuficiente; 2 = entrada/ejecución inválida.
- `compare-manifests.test.mjs`: 6/6 pruebas locales con datos sintéticos, incluyendo discrepancias de filas, pérdida de objetos, Auth contaminado y almacenamiento.

Ejecutar la consulta en origen y destino con mismo PostgreSQL/formatos, después de congelar escrituras; exportar JSON en entorno privado, nunca a Git/chat. Si se usa psql, imprimir únicamente el JSON con `-At` y los parámetros de sesión indicados en SQL. Comparar con `node docs/lb-34/compare-manifests.mjs origen.json destino.json`. Las huellas comparan las filas y catálogo visible; no sustituyen comparación de bytes de Storage ni pruebas de login/roles. Se exige cero identidades adicionales en destino. Si hay transformación autorizada (p. ej. ACL de secuencias más estricta, UUID por reset de cuentas o divergencia deliberada de versión PostgreSQL), el comparador debe informar FAIL hasta revisar y documentar cada diferencia; nunca alterar manifiestos para forzar PASS. No ejecutar importación ni cambiar Vercel. Pendiente paquete de exportación/importación y ensayo real, posterior a validación del destino.

## 34C — Destino creado y verificado (06/12/2026)
Con autorización expresa de José, se confirmó el cupo del plan Free en la cuenta alternativa Anduschile y se creó exclusivamente el proyecto dedicado `hostal-loreto-belen`, ref `uwvwxrjmbmpxvmjfltvr`, organización `dtoxhuftxosnrvvjvdzf`, región `us-east-1`. Proyecto activo (`ACTIVE_HEALTHY`), PostgreSQL 17.12. Consulta read-only confirmó 0 tablas públicas, 0 identidades Auth y 0 buckets. La cuenta original sigue conectada y el origen `khryuvmashcqwsuhhsdd` continúa activo. Se conserva testing `fswcpfscdanufxqlubut` y el proyecto previamente pausado de la otra cuenta sin modificaciones. Queda superada la incertidumbre de cupo descrita en 34A/34B. No se importaron datos, no se aplicó esquema, no se modificó producción ni Vercel. Pendiente terminar el paquete reproducible 34B antes del ensayo 34C con datos exclusivamente sintéticos. La copia real y el corte requieren autorizaciones separadas.

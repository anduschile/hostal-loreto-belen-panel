# LB-RELEASE-02 — plan revisable, sin ejecución productiva

## Candidato A

Merge local `10fc25d` de `c68ca3349690e7e684c3212aba800c44ebbc2517` sobre `0b3dba795b34713b85105051e3a58244c67b4638`.
`release/lb-release-02-panel`, `/home/joseu/hostal-app-lb-release-02-panel`.
Sin conflictos: 4/4 blobs OTA idénticos a master y 54/54 blobs del delta testing idénticos a c68ca33.
No incorpora el watchdog nuevo ni el mecanismo B. No se recolectaron cambios pendientes de otros worktrees.

## Correspondencia de migraciones

Lectura TLS de testing mediante el perfil privado existente, `BEGIN READ ONLY`/`ROLLBACK`, 21-dic-2026.
Se comparó el texto registrado en `supabase_migrations.schema_migrations.statements` con cada archivo.

| Orden | Archivo bajo supabase/migrations | Versión aplicada en testing |
|---|---|---|
| 1 | `20261216120000_lb_tar_01_tarifas_publicas.sql` | `20261216202509` |
| 2 | `20261216130000_lb_tar_01_web67a_total_price.sql` | `20261216202611` |
| 3 | `20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql` | `20261216224223` |
| 4 | `20261216220000_web67a_fase5d_5e_tarifa_congelada.sql` | `20261216224333` |

Los nombres y timestamps de archivo/historial NO son intercambiables. No renombrar retroactivamente archivos ni ejecutar `db push` indiscriminado.
El archivo 2 coincide byte a byte. En 1/3/4 hay únicamente diferencias de comentarios de línea completa y líneas vacías: al excluirlas, el texto restante coincide exactamente, sin normalizar literales SQL. Huellas completas en `migrations-testing.json`.
`testing-functions.json` confirma firma única de 13 parámetros, comprobación TARIFA_NO_ACEPTADA, candados por tipo en creación/administración, execute para service_role y no anon/authenticated, tarifas 108000/108000/148000/188000. No se leyó información de huéspedes.

## Compatibilidad que debe reconciliar el coordinador

**NO asumir que el deployment antiguo aplica la guarda comercial.** La ruta versionada de `1ecca80` NO lee `PUBLIC_API_RESERVATION_REQUESTS_ENABLED`; el primer bloque de guarda se incorporó en la rama testing. La variable ausente no acredita rechazo 503 en el código antiguo. Es una discrepancia de interpretación respecto a los documentos centrales, que no se editaron. No se probó con POST remoto ni se afirma haber medido exposición efectiva en vivo.

Además, `1ecca80` envía los 12 parámetros anteriores de creación pública, sin `p_accepted_nightly_rate_clp`. La migración 4 elimina la firma de 12 y crea la de 13 con argumento final default null: un llamador antiguo puede resolver a la nueva firma, pero falla con TARIFA_NO_ACEPTADA (no se debe presentar como simple fallo de resolución RPC). Su mapeo antiguo no conoce ese error. Retornar solo el alias no restaura ese contrato.

Las nuevas tablas de tarifas y funciones administrativas son aditivas respecto a las reservas operativas antiguas; el cambio contractual crítico está en la creación pública. Esto es revisión estática, no ensayo de restauración de la base productiva ni aceptación de José.

## Secuencia propuesta, requiere autorización nueva

Actualización de continuidad detectada durante el cierre: Antigravity publicó `LB-COORD-11` (21-dic) y actualizó los cinco documentos centrales. Se releían sus cambios sin sobrescribirlos. El respaldo transversal conocido corresponde a `khryuvmashcqwsuhhsdd`, NO acredita el proyecto productivo actual `uwvwxrjmbmpxvmjfltvr`. Coordinar con **AndusChile — Infraestructura y Respaldos**, aclarar reemplazo/coexistencia e inventario; reutilizar su procedimiento de cifrado/Drive/ensayo BD-04, sin crear un sistema paralelo. Existen brechas de respaldo reciente/integridad/restauración para el proyecto actual. Se respeta DEC-015; el antecedente de testing tampoco es un respaldo productivo.

1. Reconciliar con el coordinador la ausencia de guarda en `1ecca80` y aprobar una barrera efectiva para la ruta pública durante la ventana/rollback, o un deployment previo compatible que cierre la ruta. No basta la variable ni ocultar la WEB. No implementar aquí una mitigación productiva. Congelar publicaciones/escritores concurrentes autorizados durante la intervención.
2. Renovar identidad del proyecto productivo `uwvwxrjmbmpxvmjfltvr`, deployment/alias servido y cola de builds. Verificar maintenance, armado OTA vacío, sin secretos de activación, guarda cerrada en el código que realmente la interpreta. La lectura de producción no se ejecutó en esta tarea.
3. Antes de R2, generar respaldo consistente de esquema/datos, DDL de las funciones anteriores, ACL/RLS, historial de migraciones, secuencias y dependencias de tarifas/reservas/huéspedes. Capturar metadata, estado de tarifas y existencia de #373 sin modificarla. Guardar por canal privado con checksum/tamaño/fecha/proyecto y permisos restrictivos. Un checksum no prueba restaurabilidad: revisar catálogo (`pg_restore --list` para formato custom) y restaurar en una base desechable aislada; comparar tablas/funciones/ACL/recuentos y concluir el ensayo sin escrituras productivas. **No hay respaldo productivo nuevo ni ensayo de restauración acreditados hoy.** Si faltan, NO APTO para R2.
4. Aplicar SOLO las cuatro migraciones del cuadro, en ese orden y cada una con sus límites transaccionales existentes. No incluir la SQL B que vive fuera de `supabase/migrations`. Registrar por separado la versión productiva efectivamente asignada y su huella, sin reparar el historial a ciegas. Ante error, detener antes de la siguiente.
5. Lectura focalizada: una firma de creación (13 parámetros), ACL restringidas, search_path, candados por tipo, cuatro tarifas/currency y conservación del preestado ajeno. No invocar la creación pública ni el cron para verificar. Mantener barrera efectiva durante el cambio de contrato.
6. Con autorización de publicación, renovar head/base/diff, revisar Ignored Build Step (hoy el comando restaurado permite builds productivos) y confirmar deployment previsto. Merge/publicación separados de la activación. No usar esta rama como autorización implícita para publicar. Validar health/availability/administración tarifaria y LB-CAL-03 por lecturas, sin repetir 6D/F/6G.
7. Mantener guarda comercial cerrada en el nuevo código, OTA maintenance/armado vacío y pagos off. Retirar la barrera temporal solo tras acreditar cierre efectivo y con autorización. No activar reservas, calendarios ni piloto. El candidato B nunca se fusiona automáticamente a este release.

## Rollback revisable

- Antes de intervenir, acordar responsable, criterio STOP y permisos de contingencia; respaldar alias/deployment/configuración vivos. `dpl_GWYCE1BUPexscmgSGgjM5UPDFHuf` / `1ecca80` es el retorno histórico, debe renovarse su disponibilidad.
- Cortar nuevos intentos por la barrera efectiva; maintenance/armado vacío impide nuevas sincronizaciones, no deshace HTTP en curso. No recurrir a `/ical-cron` por GET: también sincroniza.
- Si basta revertir aplicación, retornar al deployment respaldado SOLO aceptando que el contrato público antiguo no está restaurado y que su código no interpreta la guarda comercial. Mantener barrera externa hasta reconciliar. No prometer rollback funcional completo por `promote` solamente.
- Si es preciso revertir SQL: con escritores detenidos y tras comparar cambios posteriores, restaurar primero el DDL/ACL capturado de la función pública de 12 parámetros, luego las administrativas anteriores; ordenar la retirada de dependencias nuevas antes de tablas de tarifas. Los rollback versionados/comentados son referencia, no sustituyen el DDL vivo anterior ni autorizan DROP de datos. Verificar después firma/ACL/preestado.
- Si hay escrituras posteriores legítimas, preparar compensación focalizada revisable; no restaurar una snapshot global que las borre, no borrar reservas por patrón, no resetear secuencias. El respaldo debe permitir recuperar #373 y cualquier dato previo sin tocarlo durante las pruebas.
- Revertir código por PR revisable, sin force/reset de master. Restaurar exactamente la barrera Vercel/configuración previa solo cuando sea seguro; no reintentar cancelados.

Dictamen: APTO como consolidación local para revisión; NO APTO para ejecución productiva hasta reconciliar compatibilidad, acreditar respaldo/restauración y obtener autorizaciones R2/R3/contingencia. D/E OTA continúan pendientes.

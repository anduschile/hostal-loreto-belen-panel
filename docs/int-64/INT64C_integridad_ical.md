# INT-64C — Conciliación y procedencia iCal

> Actualización posterior: ver [INT64D1_informe_consolidado.md](INT64D1_informe_consolidado.md). Los cuatro defectos se corrigieron y la propuesta corregida se aplicó en testing; este documento conserva el estado histórico de la etapa original.

Estado: implementación local propuesta, sobre `dd40e39b2f85cabb7eb5b8ba0add6da8dd7f3205`, rama `feature/int64-integracion-canales`. No se aplicó a Supabase remoto, no se activaron calendarios, no se leyeron feeds privados durante INT-64C, no hubo cron, commit, push, PR, merge ni deploy. No se modificaron los worktrees históricos.

## Decisiones y alcance

Se reutilizan parser, descarga SSRF, libro `hostal_ical_events`, bloqueos `hostal_reservations`, motor transaccional LB37B, candado `hostal_public_booking`, guardas de frescura, tokens y exportador por habitación/canal. El motor anterior se conserva como función interna sin EXECUTE para clientes ni `service_role`; el nombre RPC anterior apunta a una envoltura que añade revisión. No se cambia la RPC pública de solicitudes ni sus permisos.

No existe en los feeds acreditados una referencia común suficientemente fiable para vincular por primera vez una reserva administrativa automáticamente. La única asociación automática es la continuidad de una identidad ya confirmada: mismo calendario + UID. Fechas iguales, UID iguales de calendarios distintos o solapamientos no prueban identidad. El parser sigue descartando UID propios y el marcador genérico Airbnb.

Cada UID nuevo queda `pending`: bloquea disponibilidad interna, pero su bloqueo técnico no se exporta hasta clasificarlo. Esta es una condición operativa deliberada: no se intenta adivinar si un UID nuevo es una venta nativa o un eco con UID transformado. También se exige clasificar los eventos existentes al aplicar esta migración. No se publica automáticamente toda la ocupación externa mientras existan casos pendientes.

| Estado | Ocupación y exportación |
|---|---|
| `pending` | Conserva bloqueo interno; no exporta el bloqueo. Si desaparece, lo retiene con incidencia hasta liberación humana. |
| `independent` | Venta/ocupación independiente confirmada por superadmin. Se exporta solo al otro canal. Un cambio de fechas exige nueva revisión; cancelación sin cambio previo conserva la guarda LB35 de tres vacíos. |
| `linked` | Vínculo confirmado con reserva administrativa exacta, INTERNAL, `confirmed` o `checked_in`. Se cancela únicamente el bloqueo técnico duplicado. La reserva se exporta al otro canal, excluyendo el canal de origen del evento vinculado, incluso si luego desaparece. |
| `copy` | Copia confirmada de un evento raíz ya clasificado, con habitación y fechas exactas al confirmar. No crea otra ocupación ni se reexporta. Sigue al origen; diferencias de fechas generan incidencia, sin prolongar las fechas antiguas por el eco. No se admiten cadenas de copias. |
| `released` | Liberación humana de un evento pendiente ausente. Si reaparece se vuelve a revisar; no se le concede independencia por reaparecer. |

Una coincidencia parcial se muestra, pero no permite vincular. Hay que corregir/explicar la discrepancia por el flujo administrativo normal y volver a revisar, o declarar ocupaciones independientes. Se rechazan vínculos a `pending`, incluso con hold vigente: así el vencimiento temporal no puede retirar la única ocupación sin una escritura que dispare la integridad.

Una reserva administrativa vinculada conserva íntegros su estado, origen, referencia, huésped, acompañantes, facturación, pagos e historial. La sincronización nunca escribe esa fila. Un trigger detecta cambios de habitación, fechas, estado o hold y repone la cobertura externa original cuando deja de coincidir. La cancelación externa deja incidencia y conserva la reserva administrativa. La FK del vínculo impide borrar silenciosamente esa reserva; reabrir la revisión elimina el vínculo cuando corresponda.

El bloque técnico se conserva cancelado como historial al conciliar. Se reutilizan las consultas de disponibilidad y estadísticas que excluyen canceladas; ocupación diaria y por tipo usan habitaciones distintas. Registro de huéspedes ahora excluye fuentes técnicas mediante `isReservedSource`, sin eliminar huéspedes ni alterar reservas manuales. Un bloqueo técnico borrado se recupera al sincronizar si sigue siendo necesario.

## Revisión, seguridad y concurrencia

Calendarios OTA incorpora candidatos exactos/parciales, eventos relacionados, estado, incidencias y últimas 20 acciones por evento. No expone UID, URL de importación, nombres de huéspedes ni datos financieros en esta vista. El historial registra actor UUID, fecha, acción y referencias internas; acciones automáticas usan actor nulo. No hay campo de texto libre donde pegar URLs.

`GET /api/ical/review` usa `ical:read` (recepción y superadmin). `POST` usa `ical:admin` (solo superadmin). El actor procede de la sesión, no del cuerpo; la RPC lo revalida contra `hostal_users`. `expected_version` evita confirmar una candidata obsoleta. La consulta no devuelve secretos del calendario. RLS sin políticas públicas y privilegios solo del servidor; auditoría de solo lectura para `service_role`, escrita únicamente por las funciones internas.

Se conserva el orden filas de reserva → candado compartido → eventos. Bajo el candado se limita a 500 ms la espera por filas residuales. Un conflicto/timeout revierte la operación completa; hay que recargar y reintentar, nunca confirmar silenciosamente una decisión antigua. Probadas dos decisiones concurrentes y feed modificado concurrente con confirmación.

El código comprueba `hostal_ical_review_ready` antes de importar o exportar. Sin migración la importación responde con error sin descargar feeds ni escribir reservas; la exportación devuelve el 404 uniforme sin usar el exportador antiguo. La interfaz explica la indisponibilidad y deshabilita los botones de sincronización. La bandera maestra apagada conserva su comportamiento sin consultas.

## Archivos

- `supabase/migrations/20261213194921_int64c_ical_reconciliation.sql`: cinco columnas del libro, una tabla de auditoría, funciones y trigger de integridad. Creada mediante CLI `supabase migration new`; propuesta sin aplicación remota.
- `supabase/rollback/20261213194921_int64c_rollback.sql`: reversión conservadora, sin borrar datos ni auditoría.
- `src/app/api/ical/review/route.ts`: lectura y decisiones autenticadas.
- `src/app/panel/calendarios-externos/IcalClient.tsx`: revisión dentro del módulo existente.
- `src/lib/ical/sync.ts` y `src/app/api/public/ical/[token]/route.ts`: comprobación previa de migración; contador opcional `pending_review` en sincronización.
- `src/app/api/guests-log/route.ts`: excluye bloqueos técnicos del registro de personas.
- `tests/db/run-int64c.mjs`, `tests/int64c-ui.mjs`, ampliaciones de `tests/ical-routes.test.ts` y del inventario de autorización. `package.json` añade `test:db-int64c`.

## Verificación local

Node 22.22.3; PostgreSQL 17.12 descartable, enlazado exclusivamente a 127.0.0.1. El runner crea un directorio nuevo en `/tmp`, no carga `.env`, no acepta una URL remota y detiene/elimina el cluster al finalizar. Datos enteramente ficticios.

```bash
npm install --prefix /tmp/int64c-pg-runtime --no-audit --no-fund embedded-postgres@17.12.0-beta.19 pg
INT64_PG_RUNTIME=/tmp/int64c-pg-runtime npm run test:db-int64c
node --import tsx --experimental-test-module-mocks --test tests/ical-routes.test.ts tests/ical-guard.test.ts tests/rpc-permissions.test.ts
node --import tsx --experimental-test-module-mocks --test --test-name-pattern='inventario:' tests/auth-enforcement.test.ts
```

El navegador utiliza el componente real empaquetado con esbuild, pero sesión/API ficticias y un servidor HTTP efímero en loopback. No prueba PostgREST gestionado ni la sesión real de Supabase. Requiere un runtime externo con Playwright y Chromium; no se añadieron dependencias a la aplicación. Ejecutar `tests/int64c-ui.mjs` con `INT64_PLAYWRIGHT_RUNTIME` apuntando al `package.json` de ese runtime y, opcionalmente, `INT64_CHROMIUM` al ejecutable instalado. En esta sesión se utilizó Playwright 1.66.0, Chromium disponible en caché y bibliotecas NSS/NSPR extraídas solo en `/tmp`, sin instalar paquetes del sistema.

Resultados y límites finales se registran en `INT64C_resultados.txt`. No se ejecutó la suite histórica completa. TSC conserva errores preexistentes ajenos al cambio; no aparecen diagnósticos en los archivos INT-64C. No se ejecutó build ni deploy.

## Validación mínima gestionada propuesta: INT-64D

1. Requiere autorización expresa nueva para aplicar la propuesta exclusivamente a `anduschile-testing` (`fswcpfscdanufxqlubut`). Mantener producción `uwvwxrjmbmpxvmjfltvr`, WEB y conexiones reales fuera del alcance. No copiar `.env` ni secretos entre entornos.
2. Antes de escribir: identidad del proyecto, migraciones LB35/LB36/LB37A/B/C y PANEL55, calendarios inactivos, bandera maestra apagada y cron/correo ausentes. Registrar conteos y huellas sin datos personales. Referencia INT-64B: 29 reservas previas, habitación piloto 263 y cuatro bloqueos Booking. No repetir auditorías generales.
3. Conservar definiciones anteriores de las funciones afectadas y el rollback. Ejecutar únicamente la nueva migración autorizada, no todas las migraciones del repositorio. Verificar ACL de funciones, auditoría, trigger y RPC pública aún cerrada.
4. Habilitar solo el PANEL de testing, sin cron. La revisión debe cargar antes de permitir importaciones. Confirmar roles reales: recepción consulta pero no decide; housekeeping no accede; superadmin decide y se registra su usuario. Verificar con dos pestañas la versión obsoleta y el historial.
5. Usar los cuatro eventos Booking H01 para comprobar 13 noches internas, idempotencia y cero exportación de bloqueos aún pendientes. Clasificarlos expresamente como independientes y verificar exportación de 13 noches hacia Airbnb y cero retorno a Booking. No pegar exportaciones de testing en anuncios reales.
6. En fixtures sintéticas separadas, creadas bajo autorización de INT-64D, repetir: manual anterior exacta, parcial, rechazo, eventos distintos de fechas iguales, copia confirmada, modificaciones, cancelaciones y traslado. Comparar íntegramente las filas administrativas y sus dependencias antes/después. Verificar registro de huéspedes, ingresos y ocupación desde las pantallas/API reales. No insertar reservas ficticias en producción.
7. El feed Airbnb confirmado por José contiene actualmente solo un marcador descartado. Esto no acredita importación de una reserva nativa ni comportamiento de UID de Booking en Airbnb; se conserva como limitación. No crear ventas reales para resolverla.
8. Mantener los otros cinco calendarios sin activar hasta superar las pruebas y resolver incidencias. No habilitar cron ni cambiar Booking/Airbnb en esta etapa. Registrar estado final y apagar calendarios al terminar.

## Arquitectura y transición posterior

PANEL será el consolidador de disponibilidad interna, con importación y exportación por habitación/canal. La disponibilidad comercial efectivamente sincronizada exige además confirmar qué fechas está ofreciendo cada plataforma; una lectura correcta o un estado `ok` no lo acredita.

No se modifica ahora Booking → Airbnb. Para retirarlo posteriormente, con autorización específica: mantener cobertura comercial controlada de H01 mientras se valida PANEL → Airbnb; conciliar los eventos e identificar las copias existentes; comprobar que Airbnb conserva todas las noches ocupadas; retirar solo la conexión redundante y comprobar de nuevo tras la lectura del canal. Si no puede garantizarse continuidad durante el cambio, mantener las fechas comercialmente cerradas mediante una operación autorizada, hasta validar cobertura. No hacer una secuencia «desconectar primero, comprobar después». Expandir habitación a habitación.

No se puede inferir universalmente la identidad de un evento con UID transformado. El sistema evita que se propague automáticamente y conserva su ocupación interna hasta revisión. Esto puede exigir trabajo humano y mantener bloqueos conservadores; no se anuncia automatización completa ni ausencia de riesgo comercial.

## Reversión propuesta

En INT-64C no hay cambios remotos que revertir. Para una futura aplicación gestionada:

1. Apagar `LB_ICAL_SYNC`, detener cualquier invocación y desactivar calendarios antes de revertir. El SQL rechaza calendarios activos.
2. Ejecutar solo `supabase/rollback/20261213194921_int64c_rollback.sql` bajo autorización. Restaura LB37B y el exportador LB35 y retira el trigger/RPC de revisión. Rematerializa conservadoramente bloqueos técnicos activos cuando sea necesario; nunca modifica reservas administrativas.
3. Conserva columnas, vínculos y auditoría para preservar trazabilidad. Puede reaparecer una ocupación técnica duplicada: revisar antes de cualquier activación. No ejecutar DELETE masivo ni borrar reservas administrativas.
4. Mantener integración apagada: el modelo anterior no previene los ciclos INT-64C. Código nuevo sobre esquema revertido falla cerrado por ausencia de `review_ready`. Reinstalar la propuesta o preparar una revisión coherente de código/esquema antes de habilitar. No se autoriza ningún reset/checkout sobre copias históricas.

Dictamen: candidato para INT-64D, condicionado a validar sesión, PostgREST, permisos y flujos completos en testing gestionado. No acredita activación productiva ni reserva nativa Airbnb.

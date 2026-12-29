# LB-32 · Perfil Supervisor, candado tarifario e historial — paquete de publicación

Candidato: rama `release/lb-32-publicacion` (= `feature/lb32-supervisor` `523a564` + prueba SQL y este paquete). Base: master `a2ea25e` (la fusión con master sale limpia, sin conflictos).
Estado: **candidato local acreditado. NO publicado.** Nada de lo de abajo se ha ejecutado contra ningún proyecto Supabase ni Vercel.

## 1. Qué cambia para las personas

| Rol | Antes | Con LB-32 |
|---|---|---|
| Supervisor (nuevo) | no existía | Opera como recepción (reservas, huéspedes, pagos, comidas, estado de habitaciones, sync iCal manual). **Además** administra tarifa oficial, tarifas del cotizador y ajustes documentales. **No** administra usuarios, credenciales, calendarios OTA (URLs/activación), auditoría, ajustes del cotizador, condiciones documentales por empresa, descuentos/crédito/baja de empresas, ni habitaciones (alta/edición). |
| Recepción | edita precios de reservas libremente | **Pierde** la edición libre de precio: el importe acordado se conserva. Solo puede elegir tarifa acordada u oficial por las noches nuevas al cambiar duración de una particular directa. También deja de administrar tarifas. |
| Superadmin | todo | Todo, y es el único que puede fijar un precio distinto, **con motivo obligatorio**; queda en `hostal_reservation_price_audit` y en las notas. Único que puede retirar una tarifa oficial. |
| Cualquier rol | — | Cambio de **contraseña propia** en `/panel/mi-cuenta` (actual + nueva ≥12, cierra otras sesiones). |

Reservas OTA (booking/airbnb/expedia) y de empresa conservan su precio: el candado no recalcula nada. Bloqueos no llevan precio para no superadmin.
**Aviso operativo antes del piloto del 4-ene:** recepción verá un rechazo (403 «precio acordado no se puede cambiar») al intentar cambiar un precio. Hay que avisar al personal.

## 2. Alcance técnico (37 archivos, un commit)
Migración **solo agrega** objetos: `hostal_admin_set_public_rate_checked` (candado por versión vista sobre la RPC vigente), `hostal_admin_save_quote_rates` (todo o nada, con historial y responsable), tablas `hostal_quote_rates_history` y `hostal_reservation_price_audit` (RLS, sin escritura directa). No modifica tablas, funciones ni datos existentes. El rol `supervisor` no necesita cambio de esquema (`hostal_users.role` es texto sin CHECK — confirmado en producción por lectura).

## 3. Evidencia local (datos ficticios)
| Prueba | Resultado |
|---|---|
| `npm test` | 673/673 |
| `tests/db/run-lb32.mjs` (PostgreSQL 17 local, default privileges de Supabase replicados, dos sesiones concurrentes reales, rollback y reaplicación) | 30/30 |
| `tsc --noEmit` | 10 errores históricos, 0 nuevos |
| `next build` (variables ficticias) | correcto; rutas `/panel/mi-cuenta`, `/panel/cotizaciones/tarifas` presentes |
| Merge con master `a2ea25e` | limpio |
Cobertura de contraseña propia: regla pura probada (largo, repetición, distinta); el flujo contra Supabase Auth (`signInWithPassword` + `updateUser` + `signOut others`) **no se puede probar sin un proyecto real** → entra en la validación visual.

## 4. Hallazgos a conocer (no bloquean)
1. `hostal_quote_rates.net_rate` es `integer` en producción y la RPC acepta `numeric`: un decimal se redondea al guardar pero el historial registraría el decimal. La API no envía decimales hoy; si se quiere cerrar, validar entero en la RPC (cambio menor, no hecho para no alterar el candado revisado).
2. El Supervisor conserva `ical:sync` (lanzar sincronización manual) y `rooms:status`; no puede cambiar URLs ni activar/desactivar calendarios. Si José quiere que ni siquiera lance la sincronización, es una línea en `permissions.ts`.
3. El test de arnés `hostal_quote_rates` depende de que LB-TAR-01 cree la tabla (está en producción desde antes).

## 5. Precondiciones (todas deben cumplirse; si falta una, NO publicar)
1. Autorización expresa de José, separada, para producción.
2. **Respaldo actualizado acreditado**: copia/PITR de Supabase con fecha y hora posterior a la última operación del día y restauración verificable (ver acta LB-COORD-25/11). Anotar hora.
3. **Identidad del proyecto**: en Supabase → Settings → General, ref = `uwvwxrjmbmpxvmjfltvr`; en Vercel, la variable `NEXT_PUBLIC_SUPABASE_URL` del proyecto productivo apunta a ese mismo ref. Mostrar ambas pantallas antes de ejecutar SQL.
4. Preflight `01_preflight_lectura.sql` con los valores esperados.
5. OTA apagadas (automatización OTA off) y sin sincronización en curso; sin cambios de reservas en los últimos minutos.
6. Validación visual aprobada (sección 7).
7. Ventana: fuera de horario de check-in/out, con José presente.

## 6. Pasos exactos de publicación (orden obligatorio: base → código → usuario)
1. Ejecutar `01_preflight_lectura.sql`; guardar el resultado y la foto de tarifas.
2. Abrir PR de `release/lb-32-publicacion` → master y fusionarlo **sin que se despliegue aún** si se puede pausar; si el despliegue es automático al fusionar, hacer el paso 3 **antes** de fusionar (la migración es retrocompatible: el código viejo la ignora).
3. En el editor SQL de producción, ejecutar `supabase/migrations/20261229120000_lb32_tarifas_supervisor.sql` completo (trae su propio `begin/commit`).
4. Ejecutar `03_verificacion_posterior_lectura.sql`. Esperado: 2 funciones, 2 tablas, RLS 2, permisos solo service_role, tarifas idénticas a la foto.
5. Fusionar el PR y esperar el despliegue de Vercel de master. Confirmar que el commit desplegado coincide.
6. Humo (superadmin, 5 min): entrar; `/panel/mi-cuenta` abre; `/panel/cotizaciones/tarifas` muestra tarifas; **no cambiar valores**: abrir una reserva de prueba existente y guardarla sin tocar precio (debe guardar).
7. Crear el usuario Supervisor desde `/panel/usuarios` (rol «Supervisor de Operaciones») solo si José lo autoriza; probar con ese usuario: tarifas sí, `/panel/usuarios` no, calendarios externos sin configuración.
8. Anotar en 00_CONTROL hora, commit y resultados.

## 7. Validación visual con datos ficticios (propuesta, no ejecutada)
Proyecto `anduschile-testing` (`fswcpfscdanufxqlubut`): **viable**. Verificado solo por lectura: 13 migraciones (incluye LB-TAR-01 y WEB-67A 5F, que LB-32 necesita), 43 reservas y 13 huéspedes ficticios, 3 usuarios (superadmin, recepción, housekeeping), tarifa pública 108.000/108.000/148.000/188.000, sin objetos LB-32.
Requiere, con autorización de José (son escrituras remotas, solo en testing): (a) aplicar la migración LB-32 en testing; (b) crear un usuario de prueba con rol supervisor; (c) un despliegue de vista previa de la rama con las variables de testing. Guion: supervisor cambia tarifa oficial y del cotizador (ver historial, ver conflicto si dos pestañas), recepción intenta cambiar precio (403), superadmin cambia con motivo, cambio de contraseña propia, menú del supervisor sin usuarios/OTA. Capturas en 00_CONTROL.

## 8. Reversión
Orden inverso: **primero el código**, después SQL.
1. Vercel → Deployments → promover el despliegue anterior (commit `a2ea25e`) o revertir el PR.
2. Si hubo usuario supervisor: desactivarlo (con el código anterior su rol no es reconocido y queda sin acceso, pero conviene dejarlo inactivo).
3. Ejecutar `supabase/rollback/20261229120000_lb32_rollback.sql` (borra las dos funciones; **conserva** las tablas de auditoría). Probado local: tarifas intactas, funciones previas intactas, reaplicable.
No hay datos de negocio que revertir: la migración no modifica reservas, tarifas ni usuarios.

# Mejoras Pendientes — Sistema Hostal Loreto Belén

**Última actualización:** 2 de diciembre 2026 (SEG-01 / H-01 y respaldos)
**Contexto:** Consolidado de hallazgos durante la implementación del módulo de Gestión de Menús (alojamiento + comida para empresas convenio, caso inicial: Multiexport).

---

## 1. Pendientes específicos del módulo de Menús

Cambios chicos, acotados, sobre funcionalidad que ya existe y funciona.

- [ ] **Mejorar la variante visual del mensaje de error al borrar un menú en uso.** Cuando se intenta borrar un menú referenciado en servicios o consumos, el sistema correctamente lo rechaza con un mensaje claro ("Está siendo usado en X servicios y Y registros de consumo"), pero visualmente se muestra con el ícono de "error interno" (rojo, alerta) en vez de una notificación más neutra de advertencia. Es un rechazo esperado de validación de negocio, no una falla del sistema — el estilo debería reflejar eso. Cosmético, no urgente.

---

## 2. Comportamientos verificados como correctos (no son bugs, documentar para no re-investigar)

- ✅ **Snapshot histórico de menú servido.** Si se edita el menú A/B de un servicio después de que algún huésped ya tiene su elección confirmada, el registro de consumo de ese huésped mantiene el plato que efectivamente se le asignó en su momento (`menu_servido_id`), no el que quedó configurado después en el servicio. Esto es intencional: preserva la trazabilidad real de qué se sirvió a cada persona, necesaria para facturación e historial. Verificado en sesión del 19 de junio al intentar borrar un menú que ya no estaba en ninguna programación activa pero sí en consumos históricos.
- ✅ **Política de cobro en anulaciones (decisión de negocio confirmada con Fernando, 19 de junio):** si una reserva confirmada se cae **antes** de la fecha del servicio, el registro de consumo se **elimina por completo** (botón "Quitar") — no genera costo, no aparece en ningún reporte. Si una reserva confirmada **no se presenta a último momento** (la comida ya se preparó), se cobra igual, como un consumo normal, **sin ninguna marca especial** de "anulado" — es indistinguible de cualquier otro consumo en el reporte. El concepto de "estado_servicio" (anulado/activo) que se implementó brevemente fue removido por no corresponder a este modelo de negocio real.

---

## 3. Deuda técnica heredada del sistema (no introducida por el módulo de Menús, pero detectada durante el trabajo)

- [ ] **TypeScript en modo `strict: false`** y `ignoreBuildErrors: true` en `tsconfig.json` / `next.config.ts`. Migrar a `strict: true` de forma incremental (`noImplicitAny` → `strictNullChecks` → resto), no de golpe.
- [ ] **`ReservationFormModal.tsx` de 88 KB en un solo archivo.** Componente monolítico, difícil de mantener. Candidato a refactor en subcomponentes.
- [ ] **Tests: cobertura parcial (diagnóstico anterior desactualizado).** Ya existe una suite unitaria (`npm test`, runner nativo de Node + `tsx`) con 244 pruebas aprobadas: cotizaciones, API pública, reservas (solapamientos, rangos, zonas horarias, cambios de estado) y utilidades. Sigue faltando cobertura E2E de interfaz (p. ej. Playwright) para flujos críticos: crear reserva, check-in, facturación, menús y formularios de cotización.
- [x] **Políticas RLS abiertas (`USING true`) — obsoleto desde la migración `hostal_rls_base_bloquear_anon` (24/11/2026).** Verificado en producción el 02/12/2026 (SEG-01): todas las tablas `hostal_*` tienen RLS activo **y ninguna política**, es decir, `anon` y `authenticated` no pueden leer ni escribir; solo pasa `service_role` (el servidor). Las tablas de cotizaciones sí tienen políticas por rol (`hostal_is_panel_user()` / `hostal_is_superadmin()`). **No confundir RLS con autorización de las API:** como el servidor usa `service_role`, RLS no protege las rutas `/api`; ahí la autorización la hace el middleware (solo sesión + fila activa) y casi ninguna ruta distingue roles (hallazgo H-03). El SQL de ese RLS no está versionado en el repositorio (H-17).
- [ ] **14 vulnerabilidades reportadas por `npm audit`** (1 low, 7 moderate, 6 high). Revisar caso por caso, no aplicar `npm audit fix --force` ciegamente — algunas pueden requerir actualizar paquetes principales (Next.js, React) que necesitan testing posterior.
- [ ] **Inconsistencia de formato en `/api/companies`.** Devuelve un array plano (`[...]`) mientras el resto del sistema usa `{ ok, data }`. Esto causó el mismo bug en 3 componentes distintos durante este módulo (`MenuPriceManager`, `MealConsumptionTable`, `MealServiceReport`). Evaluar estandarizar el endpoint, midiendo antes el impacto en componentes existentes que ya lo consumen como array plano.
- [ ] **Estructura de carpetas confusa.** Tres niveles de anidación para llegar al proyecto real: `Loreto Belen > App-Hostal > hostal-app`. Considerar aplanar o renombrar para mayor claridad.
- [ ] **Carpeta huérfana `src/app/(panel)/`.** Route group abandonado de una versión anterior del proyecto. Contiene páginas viejas sin uso aparente: `auditoria`, `dashboard`, `habitaciones`, `housekeeping`, `pagos`, `reservas`, `usuarios`. Confirmar que están realmente muertas (no referenciadas desde ningún lado) antes de borrar toda la carpeta. La estructura real y activa del panel vive en `src/app/panel/` (sin paréntesis).
- [ ] **Texto del mensaje de WhatsApp duplicado en dos archivos.** `src/lib/utils/whatsapp.ts` (la función que genera el mensaje real que se envía) y `src/components/menus/WhatsappPreviewModal.tsx` (el componente que muestra el preview en pantalla) tienen cada uno su propia copia hardcodeada del texto, en vez de que el modal reuse la función del helper. Esto causó que un cambio de nomenclatura (28 de junio: unificar "Opción 1/2" a "Opción A/B") se aplicara solo en uno de los dos archivos en el primer intento, y el preview siguiera mostrando el texto viejo hasta el segundo intento. Recomendado: que `WhatsappPreviewModal.tsx` llame a `buildWhatsappMessage()` de `whatsapp.ts` para construir el texto mostrado, en vez de tener su propia plantilla JSX paralela.

---

## 4. Lección de proceso para trabajar con Claude Code

Durante esta implementación, varios bugs tardaron más de lo necesario en resolverse porque Claude Code **asumió** nombres de variables o estructuras de código en vez de **verificarlos leyendo el archivo real** antes de escribir (ejemplos: nombre del parámetro `id` en una ruta API, contenido real de una política RLS existente, ubicación real de la carpeta de rutas del panel). 

Regla a aplicar en próximos prompts: pedir explícitamente que Claude Code **lea y cite las líneas reales** de cualquier código que vaya a replicar o de cuyo comportamiento dependa, antes de escribir su propia versión — no asumir por el nombre o por convención típica.

**Segundo aprendizaje (sesión 18-19 de junio):** cuando Claude Code agrega `console.error` temporal para diagnosticar un bug, hay que pedirle explícitamente que **lea las líneas reales del scope del catch** antes de escribir la línea de logging — varias rondas se perdieron porque usó nombres de variable inventados (`consumptionId`, luego `id`) que no existían en ese bloque, y el logging mismo explotaba con un error nuevo que tapaba el error real que se quería diagnosticar. Mismo patrón de raíz que el aprendizaje original: verificar antes de escribir, no asumir.

**Tercer aprendizaje:** con Supabase/PostgREST, `.eq("columna", valor)` falla si `valor` es `null` (genera `columna = NULL` en SQL, sintaxis inválida) — hay que usar `.is("columna", null)` para ese caso. Y `.select(..., { count: "exact", head: true })` no devuelve filas en `data` (queda vacío siempre); el conteo real viene en la propiedad `count`, no en `data.length`. Ambos son errores silenciosos fáciles de pasar por alto en review de código porque no son sintácticamente incorrectos, solo producen el resultado equivocado.

**Cuarto aprendizaje (sesión 20 de junio):** un input de búsqueda con `disabled={loading}` pierde el foco cada vez que el fetch de búsqueda se dispara (el navegador desenfoca un input al deshabilitarlo), rompiendo la experiencia de autocomplete por completo — hay que escribir, se pierde el foco, hay que volver a hacer click. El fix es simplemente no deshabilitar el input mientras carga (mostrar el loading de otra forma, ej. un spinner al lado, sin tocar el `disabled` del campo de texto).

---

## 5. Visión futura / posibles nuevos proyectos

Ideas con valor real, pero que NO son mejoras chicas sobre el módulo actual — son decisiones de hacia dónde crece el producto. No tienen alcance ni fecha definida; requieren definición de reglas o son proyectos aparte antes de convertirse en un prompt de implementación.

### 5.1. Alerta de repetición de menú

Inspirado en un proyecto anterior ("Tíos", gestión de comida para casino de prestador de servicios). Idea: que el sistema avise cuando un mismo plato (o categoría de plato) se ofrece con demasiada frecuencia, ya sea:
- A un mismo turno/grupo en una ventana de tiempo (ej. "ya van 3 veces con pollo esta semana, máximo permitido: 2").
- A una misma persona específica en patrones repetidos (ej. "a Fernando se le ha ofrecido salmón los últimos 2 domingos seguidos").

**Antes de convertir esto en un prompt de implementación, hay que decidir con calma:**
- ¿La ventana de conteo es semana calendario o últimos N días móviles?
- ¿Se cuenta por plato exacto o por categoría/ingrediente principal (para que "Cazuela de vacuno" y "Vacuno a la pimienta" cuenten como "lo mismo")?
- ¿La regla aplica por turno colectivo, por persona individual, o ambas (son lógicas de conteo distintas)?
- ¿El límite es fijo en el sistema o configurable por plato/categoría?

Tamaño estimado: mediano. No es un simple agregado, requiere modelo de datos y reglas de negocio bien definidas primero.

### 5.2. Gestión de ingredientes, costos e inventario

Sistema de recetas (ingredientes y cantidades por menú) + costos unitarios + control de stock. Permitiría saber el costo real de cada plato y llevar inventario de cocina.

**Esto es un proyecto nuevo y separado, no una mejora del módulo de menús actual.** Incluye: tabla de ingredientes (unidad, costo, proveedor), receta por menú, control de entradas/salidas de stock, posibles alertas de quiebre.

Encaja como una propuesta comercial nueva para Loreto Belén (sistema de gestión a medida, con valor de venta claro: "sabes cuánto te cuesta cada plato, controlas tu stock"), a evaluar cuando el módulo de menús actual lleve un tiempo operando y el cliente vea valor en seguir invirtiendo.

---

## 6. Funcionalidades agregadas en sesiones del 18-28 de junio (resumen, no pendiente)

Para referencia rápida de lo que se sumó al módulo original:

- Modelo de precios simplificado: dos tarifas fijas por empresa (`precio_preferencial` / `precio_normal`, netos) configurables en `/panel/empresas`, elegidas al programar cada servicio. Reemplazó el modelo anterior de precio por menú+empresa+tipo de servicio (tabla `hostal_menu_prices` queda sin uso activo, no se borró).
- IVA (19%) calculado y mostrado por separado en reportes y Excel (columnas Precio Neto / Precio con IVA).
- Filtro por tipo de servicio (Almuerzo/Cena/Ambos) corregido en reportes.
- Formato de fechas DD-MM-YYYY en toda la UI visible y en el Excel (helper `formatDateCL()` en `src/lib/utils/date.ts`).
- Sincronización incremental de huéspedes en un servicio ya creado (botón "Sincronizar huéspedes"), sin pisar elecciones ya registradas.
- Botón "Quitar" para eliminar a un huésped de un servicio sin dejar rastro (caso: reserva se cae antes de la fecha).
- Texto de plazo máximo de confirmación agregado al mensaje de WhatsApp.
- Validación de borrado de menús del catálogo: si está referenciado en servicios o consumos, se rechaza con mensaje claro indicando cuántas referencias hay, en vez de un error genérico de base de datos.
- Catálogo de menús limpiado de datos de prueba (19 de junio): quedan solo los 4 platos reales creados por Fernando, con formato y descripción normalizados.
- Agregar huésped manual a un servicio ya programado (20 de junio): cubre el caso de funcionarios que van solo a comer sin estar alojados en el hostal. Modal con búsqueda de huésped existente o creación al vuelo (reusa `createGuest`), selector de empresa (incluye "Particular"), `reservation_id: null` soportado sin romper reportes ni resolución de precio. Endpoint nuevo `POST /api/meal-services/[id]/consumption/manual`, con validación de duplicados.
- Nomenclatura de opciones uniformizada a A/B (28 de junio): antes el mensaje de WhatsApp decía "Opción 1/2" mientras la tabla de gestión y los contadores usaban "Opción A/B", generando confusión. Ahora los 3 lugares (mensaje real, preview del modal, tabla de gestión) usan A/B de forma consistente, y la columna "Estado" de la tabla muestra el nombre real del plato junto a la letra (ej. "B: Pollo estofado con arroz graneado y ensalada") en vez de solo la letra sola.

---

## 7. Módulo de Cotizaciones

### 7.1. LB-COT-01 — Fechas libres (discontinuas) por pasajero

- **Solicitado por:** Fernando, el 30/11/2026.
- **Estado:** **Cerrado. Publicado en producción el 02/12/2026** (PR #9, commit 4582ae5, deployment de Vercel `READY`). Validado funcionalmente de forma manual en escritorio y en móvil (según lo informado por el equipo). 244/244 pruebas y build en verde al publicar.
- **Validaciones realizadas:** caso Juan Pérez (7, 8, 10, 18 y 19 de dic. 2026 = 5 noches; 1 Single a $35.000 neto → subtotal $175.000, IVA $33.250, total $208.250); advertencia al cambiar de modalidad y cancelación que conserva la selección; compatibilidad de la modalidad recurrente; dos PDF revisados (fechas y montos correctos); PDF generado en memoria con 20 noches repartidas en 4 meses (1 página, neto $700.000, total $833.000); el calendario general opcional solo rellena líneas sin fechas; `npm test` (244/244) y `npm run build` en verde; `git diff --check` solo advierte por los finales de línea CRLF propios de `calc.ts` (sin errores con `core.whitespace=cr-at-eol`). Lectura de solo consulta en producción: la cotización COT-0024 («andus chile», borrador, total $208.250, `date_mode: libre`, 5 fechas) corresponde a la prueba manual de AndusChile y queda pendiente decidir su eliminación (solo borradores se pueden eliminar; no se tocó).
- **Problema:** cuando un mismo pasajero necesitaba noches en fechas que no formaban un rango ni una recurrencia (ej. 7-8, 10 y 18-19 de diciembre), había que repetir su nombre en varias líneas.
- **Solución:** tercera modalidad de fechas por línea, «Fechas libres», junto a «Rango» y «Recurrente». Un calendario de selección múltiple (`MultiDateField.tsx`) permite marcar y desmarcar días sueltos, agregar o quitar bloques (por fecha inicial y final, o con Shift+clic) y navegar entre meses y años sin perder la selección. Máximo 366 noches por línea, como antes.
- **Datos:** `dates[]` sigue siendo la única fuente de verdad de los cálculos. Se agrega `date_mode` (`rango` | `recurrente` | `libre`) como metadato opcional dentro del JSON de cada línea, solo para reabrir la línea en la modalidad elegida. No requiere migración SQL. Las cotizaciones antiguas, sin `date_mode`, se abren con una modalidad inferida y sus fechas no se modifican.
- **Fuera de alcance (no comprometido):** alimentación y conversión de cotizaciones a reservas.

### 7.2. Antecedente funcional: no existe conversión de cotizaciones a reservas

Hoy una cotización «aceptada» es solo un estado manual: no genera reservas ni bloquea habitaciones. No es una funcionalidad comprometida. Si algún día se construye, habría que crear una reserva por cada tramo de noches consecutivas de cada línea (y no una sola de la primera a la última fecha), para no bloquear las noches intermedias que no se cotizaron.

### 7.3. Documentación desactualizada: `db/cotizador.sql`

El comentario de la columna `lines` describe `[{occupancy, rooms, nights, rate_override}]`. El contenido real del JSON de cada línea también incluye `dates`, `rate_with_iva`, `passengers` y, desde LB-COT-01, `date_mode`. Pendiente actualizar ese comentario (no se tocó en esta tarea).

### 7.4. Migraciones del repositorio vs. historial de Supabase

- `supabase/migrations/20261127_activar_empresas.sql` y `supabase/migrations/20261127_quotes_notes.sql` están en el repositorio, pero **no aparecen** en el historial de migraciones que lista Supabase (`list_migrations`).
- En una consulta de solo lectura del 02/12/2026 se observó que la columna `hostal_quotes.notes` existe y que no hay empresas con `is_active = false`. Eso muestra el estado actual de la base, pero **no se sabe cómo ni cuándo se aplicaron** esos cambios (p. ej. si fue ejecutando esos archivos o por otra vía).
- Pendiente: decidir si se regulariza el historial de migraciones. Mientras tanto, un entorno nuevo debe aplicar ambos archivos a mano.

### 7.5. Pendientes técnicos detectados durante LB-COT-01

- [ ] **El entorno local está conectado a producción (SEG-01 H-08).** `.env.local` apunta al mismo proyecto de Supabase que producción (con la `service_role`, que no pasa por RLS). Guardar, duplicar, eliminar o cambiar el estado de una cotización con `npm run dev` modifica datos reales. El correo no sale: no hay `RESEND_API_KEY` y `QUOTES_EMAIL_MODE` no es `live`, por lo que el envío queda simulado. No agregar esas variables en local.
- [ ] **Falta un entorno aislado de desarrollo y pruebas. Tampoco existe una base dedicada al hostal.** Hoy el hostal comparte el único proyecto de Supabase en producción (`us-east-1`) con otras aplicaciones (Buin, DYSA, CODPI, EH, Natales, chat), sin ramas de Supabase ni proyecto de pruebas. Opciones: proyecto Supabase aparte, rama de Supabase o Supabase local, con `db/cotizador.sql`, `db/cotizador_discount_label.sql` y las migraciones `20261127_*` aplicadas, un usuario de prueba y un `.env` propio. Mientras no exista, las pruebas de guardado deben hacerse con repositorio en memoria (como en `tests/`) o limpiando después el registro de prueba.
- [ ] **Errores históricos de TypeScript:** `tsc --noEmit` reporta 14 errores (el 02/12/2026; antes se habían contado 19, probablemente sumando líneas de continuación) en archivos ajenos a cotizaciones: scripts, reportes, menús, usuarios, pagos y reservas. Pasan inadvertidos porque `ignoreBuildErrors: true`. Ningún archivo de LB-COT-01 aporta errores.
- [ ] **Suite de tests:** el diagnóstico antiguo («sin tests») quedó desactualizado; ver sección 3.

### 7.6. SEG-01 — Auditoría de seguridad y arquitectura (02/12/2026)

Diagnóstico de solo lectura sobre `master` (4582ae5). Prioridades: **Alta** = corregir en la primera etapa; **Media** = segunda/tercera etapa; **Baja** = deuda técnica.

| ID | Prioridad | Hallazgo | Estado |
|---|---|---|---|
| H-01 | Alta | `hostal_public_create_request` (SECURITY DEFINER) ejecutable por PUBLIC/anon/authenticated: se puede llamar por `/rest/v1/rpc/` saltándose Turnstile, honeypot y CORS; los límites de la base son burlables. | **Aplicada en producción el 03/12/2026 y validada** (ver 7.7) |
| H-02 | Alta | Dependencias vulnerables (`next`, `zod`, `postcss`, `sharp`, `source-map-js`, `uuid`/`exceljs` y transitivas): 21 en `npm audit` (10 en producción). | **Cerrado el 03/12/2026.** Correcciones integradas en `master` (PR #11); auditoría 21 → 0 vulnerabilidades totales y 10 → 0 en producción; pruebas locales y Vercel Preview satisfactorias; despliegue confirmado por el usuario (ver 7.9) |
| H-03 | Media | Casi ninguna ruta `/api` valida rol: cualquier usuario activo (incluido `housekeeping`) accede a pagos, huéspedes, reservas, empresas, menús. Las páginas del panel tampoco comprobaban rol. | **Implementado localmente en la rama `fix/seg-03-autorizacion-roles`; pruebas aprobadas. No cerrado:** pendiente de PR, validación en Vercel Preview (ver 7.10 y `docs/SEG-03_H-03_matriz_permisos.md`) |
| H-04 | Media | `PUT /api/guests`, `PATCH /api/companies/[id]` y `PUT /api/meal-consumption/[id]` pasan el cuerpo sin lista de campos autorizados a `.update()` (mass-assignment). | **Fusionado y desplegado: PR #15, commit `070e577`** (master). Validado antes en `anduschile-testing` (32B/32C). Verificaciones de producción y **smoke test autenticado pendientes** (ver 7.11). |
| H-05 | Media | Sin rate limiting a nivel de aplicación. | Pendiente |
| H-06 | Media | `/api/users` (POST/PATCH) sin validar email, contraseña ni rol; sin protección del último superadmin; sin consistencia Auth ↔ `hostal_users`. | **Implementado en la rama `fix/seg-05-seguridad-usuarios` (33B aplicada: aislamiento de Auth compartido, sin operaciones administrativas globales); validado en `anduschile-testing`; pendiente de revisión independiente. No publicado.** La garantía **atómica** del último superadmin requiere la migración propuesta `20261205120000_seg05_h06_proteger_ultimo_superadmin.sql` (**NO aplicada**, pendiente de autorización). Ver 7.14 |
| H-07 | Media | Proyecto Supabase compartido con otras apps: tablas sin RLS, funciones SECURITY DEFINER expuestas, buckets públicos, contraseñas filtradas sin proteger. | Pendiente (fuera del alcance del hostal) |
| H-08 | Media | `localhost` escribe en producción con `service_role`. | Pendiente |
| H-09 | Media | Subida de fotos de menú valida solo el MIME declarado (el bucket limita MIME y tamaño). | Pendiente |
| H-10 | Media | Envío de cotización/voucher admite correo destino arbitrario (exige sesión). | Pendiente |
| H-11 | Baja | Errores internos de Postgres devueltos al cliente. | Pendiente |
| H-12 | Baja | `/api/companies` devuelve array plano (11 consumidores). | Pendiente |
| H-13 | Baja | TypeScript sin `strict`, `ignoreBuildErrors: true`, 14 errores (incluye tipado de `auth.response` en `/api/users*`). | Pendiente |
| H-14 | Baja | `ReservationFormModal.tsx` de 100 KB y 3 propiedades duplicadas (líneas 633-635). | Pendiente |
| H-15 | Baja | Logs y SQL sueltos versionados (`build_error.log`, `error.log`, `lint_error.log`, `build_try_2.log`, `build_log.txt`, `supa_*.sql`, `guests_schema.sql`); sin secretos. | Pendiente |
| H-16 | Baja | Carpeta huérfana `src/app/(panel)/` (6 páginas vacías servidas en `/usuarios`, `/pagos`…). | Pendiente |
| H-17 | Baja | Historial de migraciones de Supabase desalineado con `supabase/migrations/`; RLS y funciones públicas sin SQL versionado. | Pendiente |
| H-18 | Baja | Texto de WhatsApp duplicado y error TS en `WhatsappPreviewModal`. | Pendiente |
| H-19 | Media | Privilegios predeterminados del esquema `public`: toda función nueva nace con EXECUTE para `anon` y `authenticated` (origen de H-01). Revisar a futuro, **sin modificarlos todavía**: afectan a todas las apps del proyecto compartido. | Registrado; sin acción |

No verificable en SEG-01: plan de Supabase, respaldos (PITR) y pruebas de restauración; variables de Vercel (Turnstile, sal, orígenes, Resend); Turnstile en el sitio `loretobelen-web`; base usada por los previews de Vercel.

### 7.7. SEG-01 / H-01 — Aplicada en producción (03/12/2026)

- **Qué hizo:** revocó `EXECUTE` de `PUBLIC`, `anon` y `authenticated` sobre `public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)` y conservó `service_role`. No cambió la lógica, datos, tablas, RLS, roles ni privilegios por defecto, y no tocó otras funciones ni apps.
- **Aplicación:** solo el archivo `supabase/migrations/20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web.sql`, ejecutado completo (transacción con comprobaciones internas) en el proyecto `khryuvmashcqwsuhhsdd`, sin `db push` ni otras migraciones. Registrada en `supabase_migrations.schema_migrations` con versión `20261202230000` y el mismo nombre del archivo (13 filas; la anterior era `20261202200236`, de otra app).
- **Permisos antes → después** (`proacl` ordenado): `=X/postgres, anon, authenticated, postgres, service_role` → `postgres=X/postgres, service_role=X/postgres`. Efectivos: `anon` t→f, `authenticated` t→f, `authenticator` t→f, `service_role` t→t, `postgres` t→t; ya no hay entrada `PUBLIC`.
- **Sin otros cambios (verificado):** md5 de la definición idéntico (`76603a59cbc24b2b83689004474a0159`), propietario `postgres`, `SECURITY DEFINER`, `search_path=public`; funciones vecinas con la misma ACL; 5 políticas RLS que dependen de `hostal_is_*`; volúmenes iguales (2.523 reservas, 1 solicitud web, 890 huéspedes).
- **APIs públicas tras el cambio:** `GET /api/public/health` 200 `{"ok":true}`; `GET /api/public/availability` 200; `POST /api/public/reservation-requests` con `{}` → 400 `solicitud_invalida` (sin crear registros). Los logs de Postgres no muestran errores del hostal posteriores ni llamadas anónimas a la RPC.
- **Pendiente:** probar una solicitud web **válida** de extremo a extremo (no se crean reservas ficticias en producción); la próxima solicitud real es esa prueba. El backend usa `service_role` y no depende de los permisos revocados.
- **Archivos:** migración, `supabase/rollback/20261202230000_seg01_h01_rollback.sql`, `supabase/validation/seg01_h01_validacion.sql`, `tests/rpc-permissions.test.ts`.
- **Advertencia:** la reversión vuelve a habilitar la exposición anónima; no usarla automáticamente ante una incidencia.
- **Evidencia previa** guardada fuera del repositorio (permisos restringidos): definición, ACL original, dependencias y privilegios efectivos.

### 7.8. Respaldos y base de datos (SEG-01, 02/12/2026)

- **Sin respaldos automáticos.** La organización de Supabase está en el plan **Free** (confirmado por API para el proyecto `khryuvmashcqwsuhhsdd`, el mismo que usa el panel en producción). No hay copias diarias ni recuperación a un punto en el tiempo; hoy cualquier pérdida de datos solo se recupera si existe una copia manual.
- [ ] **BD-01 — Proyecto Supabase dedicado al hostal** (separación del proyecto compartido con Buin, DYSA, CODPI, EH, Natales y chat; ver 7.5 y H-07). Sigue pendiente.
- [~] **BD-02 — Respaldo lógico recuperable.** Primer respaldo (02/12/2026, `hostal_2026-12-02_2247`): **generado** (10 archivos: dump del proyecto completo `public/auth/storage/supabase_migrations`, dump de las 20 tablas `hostal_*`, esquema, permisos, conteos y los 5 archivos de `menu-photos`), **íntegro** (SHA-256 de `MANIFEST.json` sin discrepancias y `pg_restore --list` legible), **cifrado** (AES-256, GnuPG) y **descifrado verificado** (contenido idéntico al manifiesto); la copia cifrada **existe en Google Drive, pero su integridad no se ha verificado descargándola**. Conteos: 3.676 filas hostal, 57 usuarios, 5 objetos del bucket. **No incluye:** Edge Functions y su código, `pg_cron`, `vault`, `realtime`, claves JWT y secretos, variables de Vercel, otros buckets de Storage (solo su metadata). **Restauración no ensayada**: no se afirma que sea recuperable (ver BD-04). Quedan en claro en el equipo la carpeta y el `.zip` (retirar tras el ensayo).
- [ ] **BD-03 — Automatización diaria de respaldos externos.** Las cinco tareas programadas de Claude ya tienen frecuencia **diaria**. La mejora de manifiestos, validación, cifrado automático y retención (propuesta inicial: 7 diarias, 4 semanales y 3 mensuales, sin duplicar respaldos completos del proyecto Supabase compartido, sin credenciales expuestas y con aviso de fallos) se gestiona en el proyecto independiente **AndusChile — Infraestructura y Respaldos**, junto con Drive y GPG. No se contrató ni modificó ningún plan.
- [ ] **BD-04 — Restauración ensayada.** Pendiente del proyecto independiente de infraestructura: restaurar un respaldo en un proyecto Supabase nuevo y vacío, comparar conteos y permisos y registrar tiempos. Un respaldo no se considera válido hasta completar este ensayo.
- [ ] **Revisión futura de privilegios predeterminados de funciones** (H-19), sin modificarlos mientras el proyecto siga compartido.

### 7.9. SEG-02 / H-02 — Dependencias vulnerables (03/12/2026)

- **Antes:** 21 vulnerabilidades en `npm audit` (2 críticas, 8 altas, 11 moderadas); 10 en producción (1 crítica, 6 altas, 3 moderadas).
- **Después:** **0** en ambos (`npm audit` y `npm audit --omit=dev`).
- **Cambios:** solo `package-lock.json` (actualizaciones semver compatibles con `npm audit fix`, sin `--force`) y un `overrides` en `package.json`. Los rangos de `dependencies` no cambiaron.
  - `next` 16.2.9 → 16.5.0 (25 avisos. Aplican en parte: el panel usa `next/image` (login y barra lateral, solo logo local, sin `remotePatterns`), así que los avisos del optimizador de imágenes eran alcanzables vía `/_next/image`; no usa `next/og`, `use cache`, Server Actions ni runtime Edge, por lo que esos avisos no aplicaban. El nivel "crítico" nominal sobrestima el riesgo efectivo, pero se corrige igual).
  - `zod` 4.4.3 → 4.6.7 (agotamiento de memoria con colecciones grandes; afecta a la validación de la API pública).
  - `sharp` 0.34.5 → 0.35.6 y `postcss` 8.4.31/8.5.15 → 8.5.23/8.5.34 (dependencias de `next`/Tailwind), `source-map-js` 1.2.1 → 1.3.0, `nanoid`, `brace-expansion`, `baseline-browser-mapping`.
  - Solo desarrollo: `@tailwindcss/postcss`/`tailwindcss` 4.3.1 → 4.3.5, `typescript-eslint` 8.61.1 → 8.74.0, `cross-spawn` (crítica solo en Windows al invocar `.bat`) 7.0.6 → 7.1.2, `js-yaml`, `minimatch`, `browserslist`.
  - `uuid` (vía `exceljs`): `overrides: { "uuid": "^11.1.1" }`. La corrección de `npm audit fix --force` bajaba `exceljs` a 3.4.0 (cambio mayor). La vulnerabilidad afecta a `uuid` v3/v5/v6 con buffer; `exceljs` solo usa `v4()` sin buffer, por lo que no era explotable, y el override mantiene el mismo API (CJS). Comprobado con un libro Excel con formato condicional (la única ruta que usa `uuid`).
- **Validación:** `npm test` 254/254 (250 previas + 4 nuevas en `tests/dependencies.test.ts`: Excel, `uuid`, `zod`, PDF); `npm run build` correcto; `npx tsc --noEmit` mantiene exactamente los **14 errores históricos** (mismo conjunto de archivos; ninguno nuevo); `git diff --check` limpio. Servidor de producción local: `health` 200, `availability` 200, solicitud inválida 400, `/panel` redirige a `/login`, `/api/me` sin sesión 401. Sin escrituras ni correos.
- **Override de `uuid` — revisar en cada actualización de `exceljs`:** `overrides.uuid = ^11.1.1` fuerza una versión mayor distinta de la que declara `exceljs` (8.x). Al actualizar `exceljs` a una versión que ya dependa de `uuid` ≥ 11.1.1, **retirar el override** y volver a ejecutar `npm audit` y `tests/dependencies.test.ts`.
- **Binarios de Vercel:** el lockfile contiene las variantes Linux de `next` (swc), `sharp`, `lightningcss` y `@tailwindcss/oxide` en las versiones nuevas.
- **Cierre definitivo (03/12/2026):** la validación funcional que no era posible aquí (login, dashboard, reservas, calendario, huéspedes, empresas, pagos, cotizaciones y PDF, menús y exportación Excel) se realizó con sesión real en local y en **Vercel Preview con resultado satisfactorio**; el PR #11 está integrado en `master` (0548670) y el **despliegue fue confirmado por el usuario**. H-02 queda cerrado.
- **Mantenimiento futuro (no son vulnerabilidades activas):** desfase de versiones menores (`@supabase/supabase-js`, `resend`, `recharts`, `@react-pdf/renderer`) y mayores (`eslint` 10, `typescript` 7, `lucide-react` 1.x, `@supabase/ssr` 0.12): fuera del alcance de H-02. Next.js avisa de que la convención `middleware` está obsoleta a favor de `proxy` (**migración futura de `middleware` a `proxy`**; el aviso ya existía). `/manifest.json` redirige a `/login` sin sesión por el matcher del middleware (comportamiento previo, no tocado).

### 7.10. SEG-03 / H-03 — Autorización por roles (03/12/2026, rama publicada; pendiente validación Preview y producción)

- **Qué hace:** matriz central `src/lib/auth/permissions.ts` (única fuente), `requirePermission` en las **74 handlers privados** de `/api` (primero en cada handler), `requirePagePermission` en 12 páginas de servidor y 5 layouts de segmento (7 páginas de cliente), menú lateral derivado de la misma matriz y middleware que rechaza roles desconocidos. API públicas (`/api/public/*`) y H-01 intactos.
- **Superadmin** conserva todo; **recepción** conserva todo lo operativo (sin usuarios, tarifas/configuración del cotizador, auditoría); **housekeeping**: solo `/api/housekeeping` y `/panel/housekeeping` (mínimo privilegio; rutas de habitaciones negadas porque su estado es disponibilidad comercial y la página lee tarifas). Auditoría: solo superadmin.
- **Quién modificaba tarifas hoy:** tarifa de habitación y precios de menú por empresa: cualquier usuario activo; ahora superadmin y recepción.
- **BD:** `hostal_users.role` sin CHECK; hoy 2 superadmin, 2 recepción, 0 housekeeping. No se modificó Supabase.
- **Pruebas:** `npm test` 277/277 (262 previas + 15 nuevas); `tsc` 10 errores (todos históricos; bajó de 14 al desaparecer los 4 de `auth.response` en `/api/users*`); build correcto; `npm audit --omit=dev` 0.
- **Housekeeping:** `POST /api/housekeeping` valida estado de limpieza (sucia/en_limpieza/lista/mantenimiento), fecha `YYYY-MM-DD` y notas (texto ≤ 500); solo escribe en `hostal_housekeeping` con campos fijos (no toca disponibilidad comercial, tarifas, capacidad ni reservas). Las notas son texto libre: no deben usarse para datos personales de huéspedes. **Limitación:** no hay usuarios reales con rol housekeeping, por lo que solo está cubierto por pruebas automatizadas.
- **Pendiente:** validación manual en Preview (pauta en el documento de la matriz); decisión comercial sobre operaciones destructivas de recepción; **vista limitada de ocupación y limpieza para housekeeping (mejora futura, no construida)**; H-04 (ampliado a los 3 puntos) y H-06 siguen pendientes; mantener `AGENTS.md` fuera de H-03 (lo genera `next dev`, ver `node_modules/next/dist/server/lib/generate-agent-files.js`; sus avisos de actualización no autorizan actualizar dependencias).

### 7.13. LB-EMP-01A / LB-EMP-02A — Condiciones por empresa y control documental de salidas (3-dic-2026; rama independiente `feature/empresas-control-documental`; migración E01 NO aplicada)
- **Origen:** Prompt 24 (decisiones de Fernando: configurar condiciones por empresa; cotización interna también para reservas corporativas directas; **controlar antes de la salida que exista respaldo documental**; alertas permanentes en el dashboard). Diagnóstico previo: `docs/LB-EMP_diagnostico_prompt23.md`. Documento técnico: `docs/lb-emp/LB-EMP-01A_02A_control_documental.md`.
- **Repositorio:** el repositorio correcto es `App-Hostal/hostal-app` (remoto `anduschile/hostal-loreto-belen-panel`, rama `feature/cotizaciones-aceptacion-reservas`, HEAD `8941e49`); la copia `LoretoBelen/hostal-app` es un Create-Next-App ajeno.
- **Qué hay:** migración **independiente** `docs/lb-emp/migraciones/E01_empresas_control_documental.sql` (6 tablas con RLS sin políticas, 7 RPC solo `service_role`, trigger de copia de condiciones por reserva; ninguna columna nueva en tablas existentes; no depende de 02/03); condiciones por empresa por **id** (grupos «O» dentro de un grupo y «Y» entre grupos; CECO; seguimiento; nómina pendiente solo registrada); referencias documentales estructuradas (OC, HES, CECO, factura, boleta, constancia, guía externa, confirmación de empresa, otros) sin archivos; bloque permanente **Control documental de salidas** en el dashboard; revisión **validada en el servidor** al hacer check-out (observación obligatoria, nunca impide la salida); página `/panel/documentos`.
- **Todo detrás de `LB_EMP_DOC_CONTROL=1` (apagada por omisión).** Hora de salida del hostal: `HOSTAL_CHECKOUT_TIME` (**11:00**, según el PDF de cotización) y zona `America/Punta_Arenas` solo en este módulo. Un fallo técnico en la comprobación de check-out deja una **verificación pendiente** persistida (no se da por completo).
- **Prompt 26 (revisión independiente):** aislamiento de documentos por empresa con «revisión de cambio de empresa» explícita; facturación pendiente como seguimiento independiente (sin tocar `invoice_status`; total sin doble conteo); CECO por reserva o por pasajero; incorporación supervisada de estadías vigentes; dashboard paginado (sin truncar a 1000 filas) con actualización cada 60 s; archivo de evidencia al eliminar reservas; E01 transaccional y rollback con salvaguarda (reversión principal: apagar la bandera). Detalle en §13 del documento técnico.
- **Prompt 27 (cierre de la revisión del PR #14):** CECO por pasajero según ocupantes declarados (doble/triple incompletas no están completas); `company_id` nulo ya no es comodín y el índice anti‑duplicado distingue empresas; no se puede crear una reserva directamente en `checked_out` (solo como estadía histórica con motivo y usuario) ni cambiar pasajeros junto con el check-out; indicador de cobertura en el dashboard (empresas y reservas bajo seguimiento; «0 pendientes» sin empresas configuradas no parece «todo revisado»).
- **Prompt 29 (bloqueos de activación):** el formulario de reservas pide el motivo del ingreso histórico (solo salidas anteriores a hoy en Magallanes; hoy/futuras usan el check-out normal); `salida` se trata como `checked_out` (respaldado por el sistema); `reservada`/`confirmada`/`pending` no se asumen; guía del entorno integral de pruebas y SQL de verificación posterior de E01 (`docs/lb-emp`). Pendiente de decisión: 20 estadías corporativas en casa hoy figuran como `pending` (web) y quedarían fuera del control.
- **Validación local (rama independiente):** `npm test` 349/349; BD aislada 367/367 (+SEG-03B 172/172; composición con LB-COT-02: 665/665); build OK; tsc 10 históricos; audit 0.
- **Pendiente:** aplicar E01 (con respaldo) y activar empresa por empresa; confirmar granularidad de OC/HES por pasajero (el CECO por pasajero ya es configurable; la hora de salida y los permisos de recepción ya están definidos); **cotización interna vinculada** (diseño en §9 del documento; recomienda separar una «03a» mínima con `quote_id`/`quote_item_key`); H-04 (mass-assignment de `PATCH /api/companies/[id]`) sigue pendiente, aunque no alcanza las tablas de LB-EMP.

### 7.14. SEG-05 / H-06 — Seguridad de administración de usuarios (rama local `fix/seg-05-seguridad-usuarios`; pendiente de revisión, sin push ni PR; 33B aplicada)
- **Aislamiento entre aplicaciones (condición no negociable):** la instancia de Supabase Auth es **compartida** con otras apps; `auth.users` es global. Los endpoints del hostal **ya no** llaman a `auth.admin.deleteUser`, `updateUserById`, bloqueos ni revocación de sesiones: solo `createUser` para una identidad **nueva** (si el correo ya existe → 409 sin vincular ni modificar). Retirar el acceso opera solo sobre la fila de `hostal_users`. Tests de aislamiento con 4 identidades ficticias (solo-hostal, solo-otra-app, compartida, sin membresía) en pruebas automáticas y en testing real.
- **Cambios de comportamiento del acceso de usuarios (33B):** (1) `DELETE /api/users/[id]` ya **no elimina la cuenta de Auth**: elimina la membresía (`mode: "removed"`) o, si la fila está referenciada por una FK (`hostal_meal_services.created_by`), la conserva **desactivada** (`mode: "deactivated"`); respuesta `{success, mode, message}`; sin fila → 404 sin tocar Auth. (2) `PATCH` ya no sincroniza `user_metadata` global (la autoridad es `hostal_users`, H-03; no hay consumidores del metadato) y no hay reversiones: una sola escritura condicionada al rol/estado leídos (409 si cambió o se retiró). (3) `POST` ya no borra identidades al fallar: se verifica el estado real (respuesta perdida ⇒ éxito) y, si la fila no existe, la identidad queda **pendiente de conciliación** administrativa (línea `[SEG05-RECONCILE]` en el registro). (4) Duplicados con `ilike` escapado (`_` y `%` ya no son comodines). (5) Contraseña: máximo **72 bytes UTF-8**, sin recorte; mínimo 6 sin cambios (fortalecerlo = pendiente separado). (6) La interfaz muestra «(sin acceso)» para usuarios desactivados y advierte que la cuenta global no se elimina.
- **Autoridad de permisos:** la fila **activa** de `hostal_users` (rol leído en el servidor, H-03). Supabase Auth solo autentica.
- **Validación (`src/lib/validators/users.ts`):** POST `{email, password, full_name, role}` estricto; PATCH `{full_name?, role?}` estricto y no vacío; UUID en PATCH/DELETE; `is_active`, `id`, `supabase_user_id`, correo, contraseña en PATCH y campos desconocidos → 400.
- **Último superadmin:** la API da un aviso previo (409); la **garantía** es el trigger propuesto (`supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql`, **NO aplicada**): candado consultivo transaccional, `SECURITY DEFINER`, rechazo explícito en REPEATABLE READ/SERIALIZABLE, precondición de ≥ 1 superadmin, `TRUNCATE` rechazado; rollback en `supabase/rollback/`. Sin el trigger la carrera existe (la prueba «sin el trigger…» lo documenta): **orden obligatorio migración → API** (ver `docs/seg-05/SEG-05_plan_aplicacion.md`).
- **Pruebas:** `tests/seg05-usuarios.test.ts` (29; base simulada con estado, LIKE, FK y trigger; mutaciones verificadas); PostgreSQL 17.12 aislado `tests/db/run-seg05.mjs` (80 comprobaciones con la instalación concurrente 33C: 5 escenarios de concurrencia real, RC/RR/SERIALIZABLE, RLS, alcance exclusivo, rollback; falla ante cualquier error de psql y «no ejecutado» no cuenta como aprobado); `tests/docs-schema-compat.test.ts` ahora comprueba **ausencia de crons** (no prohíbe `vercel.json`) y conserva la protección de SEG-04.
- **Testing real (`fswcpfscdanufxqlubut`):** 27/27 (33) + 28/28 (33B, con aislamiento de Auth real). El trigger NO está aplicado en testing.
- **Ajustes 33C:** (1) migración con `READ COMMITTED` explícito, `lock_timeout = 5s` y `LOCK TABLE … SHARE ROW EXCLUSIVE` antes de la precondición; `TRUNCATE` rechazado incondicionalmente; regresión de instalación concurrente con dos sesiones PostgreSQL. (2) PATCH condiciona también `full_name` cuando se modifica; DELETE y su desactivación por FK condicionan a la membresía leída (fila `id`, rol, estado) → 409 si cambió, 404 si ya no existe. (3) `SEG-05_plan_aplicacion.md`: rollback seguro (conservar el trigger; no volver a una API que toque Auth global; bloquear la administración de usuarios si hay que retirar el trigger) y limitación de readmitir usuarios.
- **Continuidad del proyecto (siguiente prioridad técnica tras cerrar H-06):** migrar Loreto Belén a una **instancia gratuita exclusiva de Supabase** (panel, web, datos, autenticación y almacenamiento), saliendo de la instancia compartida con otras aplicaciones. Formará parte del **Prompt 34**; **no iniciado**.
- **Pendiente:** revisión independiente; autorización para aplicar la migración (testing → producción, con respaldo); procedimiento administrativo de conciliación/limpieza de identidades (documentado, no automatizado); reactivar usuarios desactivados; fortalecer el mínimo de contraseña; H-11.

---

*Este documento se actualiza manualmente. Revisar y depurar cada vez que se cierre una ronda de mejoras.*

### 7.11. SEG-04 / H-04 — Validación de payloads (PR #15 fusionado y desplegado, commit `070e577`)
- **Estado de publicación:** rama `fix/seg-04-validacion-payloads` fusionada en master mediante el PR #15 (commit `070e577fd92d57f3a22782b9dd47520a201b9779`) y desplegada. Según el informe de la fusión el despliegue fue correcto; **la comprobación autenticada de las tres rutas en producción (smoke test: guardar huésped, editar empresa, elegir A/B) sigue pendiente** y debe hacerse con una cuenta real, sin crear datos innecesarios. Esta rama no verificó producción.
- **Archivo `vercel.json`:** el commit `dc5fe5d` añadió `vercel.json` (desactiva el despliegue automático de la rama SEG-04) y ahora está en master. Su entrada deja de tener efecto, pero `tests/docs-schema-compat.test.ts:84` (`sin vercel.json (sin cron)`) **falla en master** desde esa fusión: revisar (ajustar la prueba para comprobar solo que no haya `crons`, o retirar el archivo).
- **Huéspedes (`PUT /api/guests`):** esquema Zod estricto `guestUpdateSchema` (id entero positivo + campos opcionales: full_name, document_id, email, phone, country, notes, is_active; al menos uno). Rechaza con 400 cualquier otra propiedad. La capa de datos (`createGuest`/`updateGuest`) además filtra a las columnas editables.
- **Empresas (`PATCH /api/companies/[id]`):** `companyUpdateSchema` estricto (name, rut, contact_*, notes, discount_type/value, credit_days, precio_preferencial/normal, is_active). `id`, `created_at`, `updated_at` los fija el servidor. El id de la URL se valida en PATCH y DELETE. **Descuento parcial:** si llega solo `discount_type` o solo `discount_value`, el servidor lee lo guardado y valida la combinación efectiva (porcentaje ≤ 100; 404 si la empresa no existe). **`/panel/empresas` al editar envía solo los campos modificados** (`src/lib/companies/form-payload.ts`): un precio o descuento `null` histórico ya no se convierte en 0 al guardar otro dato.
- **Consumo de comidas (`PUT /api/meal-consumption/[id]`):** contrato público estricto (eleccion A/B/null, estado_whatsapp, whatsapp_enviado_at ISO, notas). `precio_snapshot` y `menu_servido_id` ya no se aceptan del navegador: solo el servidor los calcula al elegir A/B (lógica de tarifas sin cambios). Quitar la elección conserva precio y plato anteriores; volver a elegir los recalcula con la tarifa vigente (regla existente, no modificada).
- **Observaciones no tocadas (decisión comercial/otro alcance):** `POST /api/companies` ignora `precio_preferencial`/`precio_normal` al crear; con tarifa de empresa igual a 0 (no null) el servidor guarda snapshot 0 con la nota «Precio no configurado»; volver a elegir A/B sobrescribe el snapshot con la tarifa de hoy (si ya no hay tarifa, queda null + nota); `POST /api/meal-services/[id]/consumption/manual` queda fuera de esta ronda; `ReservationFormModal` ignora la respuesta del PUT de email del huésped (ahora un email con formato inválido se rechaza en silencio en vez de guardarse).
- **Validación (32B):** `npm ci` limpio; `npm test` 368/368; `tsc --noEmit` 10 errores (= master); `next build` correcto; `git diff --check` limpio. `npm audit`: 6 moderadas, todas de producción (cadena `exceljs → archiver → archiver-utils/zip-stream → glob/rimraf`), **idénticas a master (mismo `package-lock.json`)**; no se actualizó nada.
- **Funcional en `anduschile-testing` (`fswcpfscdanufxqlubut`), tanda ficticia «S04»:** 53 comprobaciones en el recorrido principal (NAV: 20/21 en esa corrida + API 32/32); la única fallida fue una espera de redirección de housekeeping y pasó 12/12 en la repetición aislada. Navegador real: crear/editar huésped, editar empresa (null preservado), activar/desactivar, elegir A/B, comensal sin alojamiento, WhatsApp. Peticiones API autenticadas: campos prohibidos (400, filas sin cambios por comparación completa), descuento parcial, quitar/reelegir elección, roles y sin sesión. Evidencia fuera del repositorio (`_evidencia_seg04/`).
- **Corrección de la revisión independiente (32C):**
  - **Voucher / correo del huésped (`ReservationFormModal`):** antes el `PUT /api/guests` del correo se ignoraba; si el servidor lo rechazaba, el voucher (que usa el correo **persistido**) podía ir a la dirección anterior mientras la interfaz mostraba la nueva. Ahora `src/lib/guests/email-update.ts` valida el correo con el mismo esquema del backend, comprueba `res.ok` y `ok:true`, y ante cualquier fallo (inválido, 4xx/5xx, red, respuesta rara) devuelve el error y **no guarda la reserva ni envía el voucher**. Correo sin cambios o vacío: no hay llamada (reserva sin correo sigue permitida). Bloqueos de doble envío, control documental y solapamiento intactos; no se rediseñó el formulario.
  - **Concurrencia de descuentos (`PATCH /api/companies/[id]`):** en el descuento parcial el `UPDATE` queda condicionado (`.eq`/`.is` para null) a que `discount_type` y `discount_value` leídos para validar sigan vigentes; si no, **409** «modificada por otra solicitud… recarga los datos» y no se sobrescribe el cambio ajeno. Control optimista sin migración; no cambia reglas comerciales.
  - **Fila afectada:** PATCH y DELETE de empresas usan `.select("id")`: sin fila → **404**; error de base → **500** (ya no se confunde con 404; la lectura previa usa `maybeSingle`); éxito conserva `{ success: true }`.
  - **Pruebas:** `tests/seg04-32c.test.ts` (10) con una base simulada **con estado que aplica los filtros del UPDATE** y permite intercalar solicitudes; verificado por mutación: sin el filtro condicional las 3 pruebas de concurrencia fallan. Más el ajuste del simulador de `seg04-payloads`.
  - **Real en testing (anduschile-testing):** formulario de reservas en navegador (Edge) con send-voucher interceptado (sin correos): correo válido, sin cambios, sin correo, inválido + voucher, rechazo simulado del servidor + voucher/Guardar y voucher válido; y 20 rondas de dos PATCH simultáneos reales de descuento. Corrida final limpia: **16/16** (10 navegador + 6 API); en las 20 rondas hubo 19 respuestas 409 y 0 estados `porcentaje > 100`, sin ningún 500. Corridas previas del guion (10, 14, 20, 24) fallaron por defectos del propio guion o precondiciones de datos (selectores, campo Total obligatorio, correo ya aplicado), no por la aplicación.
  - **Validación 32C:** `npm test` 378/378; `tsc` 10 errores (= base); build correcto; `git diff --check` limpio.
- Sin migraciones SQL. Pendientes sin cambios: ACL de LB-COT-02, permisos de `hostal_quotes_id_seq`, H-06.

# LB-CAL-03 — recuperación local de nombres de acompañantes

Base: `panel-testing-webintegracion` @ `7f87f68` (WEB67A Fase 6C). Corrección aprobada para
publicación exclusivamente Preview testing. Sin escrituras SQL ni cambios de permisos, endpoints o datos.

La sección de nombres ya existía desde `cf6fd11` y continuaba en `e513b41`. Fue retirada por
`5b93579` al compactar el tooltip (PANEL-57B). Se recupera esa sección dentro del tooltip actual,
conservando portal, retardo 500 ms, cancelación al pulsar/salir/arrastrar y ancho máximo 300 px.
No se revierte el componente completo a una versión histórica.

Se muestran exclusivamente nombres de `companions_json` (objetos name/full_name o strings),
conservando orden y nombres coincidentes. Entradas sin nombre se indican como tales; no se
transforman IDs, documentos o cantidades de adultos/niños en personas ficticias. Sin nombres:
«Sin nombres de acompañantes registrados». El titular admite varias líneas para evitar recorte.
`+N` de las barras compactas mantiene su cálculo original; adultos/niños permanecen visibles.
No se extraen nombres de notas libres ni se consultan fichas de huéspedes adicionales.

Lectura remota acotada, autorizada por José: `PRB-010`/#10 en Supabase testing
`fswcpfscdanufxqlubut` contiene titular «Persona Ficticia Cinco», 4 adultos/0 niños y tres entradas
con nombre: «Persona Ficticia Dos», «Persona Ficticia Tres», «Acompañante Pendiente Tres Ficticio».
La omisión es de presentación. Esa lectura no cambió ningún dato.

Pruebas focalizadas:

```bash
node --import tsx --experimental-test-module-mocks --test tests/panel57a.test.ts tests/lb-cal-03.test.ts
# 12/12
```

Evidencia visual: **44 comprobaciones** en Chromium headless, 1440×900. Se renderizan los
componentes reales CalendarTimelineView, CalendarMonthView, CalendarExternalCell y
ReservationBlock en fixture local aislado. Comparación «antes» toma ReservationBlock y
tooltipFacts desde la base fija `7f87f68`; «después» usa el worktree. Datos de nombres sintéticos de #10;
fechas, habitación y precio de demostración. No son capturas de sesión autenticada o deployment.

- [Semana antes](evidencia/week-antes.png) / [después](evidencia/week-despues.png).
- [Día](evidencia/day-despues.png), [mes](evidencia/month-despues.png), [derivaciones](evidencia/external.png).
- [Sin nombres](evidencia/empty.png), [nómina parcial](evidencia/partial.png), [nombre largo/HTML literal](evidencia/long.png).
- [Resultado de 44 controles](evidencia/resultado.json).

Reproducción visual, con Playwright/Chromium y sus bibliotecas ya disponibles localmente:

```bash
LB_CAL03_PLAYWRIGHT_PATH=/ruta/local/al/paquete/playwright node tests/visual/lb-cal-03.mjs
```

No se añaden dependencias ni configuración del producto. El runner sirve solo en 127.0.0.1,
bloquea red externa del navegador y elimina bundles temporales al terminar. La única sustitución
de módulo es la constante EXTERNAL_ROOM_ID para evitar importar acceso DB dentro del fixture.
La compilación CSS utiliza Tailwind real del proyecto. Sin autenticación ni API simuladas en el
producto, sin rutas de demostración publicables y sin acceso a Supabase desde el navegador.

ESLint en helper/tests nuevos: sin errores. ReservationBlock conserva dos diagnósticos
preexistentes en líneas no modificadas (`react-hooks/set-state-in-effect` y `prefer-const`),
confirmados contra HEAD. No se corrigieron dentro de este alcance. No se repitió la suite WEB67A.

Pendiente validación visual de José tras la publicación testing autorizada. No se acredita
sesión autenticada después del cambio ni interacción táctil sin hover; se conserva el mecanismo
de hover existente. No se cambian formularios, lógica de traslado, datos o privilegios.

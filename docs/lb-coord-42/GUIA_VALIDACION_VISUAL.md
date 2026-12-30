# Guía de validación visual — Libro del Día (LB-COORD-42A)

Entorno: Preview aislado conectado SOLO a testing `fswcpfscdanufxqlubut`; correo, pagos y OTA apagados. Datos: `seed_testing_libro_dia.sql` (códigos `PRB42-xx`, personas «Ficticia»). URL: `/panel/libro-dia?date=2027-03-10`.

## Qué debe verse (día 2027-03-10)
| Zona | Esperado |
|---|---|
| Total del día (sin repetir) | 11 reservas, 10 hab., 23 pasajeros previstos (20 Ad. + 3 Ni.), 22 registrados, 2 con diferencia *(la cancelada no cuenta; el turno de la Hab. 8 cuenta 2 reservas en 1 habitación)* |
| Llegan pendientes | 6: PRB42-01, 02, 04, 05, 10 (pendiente de confirmar) y 11 |
| Ya ingresadas | 2 (PRB42-03 y 06); también aparecen como tarjetas en Hospedados |
| Salen pendientes | 1: PRB42-08 · Check-out realizado: 1 (PRB42-09) |
| Hospedados | 03, 06 y 07 (solo check-in efectivo) |
| Advertencia ámbar | solo PRB42-05 (2 declarados, 3 registrados) y PRB42-06 (3 declarados, 1 registrado); informativa |
| Tarjeta 04 | 2 Ad. + 2 Ni., 3 acompañantes por nombre, 3 noches, valor $420.000, empresa |
| No aparece | PRB42-12 (cancelada) |
Estado documental solo aparece si el Preview tiene `LB_EMP_DOC_CONTROL=1`; si no, no se muestra (no es error).

## Pasos por dispositivo
1. **Computador (≥1280 px):** 3 columnas; contadores bajo cada título; sin texto cortado; botones Check-in/Check-out visibles.
2. **Tablet (768–1024 px):** 2 columnas; el total del día no desborda; tarjetas legibles.
3. **Celular (≤414 px):** 1 columna; nombres largos de acompañantes se parten sin scroll horizontal; botones grandes y alcanzables; fecha editable.
4. Cambiar la fecha a 2027-03-09 y 2027-03-11: los contadores cambian coherentemente.
5. (Opcional, solo testing) Hacer check-in de PRB42-01: pasa de «Llegan pendientes» a «Ya ingresadas»/«Hospedados»; el acumulado de llegadas no cambia. Check-out de PRB42-08: pasa a «Check-out realizado». Para repetir hay que limpiar con `limpieza_testing_libro_dia.sql` (destructivo, autorización aparte).
Aprobado si todo lo anterior coincide; anotar capturas por dispositivo.

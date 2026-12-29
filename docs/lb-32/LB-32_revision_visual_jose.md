# LB-32 — Revisión visual consolidada para José (entorno de PRUEBAS, datos sintéticos)

Entorno: Preview protegido de `testing/lb32-validacion` conectado al proyecto Supabase de pruebas. No hay correos, pagos ni OTA. No usar credenciales reales. Si el candado de Vercel pide inicio de sesión, entra con tu cuenta de Vercel.

## Dirección (copiar a Perplexity o al navegador)
```
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/login
```
Usuarios sintéticos (la contraseña la entrega PANEL Claude por el canal acordado, nunca en este documento):
```
lb32-recepcion@prueba.invalid
lb32-supervisor@prueba.invalid
lb32-superadmin@prueba.invalid
```

## URLs de cada paso
```
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/cotizaciones/tarifas
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/cotizaciones/tarifas-publicas
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/usuarios
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/auditoria
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/calendarios-externos
https://hostal-loreto-belen-panel-git-b678a0-joseurraira-9244s-projects.vercel.app/panel/mi-cuenta
```

## Pasos y resultados esperados (≈25 min; usa una ventana privada por rol)
| # | Rol | Paso | Esperado |
|---|---|---|---|
| 1 | Recepción | Entrar; abrir `/panel/cotizaciones/tarifas`, `/tarifas-publicas`, `/usuarios` | Cada URL te devuelve a `/panel`; el menú no muestra Tarifas, Usuarios ni Auditoría |
| 2 | Recepción | `/panel/calendarios-externos` | Sin botones «Sincronizar»; sin configuración de calendarios |
| 3 | Recepción | `/panel/mi-cuenta`: cambiar tu contraseña (actual + nueva de 14+ caracteres) | Se acepta; cierra sesión y entra con la nueva; luego vuelve a la original |
| 4 | Supervisor | Entrar; menú | Ve Tarifas y Tarifa pública; NO ve Usuarios, Auditoría ni configuración OTA |
| 5 | Supervisor | `/panel/usuarios` y `/panel/auditoria` | Vuelve a `/panel` |
| 6 | Supervisor | `/panel/calendarios-externos` | Sin botones «Sincronizar» ni administración de calendarios |
| 7 | Supervisor | Tarifas del cotizador: cambiar «Doble» +1.000 y guardar | Se guarda; el historial muestra tu usuario y hora |
| 8 | Supervisor | Abre Tarifas en dos pestañas; guarda en la primera, luego en la segunda | La segunda avisa que otra persona cambió y NO sobrescribe |
| 9 | Supervisor | Devuelve «Doble» a su valor original | Se guarda; el historial lo muestra |
| 10 | Supervisor | Tarifa pública: cambiar un valor y guardar | Se guarda con historial; no existe botón «Retirar tarifa» |
| 11 | Superadmin | `/panel/usuarios`, `/panel/auditoria` | Accesibles (no cambies usuarios) |
| 12 | Superadmin | `/panel/calendarios-externos` | Ve «Sincronizar»; al pulsar, avisa que la sincronización está apagada en este entorno (no hace nada) |
| 13 | Los 3 | Mi cuenta → cambiar contraseña con una clave actual incorrecta | Se rechaza con mensaje claro |
Candado de precios (reserva de prueba sintética): con Recepción, intentar editar el precio de una reserva particular directa con tarifa vigente → se bloquea; Superadmin puede hacerlo solo con motivo escrito. No crees reservas nuevas; usa una reserva «Persona Ficticia» existente y deja el valor como estaba.

## Matriz OTA manual que debe observarse
Recepción: sin autorización · Supervisor: sin autorización · Superadmin: autorizado (en pruebas la sincronización responde «apagada»).

## Qué reportar
Por cada fila: OK / no OK + captura. Todo lo no OK se corrige antes de proponer la publicación.

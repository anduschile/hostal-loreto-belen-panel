import {abrir,login,shot,chk,rest} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"superadmin"); await page.waitForTimeout(2500);
const r=(await rest("hostal_reservations?code=eq.R20261204041118&select=id,status,check_out,notes"))[0];
await page.goto(`http://localhost:3100/panel/documentos?reserva=${r.id}`); await page.waitForSelector('section[aria-label="Documentos de la reserva"]');
const t=await page.locator('section[aria-label="Documentos de la reserva"]').innerText();
chk(/checked_out/.test(t)&&/R20261204041118/.test(t),"tras recargar, la reserva histórica abre en estado checked_out"); console.log(t.slice(0,300));
await shot(page,"hist__persistida"); await b.close();

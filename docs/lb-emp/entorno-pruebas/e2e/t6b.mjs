import {abrir,login,shot,rest,chk} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"superadmin"); const U="http://localhost:3100";
await page.waitForTimeout(2500); await page.goto(U+"/panel/dashboard"); await page.waitForSelector('[data-testid=count-retiradas]');
const t=await page.locator('section[aria-label="Control documental de salidas"]').innerText(); console.log(t);
chk(/Facturación pendiente: 2/.test(t),"facturación pendiente: 2 estadías finalizadas bajo seguimiento (PRB-001 completa y PRB-009 retirada)");
chk(/Retiradas sin regularizar: 1/.test(t),"retirada sin regularizar: solo PRB-009 (PRB-001 salió completa)");
await shot(page,"dash__final_checkouts");
await b.close();

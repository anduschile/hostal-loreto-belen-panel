import {abrir,login,shot,rest,chk} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"superadmin"); const U="http://localhost:3100";
page.on("response",async r=>{ if(r.url().includes("/api/reservations")&&r.request().method()!=="GET") console.log("RESP",r.request().method(),r.status(),(await r.text()).slice(0,400)); });
await page.waitForTimeout(2500); await page.goto(U+"/panel/libro-dia"); await page.waitForSelector('button:has-text("Check-out")');
console.log("botones",await page.locator('button:has-text("Check-out")').count());
const card=page.locator('div').filter({hasText:"Persona Ficticia Uno"}).filter({has:page.locator('button:has-text("Check-out")')}).last();
await card.locator('button:has-text("Check-out")').click(); await page.waitForTimeout(3500); await shot(page,"probe_co1");
console.log("dialogos",await page.locator('[role=dialog]').count(), (await rest("hostal_reservations?code=eq.PRB-001&select=status"))[0].status);
await b.close();

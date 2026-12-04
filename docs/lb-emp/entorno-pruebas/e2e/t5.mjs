import {abrir,login,shot,rest,chk,resId} from "./lib.mjs";
const b=await abrir(); const {ctx,page}=await login(b,"superadmin"); const U="http://localhost:3100";
const errs=[]; page.on("pageerror",e=>errs.push(e.message));
const num=async(t)=>parseInt((await page.locator(`[data-testid=${t}]`).first().innerText()).replace(/\D+/g," ").trim().split(" ").pop());
await page.waitForTimeout(2500); await page.goto(U+"/panel/dashboard"); await page.waitForSelector('[data-testid=count-urgentes]');
const u0=await num("count-urgentes"), p0=await num("count-proximas");
console.log("dashboard",u0,p0,await page.locator("[data-testid=coverage]").innerText());
await shot(page,"dash__estado_actual");
const page2=await ctx.newPage();
const dm=async(code)=>{ const id=await resId(code); await page2.goto(`${U}/panel/documentos?reserva=${id}`); await page2.waitForSelector('section[aria-label="Documentos de la reserva"]'); };
async function reg(tipo,ref,alcance="Toda la reserva"){ await page2.selectOption('form select >> nth=0',{label:tipo}); await page2.selectOption('form select >> nth=1',{label:alcance}); await page2.fill('form input[maxlength="80"]',ref); await page2.click('form button:has-text("Registrar")'); await page2.waitForSelector(`td:has-text("${ref}")`); await page2.waitForTimeout(500); }
await dm("PRB-001");
for(let k=0;k<4;k++){ const bt=page2.locator('tr:has-text("OC-TEST-001") >> text=Invalidar'); if(!(await bt.count())) break; await bt.first().click(); await page2.fill('input[placeholder^="Motivo"]',"prueba de actualización periódica"); await page2.click('button:has-text("Confirmar")'); await page2.waitForTimeout(1500); }
await page2.waitForSelector('[data-testid=faltan]');
const t0=Date.now(); let u1=u0; while(Date.now()-t0<100000){ await page.waitForTimeout(5000); u1=await num("count-urgentes"); if(u1!==u0) break; }
chk(u1===u0+1,`actualización periódica: dashboard abierto pasó de ${u0} a ${u1} salidas urgentes sin recargar (${Math.round((Date.now()-t0)/1000)} s)`);
await shot(page,"dash__tras_refresco_periodico");
await reg("Orden de compra (OC)","OC-TEST-001C");
chk(await page2.locator('[data-testid=completo]').isVisible(),"PRB-001 completa nuevamente (OC-TEST-001C + CECO)");
await dm("PRB-002"); await reg("HES","HES-TEST-002");
const f2=await page2.locator('[data-testid=faltan]').innerText().catch(()=>"(completo)");
console.log("PRB-002:",f2);
chk(/CECO/.test(f2),"PRB-002: HES satisface 'OC o HES' pero sigue pendiente el CECO del acompañante sin identificar");
await shot(page2,"docs__prb002_estado");
console.log("pageerrors",errs.length); await b.close();

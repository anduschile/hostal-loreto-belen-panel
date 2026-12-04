import {abrir,login,shot,rest,chk} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"superadmin");
const errs=[]; page.on("pageerror",e=>errs.push(e.message));
async function abrirModal(nombre){
  await page.goto("http://localhost:3100/panel/empresas"); await page.waitForSelector(`[aria-label="Condiciones de ${nombre}"]`);
  await page.click(`[aria-label="Condiciones de ${nombre}"]`); await page.waitForSelector('[role=dialog] input[type=checkbox]');
}
const flag=(t)=>page.locator('[role=dialog] label',{hasText:t}).first().locator('input');
async function grupo(i,kinds){ for(const k of kinds){ await page.locator('[role=dialog] fieldset > div').nth(i).locator('label',{hasText:k}).locator('input').check(); } }
async function guardar(){ await page.click('button:has-text("Guardar condiciones")'); await page.waitForSelector('[role=dialog]',{state:'detached',timeout:15000}); }
// Persistencia tras recarga
const t=await rest("hostal_company_terms?select=company_id,doc_tracking,ceco_required,ceco_mode,version&order=company_id"); console.log(JSON.stringify(t));
const g=await rest("hostal_company_doc_groups?select=*&order=company_id,group_no");console.log(JSON.stringify(g));
const G=await rest('hostal_company_doc_groups?select=*'); console.log(JSON.stringify(G).slice(0,500));
chk(t.length===3 && t.every(x=>x.doc_tracking),"3 empresas con seguimiento guardado");
await abrirModal("Constructora Ficticia Sur Ltda."); 
chk(await flag("CECO requerido").isChecked(),"Sur: CECO requerido persiste tras recargar");
chk((await page.inputValue('[role=dialog] select'))==="pasajero","Sur: modalidad individual persiste");
chk(await page.locator('[role=dialog] fieldset > div').nth(0).locator('label',{hasText:"HES"}).locator('input').isChecked(),"Sur: grupo 'OC o HES' persiste");
await shot(page,"cfg__sur_persistido");
await page.click('[role=dialog] button[aria-label=Cerrar]');
console.log("pageerrors",errs.length); await b.close();

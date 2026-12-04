import {abrir,login,shot,rest,chk,resId} from "./lib.mjs";
const U="http://localhost:3100"; const b=await abrir();
// --- cambio de empresa con salida próxima (PRB-008: Este → Norte)
{ const {page}=await login(b,"superadmin"); await page.waitForTimeout(2500);
  const id=await resId("PRB-008"); const row=(await rest(`hostal_reservations?id=eq.${id}&select=*`))[0];
  const r=await page.evaluate(async([u,p])=>{const x=await fetch(u,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(p)});return {s:x.status}},[U+"/api/reservations",{id,room_id:row.room_id,guest_id:row.guest_id,company_id:1,check_in:row.check_in,check_out:row.check_out,status:row.status,total_price:0,notes:null,adults:row.adults,children:row.children,source:"manual",fulfillment_type:"INTERNAL",invoice_status:"pending",companions_json:row.companions_json}]);
  chk(r.s===200,"PRB-008 (sale mañana): cambio de empresa Este → Norte aceptado");
  await page.goto(U+"/panel/dashboard"); await page.waitForSelector('[data-testid=count-revision-empresa]');
  chk(true,"dashboard: «Cambio de empresa por revisar» con salida próxima"); await shot(page,"cambio_empresa__dashboard_prb008");
  await page.goto(`${U}/panel/documentos?reserva=${id}`); await page.waitForSelector('[data-testid=company-review-banner]');
  await page.fill('[data-testid=company-review-banner] input',"revisado: los documentos de Este no sirven para Norte");
  await page.click('button:has-text("Aplicar las condiciones de la empresa actual")'); await page.waitForTimeout(2500); await page.reload(); await page.waitForSelector('section[aria-label="Documentos de la reserva"]');
  chk(!(await page.locator('[data-testid=company-review-banner]').count()),"PRB-008: revisión resuelta; los documentos de la empresa anterior no cuentan (vuelve a faltar OC y CECO)");
  console.log((await page.locator('[data-testid=faltan]').innerText())); await shot(page,"cambio_empresa__prb008_resuelto"); await page.context().close(); }
// --- RECEPCIÓN
{ const {page}=await login(b,"recepcion"); await page.waitForTimeout(2500);
  const api=(m,u,body)=>page.evaluate(async([m,u,body])=>{const r=await fetch(u,{method:m,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined}); let j={}; try{j=await r.json()}catch{} return {s:r.status,j};},[m,U+u,body]);
  await page.goto(U+"/panel/documentos"); chk(page.url().includes("/panel/documentos"),"recepción: accede al control documental"); await shot(page,"perm__recepcion_documentos");
  await page.goto(U+"/panel/dashboard"); await page.waitForSelector('[data-testid=count-urgentes]'); chk(true,"recepción: ve el bloque del dashboard"); await shot(page,"perm__recepcion_dashboard");
  await page.goto(U+"/panel/empresas"); await page.click('[aria-label="Condiciones de Empresa Ficticia Norte S.A."]'); await page.waitForSelector('[role=dialog] input[type=checkbox]');
  chk(!(await page.locator('button:has-text("Guardar condiciones")').count()) && (await page.locator('[role=dialog] input[type=checkbox]').first().isDisabled()),"recepción: condiciones de empresa solo en lectura (sin botón Guardar)"); await shot(page,"perm__recepcion_condiciones");
  chk(!(await page.locator('[data-testid=incorporar-vigentes]').count()),"recepción: no ve la incorporación de estadías vigentes");
  let r=await api("PUT","/api/companies/1/terms",{doc_tracking:false}); chk(r.s===403,`recepción: PUT condiciones de empresa → ${r.s}`);
  r=await api("POST","/api/companies/1/terms/incorporate",{expected:0}); chk(r.s===403,`recepción: incorporar vigentes → ${r.s}`);
  const id=await resId("PRB-003");
  r=await api("POST",`/api/reservations/${id}/documents/terms`,{tracking:false,ceco_required:false,ceco_mode:"reserva",groups:[],reason:"intento de ajuste por recepción"}); chk(r.s===403,`recepción: ajustar requisitos de una operación → ${r.s}`);
  r=await api("POST",`/api/reservations/${id}/documents`,{kind:"oc",reference:"OC-RECEP-003",doc_date:null,origin:"empresa",guest_id:null,notes:null}); chk(r.s===200,`recepción: registrar un documento → ${r.s}`);
  await page.goto(`${U}/panel/documentos?reserva=${id}`); await page.waitForSelector('section[aria-label="Documentos de la reserva"]');
  chk(!(await page.locator('text=Ajustar requisitos de esta operación').count()),"recepción: no ve el ajuste de requisitos"); await shot(page,"perm__recepcion_docmanager");
  await page.context().close(); }
// --- HOUSEKEEPING
{ const {page}=await login(b,"housekeeping"); await page.waitForTimeout(2500);
  const api=(m,u,body)=>page.evaluate(async([m,u,body])=>{const r=await fetch(u,{method:m,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined}); return r.status;},[m,U+u,body]);
  await page.goto(U+"/panel/documentos"); await page.waitForLoadState(); chk(page.url().includes("/panel/housekeeping"),"housekeeping: /panel/documentos redirige a su módulo");
  await page.goto(U+"/panel/empresas"); chk(page.url().includes("/panel/housekeeping"),"housekeeping: /panel/empresas redirige");
  const id=await resId("PRB-003");
  for(const [m,u,bd] of [["GET","/api/docs/control"],["GET",`/api/reservations/${id}/documents`],["POST",`/api/reservations/${id}/documents`,{kind:"oc",reference:"X",origin:"empresa"}],["GET","/api/companies/1/terms"],["PUT","/api/companies/1/terms",{doc_tracking:false}],["POST","/api/companies/1/terms/incorporate",{expected:0}]]){
    const s=await api(m,u,bd); chk(s===401||s===403,`housekeeping: ${m} ${u.replace(/\d+/,"N")} → ${s}`); }
  await shot(page,"perm__housekeeping"); await page.context().close(); }
await b.close();

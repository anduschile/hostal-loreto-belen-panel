import {abrir,login,shot,rest,chk} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"superadmin");
const errs=[]; page.on("pageerror",e=>errs.push(e.message));
for(const [n,esp] of [["Empresa Ficticia Norte S.A.",["PRB-001","PRB-009"]],["Constructora Ficticia Sur Ltda.",["PRB-002","PRB-010"]],["Servicios Ficticios del Este SpA",["PRB-003","PRB-008"]]]){
  await page.goto("http://localhost:3100/panel/empresas"); await page.click(`[aria-label="Condiciones de ${n}"]`);
  await page.waitForSelector('[data-testid=incorporar-vigentes]');
  await page.click('[data-testid=incorporar-vigentes] button:has-text("Revisar alcance")');
  await page.waitForSelector('[data-testid=incorporar-vigentes] ul');
  const li=await page.locator('[data-testid=incorporar-vigentes] li').allInnerTexts();
  chk(esp.every(c=>li.some(t=>t.includes(c))) && li.length===esp.length, `${n}: alcance = ${esp.join(", ")} (mostrado: ${li.map(t=>t.split(" ·")[0]).join(", ")})`);
  if(n.startsWith("Empresa Ficticia")) await shot(page,"inc__alcance_norte");
  await page.click('[data-testid=incorporar-vigentes] button:has-text("Incorporar")'); await page.waitForTimeout(2500);
}
const dt=await rest("hostal_reservation_doc_terms?select=reservation_id,origin,tracking,ceco_required,ceco_mode,required_groups");
const rs=await rest("hostal_reservations?select=id,code,status&code=like.PRB-*");
const byId=Object.fromEntries(rs.map(r=>[r.id,r.code]));
console.log(dt.map(d=>byId[d.reservation_id]+":"+d.origin).sort().join(" "));
chk(dt.length===6 && dt.every(d=>d.origin==="incorporacion_vigente"),"6 estadías incorporadas con origen 'incorporacion_vigente'");
const web=dt.find(d=>byId[d.reservation_id]==="PRB-006"); chk(!web,"PRB-006 (pendiente web) NO incorporada");
const fin=dt.filter(d=>["PRB-004","PRB-005"].includes(byId[d.reservation_id])); chk(fin.length===0,"estadías finalizadas (PRB-004/005) NO incorporadas");
const refs=await rest("hostal_doc_refs?select=id"); chk(refs.length===0,"ningún documento se marcó como recibido al incorporar");
console.log("pageerrors",errs.length); await b.close();

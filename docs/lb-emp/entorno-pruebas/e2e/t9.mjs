import {abrir,login,shot,chk} from "./lib.mjs";
const b=await abrir(); const {page}=await login(b,"housekeeping"); await page.waitForTimeout(2500);
for(const p of ["/panel/documentos","/panel/empresas","/panel/dashboard"]){
  try{ await page.goto("http://localhost:3100"+p); }catch(e){}
  await page.waitForURL(u=>u.pathname.startsWith("/panel/housekeeping"),{timeout:15000}).catch(()=>{});
  console.log(p,"->",new URL(page.url()).pathname);
  chk(new URL(page.url()).pathname.startsWith("/panel/housekeeping"),`housekeeping: ${p} redirige a su módulo`); }
await shot(page,"perm__housekeeping_redirige"); await b.close();

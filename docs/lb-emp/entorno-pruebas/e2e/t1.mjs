import {abrir,login,shot,BASE} from "./lib.mjs";
const b=await abrir();
const rutas=["/panel/dashboard","/panel/empresas","/panel/reservas","/panel/libro-dia","/panel/cotizaciones","/panel/housekeeping","/panel/calendario","/panel/usuarios","/panel/documentos"];
for (const rol of ["superadmin","recepcion","housekeeping"]) {
  const {ctx,page}=await login(b,rol);
  console.log(rol,"login ->",new URL(page.url()).pathname);
  for (const r of rutas){
    const errs=[]; page.removeAllListeners("response");
    page.on("response",x=>{ if(x.status()>=500) errs.push(x.status()+" "+x.url().replace(BASE,"")); });
    await page.goto(BASE+r,{waitUntil:"networkidle",timeout:90000}).catch(e=>errs.push("nav:"+e.message.slice(0,60)));
    await page.waitForTimeout(800);
    const txt=(await page.locator("body").innerText()).replace(/\s+/g," ").slice(0,90);
    console.log(` ${rol} ${r} -> ${new URL(page.url()).pathname} | ${txt} | err:${errs.join(",")||"-"}`);
    if(rol==="superadmin") await shot(page,"pre_"+r.replace(/\//g,"_"));
  }
  await ctx.close();
}
await b.close();

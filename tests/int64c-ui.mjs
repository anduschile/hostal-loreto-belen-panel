// Componente OTA real en navegador, fronteras ficticias; sin Supabase, .env ni red externa.
// INT64_PLAYWRIGHT_RUNTIME=/ruta/al/package.json/de/un/runtime/con/playwright node tests/int64c-ui.mjs
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const require=createRequire(import.meta.url);
const runtime=process.env.INT64_PLAYWRIGHT_RUNTIME;
if(!runtime){console.error('NO EJECUTADO: falta INT64_PLAYWRIGHT_RUNTIME.');process.exit(3);}
const {chromium}=createRequire(resolve(runtime))('playwright');
const {build}=require('esbuild');
const root=resolve(new URL('..',import.meta.url).pathname);
const folder=await mkdtemp(join(tmpdir(),'int64c-ui-'));
const output=join(folder,'app.js');
await build({stdin:{contents:`import {createRoot} from 'react-dom/client'; import IcalClient from './src/app/panel/calendarios-externos/IcalClient'; createRoot(document.getElementById('root')).render(<IcalClient/>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',outfile:output,jsx:'automatic',define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'auth-fixture',setup(builder){builder.onResolve({filter:/^@\/contexts\/AuthContext$/},()=>({path:'auth',namespace:'fixture'}));builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`export const useAuth=()=>({role:new URLSearchParams(location.search).get('role')||'superadmin'});`,loader:'js'}));}}]});
const source=await readFile(output);
const server=createServer((req,res)=>{if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');res.end(source);}else{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html lang="es"><body><div id="root"></div><script src="/app.js"></script></body></html>');}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;let checks=0;
const check=(value,label)=>{assert.ok(value,label);checks++;console.log('ok - '+label);};
try{
 browser=await chromium.launch({headless:true,executablePath:process.env.INT64_CHROMIUM||undefined});
 const page=await browser.newPage();const requests=[];let unavailable=false;
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 let reviews=[{id:101,room_code:'INT64-FICTICIA',channel:'booking',start_date:'2027-01-01',end_date:'2027-01-05',state:'active',resolution:'pending',issue:'unreviewed',version:0,linked_reservation_id:null,copy_of_event_id:null,reservation_candidates:[{id:501,code:'FICT-EXACTA',start:'2027-01-01',end:'2027-01-05',exact:true,confirmable:true},{id:502,code:'FICT-PARCIAL',start:'2027-01-03',end:'2027-01-06',exact:false,confirmable:true}],event_candidates:[{id:100,channel:'airbnb',exact:true,resolution:'independent'}],history:[]},
 {id:102,room_code:'INT64-FICTICIA',channel:'airbnb',start_date:'2027-02-01',end_date:'2027-02-03',state:'gone',resolution:'pending',issue:'external_missing',version:0,linked_reservation_id:null,copy_of_event_id:null,reservation_candidates:[],event_candidates:[],history:[]}];
 await page.route('**/api/**',async route=>{
  const req=route.request();const path=new URL(req.url()).pathname;
  if(path==='/api/ical/review'){
   if(unavailable)return route.fulfill({status:503,json:{ok:false}});
   if(req.method()==='POST'){
    const body=req.postDataJSON();requests.push(body);const e=reviews.find(x=>x.id===body.event_id);assert.ok(e);assert.equal(body.expected_version,e.version);e.version++;
    e.resolution={link:'linked',copy:'copy',independent:'independent',reopen:'pending',release:'released'}[body.action];
    e.linked_reservation_id=body.action==='link'?body.target_id:null;e.copy_of_event_id=body.action==='copy'?body.target_id:null;e.history.unshift({at:'2026-12-13T20:00:00Z',actor:'superadmin-ficticio',action:body.action});
    return route.fulfill({json:{ok:true}});
   }
   return route.fulfill({json:{ok:true,data:reviews}});
  }
  if(path==='/api/ical/conflicts')return route.fulfill({json:{ok:true,data:[]}});
  if(path==='/api/ical/calendars')return route.fulfill({json:{ok:true,cron_configured:false,data:{rooms:[{id:99,code:'INT64-FICTICIA',name:'Habitación ficticia',room_type:'doble'}],calendars:[{id:'ficticio',room_id:99,channel:'booking',has_import_url:true,import_url_masked:'URL ficticia',is_active:true,last_status:'ok',last_sync_at:null,last_success_at:null,last_error:null,consecutive_failures:0,last_counts:null,active_blocks:1,export_url:null}]}}});
  throw Error('Petición inesperada: '+path);
 });
 const url='http://127.0.0.1:'+server.address().port;
 await page.goto(url);await page.getByRole('heading',{name:'Conciliación e incidencias'}).waitFor();
 const first=page.locator('article').filter({hasText:'Evento 101'});
 check(await first.getByRole('button',{name:'Confirmar vínculo',exact:true}).count()===1,'solo coincidencia exacta ofrece confirmar vínculo');
 check(await first.getByText(/coincidencia parcial/).count()===1,'coincidencia parcial se explica sin botón de fusión');
 await first.getByRole('button',{name:'Confirmar vínculo',exact:true}).click();await first.getByText(/Conciliado con reserva/).waitFor();
 check(requests.at(-1).target_id===501&&requests.at(-1).action==='link','confirmación envía candidata y versión al endpoint existente');
 await first.getByRole('button',{name:'Reabrir revisión'}).click();await first.getByText(/Pendiente de revisión/).waitFor();
 await first.getByRole('button',{name:'Confirmar copia',exact:true}).click();await first.getByText(/^Copia confirmada · Presente/).waitFor();
 check(requests.at(-1).target_id===100&&requests.at(-1).action==='copy','copia requiere confirmación explícita del origen');
 await first.getByRole('button',{name:'Confirmar independiente / rechazar coincidencias'}).click();await first.getByText(/^Ocupación independiente · Presente/).waitFor();
 check(requests.at(-1).action==='independent','rechazo de coincidencias conserva clasificación independiente');
 await page.locator('article').filter({hasText:'Evento 102'}).getByRole('button',{name:'Liberar bloqueo retenido'}).click();await page.getByText(/^Bloqueo liberado · Ausente/).waitFor();
 check(requests.at(-1).action==='release','desaparición requiere liberación administrativa explícita');
 await first.getByText('Historial de revisión').click();check(await first.getByText(/Usuario superadmin-ficticio/).count()===4,'historial muestra usuario, fecha y acciones');
 await page.goto(url+'?role=recepcion');await page.getByRole('heading',{name:'Conciliación e incidencias'}).waitFor();
 check(await page.getByRole('button',{name:/Confirmar vínculo|Confirmar copia|Reabrir revisión|Liberar bloqueo/}).count()===0,'recepción consulta sin controles de decisión');
 unavailable=true;await page.goto(url);await page.getByText(/La revisión todavía no está disponible/).waitFor();
 check(await page.getByRole('button',{name:'Sincronizar todo'}).isDisabled()&&await page.getByRole('button',{name:'Sincronizar',exact:true}).isDisabled(),'migración ausente suspende sincronización en interfaz');
 check(errors.length===0,'sin errores JavaScript del componente real');
 console.log(`INT64C UI: ${checks} comprobaciones aprobadas; navegador con API y sesión ficticias, sin conexiones externas.`);
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));await rm(folder,{recursive:true,force:true});}

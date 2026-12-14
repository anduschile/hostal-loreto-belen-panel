// INT-64D1: ejecución EXPLÍCITA contra testing autorizado. Nunca imprimir sesiones, URLs ni UID externos.
// INT64_MANAGED_TESTING=fswcpfscdanufxqlubut INT64_PLAYWRIGHT_RUNTIME=... INT64_CHROMIUM=... node --import tsx tests/int64d1-managed.mjs
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
const require=createRequire(import.meta.url);
const {loadEnvConfig}=require('@next/env');const {createClient}=require('@supabase/supabase-js');const {createServerClient}=require('@supabase/ssr');
const {syncCalendar}=await import('../src/lib/ical/sync.ts');
const ref='fswcpfscdanufxqlubut';
if(process.env.INT64_MANAGED_TESTING!==ref)throw Error('Requiere confirmación explícita del destino testing');
loadEnvConfig(process.cwd(),true,{info(){},error(){}});
if(process.env.NEXT_PUBLIC_SUPABASE_URL!==`https://${ref}.supabase.co`||process.env.ICAL_CRON_TOKEN||process.env.CRON_SECRET||process.env.RESEND_API_KEY)throw Error('Aislamiento no acreditado');
const url=process.env.NEXT_PUBLIC_SUPABASE_URL,anon=process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const db=createClient(url,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const base='http://localhost:3064';let stage='inicio',checks=0,browser;const contexts=[],authClients=[],touched=[];let fixtureRoom;
const hash=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const check=(ok,label)=>{stage=label;if(!ok)throw Error(label);checks++;console.log('ok - '+label);};
const take=async(p,label)=>{stage=label;const r=await p;if(r.error)throw Error(label);return r.data;};
const rpc=async(fn,args={})=>take(db.rpc(fn,args),'RPC '+fn);
const ledger=async(c,uid)=>take(db.from('hostal_ical_events').select('*').eq('calendar_id',c.id).eq('uid',uid).single(),'libro ficticio');
const apply=(c,events)=>rpc('hostal_ical_apply_feed',{p_calendar_id:c.id,p_events:events,p_trigger:'manual'});
const exported=async c=>(await rpc('hostal_ical_export_events',{p_token:c.export_token})).events;
const reservation=async id=>take(db.from('hostal_reservations').select('*').eq('id',id).single(),'reserva ficticia');
const ev=(uid,start,end)=>({uid,start_date:start,end_date:end});
const patch=async(table,id,values)=>take(db.from(table).update(values).eq('id',id),'actualización ficticia '+table);
const api=async(ctx,path,body)=>{stage='API '+path;const r=await ctx.request.fetch(base+path,{method:body?'POST':'GET',...(body?{data:body}:{})});return {status:r.status(),data:await r.json()};};
const decision=async(ctx,e,action,target=null)=>api(ctx,'/api/ical/review',{event_id:Number(e.id),action,target_id:target===null?null:Number(target),expected_version:Number(e.review_version)});
try{
 check(await rpc('hostal_ical_review_ready')===true,'PostgREST reconoce migración corregida');
 const allBefore=await take(db.from('hostal_reservations').select('*').order('id'),'estado previo de reservas');
 const prior=allBefore.filter(r=>r.room_id!==263),priorIds=prior.map(r=>r.id),priorHash=hash(prior);
 check(prior.length===29,'preestado de 29 reservas anteriores');
 const guestsBefore=hash(await take(db.from('hostal_guests').select('*').order('id'),'preestado de huéspedes'));
 const active=await take(db.from('hostal_ical_calendars').select('id').eq('is_active',true),'calendarios activos');check(active.length===0,'todos los calendarios inicialmente inactivos');
 const pilot=await take(db.from('hostal_ical_calendars').select('id,channel,export_token,import_url,is_active').eq('room_id',263),'piloto');
 check(pilot.length===2&&pilot.every(c=>c.import_url),'dos calendarios piloto configurados');
 const b=pilot.find(c=>c.channel==='booking'),a=pilot.find(c=>c.channel==='airbnb');
 touched.push(...pilot.map(c=>c.id));
 for(const c of pilot)await patch('hostal_ical_calendars',c.id,{is_active:true});
 for(const [label,c] of [['Booking',b],['Airbnb',a]]){
  stage='lectura real '+label;const out=await syncCalendar(db,c.id,{trigger:'manual',env:{LB_ICAL_SYNC:'1'}});
  check(out.status==='ok'&&out.counts.inserted===0,label+' real: lectura válida, sin altas nuevas');
 }
 const pilotEvents=await take(db.from('hostal_ical_events').select('id,start_date,end_date,review_version,resolution').eq('calendar_id',b.id).eq('state','active'),'eventos piloto');
 check(pilotEvents.length===4&&pilotEvents.reduce((n,e)=>n+(Date.parse(e.end_date)-Date.parse(e.start_date))/86400000,0)===13,'Booking H01 mantiene cuatro eventos y trece noches');
 const {chromium}=createRequire(process.env.INT64_PLAYWRIGHT_RUNTIME)('playwright');
 browser=await chromium.launch({executablePath:process.env.INT64_CHROMIUM,headless:true,args:['--no-sandbox']});
 const profiles=await take(db.from('hostal_users').select('role,email,supabase_user_id,is_active'),'perfiles ficticios');
 const roles={};
 for(const role of ['superadmin','recepcion','housekeeping']){
  const p=profiles.find(p=>p.role===role&&p.is_active&&/@prueba\.invalid$/i.test(p.email));check(!!p,'perfil ficticio existente '+role);
  const existing=await db.auth.admin.getUserById(p.supabase_user_id);check(!existing.error&&existing.data.user.email===p.email,'Auth corresponde a perfil ficticio '+role);
  const generated=await db.auth.admin.generateLink({type:'magiclink',email:p.email});if(generated.error)throw Error('sesión ficticia');
  const jar=new Map();const client=createServerClient(url,anon,{auth:{autoRefreshToken:false},cookies:{getAll:()=>[...jar].map(([name,value])=>({name,value})),setAll:values=>values.forEach(c=>jar.set(c.name,c.value))}});
  const signed=await client.auth.verifyOtp({token_hash:generated.data.properties.hashed_token,type:'email'});check(!signed.error&&signed.data.user.id===p.supabase_user_id,'sesión real de testing '+role);
  authClients.push(client);const ctx=await browser.newContext();contexts.push(ctx);await ctx.addCookies([...jar].map(([name,value])=>({name,value,url:base,sameSite:'Lax'})));roles[role]=ctx;
  const direct=await client.rpc('hostal_ical_review_ready');check(!!direct.error,'RPC privilegiada denegada al JWT '+role);
 }
 const anonymous=await browser.newContext();contexts.push(anonymous);check((await api(anonymous,'/api/ical/review')).status===401,'revisión sin sesión devuelve 401');
 for(const role of ['superadmin','recepcion','housekeeping'])check((await api(roles[role],'/api/ical/review')).status===(role==='housekeeping'?403:200),'permiso efectivo de lectura '+role);
 check((await decision(roles.recepcion,pilotEvents[0],'independent')).status===403,'recepción no puede decidir');
 for(const e of pilotEvents)check((await decision(roles.superadmin,e,'independent')).status===200,'clasificación explícita de evento piloto');
 const outB=await exported(b),outA=await exported(a);
 check(outB.length===0&&outA.length===4,'exportación piloto diferenciada: Booking cero, Airbnb cuatro');
 check(outA.reduce((n,e)=>n+(Date.parse(e.check_out)-Date.parse(e.check_in))/86400000,0)===13,'exportación piloto cubre trece noches');
 const again=await syncCalendar(db,b.id,{trigger:'manual',env:{LB_ICAL_SYNC:'1'}});check(again.status==='ok'&&again.counts.inserted===0&&again.counts.unchanged===4,'Booking H01: reimportación idempotente gestionada');
 const snapshot=hash(await take(db.from('hostal_reservations').select('*').eq('room_id',263).order('id'),'preestado fallo de red'));
 const failed=await syncCalendar(db,b.id,{trigger:'manual',env:{LB_ICAL_SYNC:'1'},fetchText:async()=>{throw Error('fallo de red simulado');}});
 check(failed.status==='error'&&hash(await take(db.from('hostal_reservations').select('*').eq('room_id',263).order('id'),'postestado fallo de red'))===snapshot,'fallo de red conserva íntegros los bloqueos piloto');
 check((await syncCalendar(db,b.id,{trigger:'manual',env:{LB_ICAL_SYNC:'1'}})).status==='ok','recuperación de lectura real después del fallo simulado');
 const fr=await take(db.from('hostal_rooms').insert({code:'INT64D1-'+Date.now(),name:'INT64D1 — pruebas sintéticas',room_type:'doble',status:'disponible',capacity_adults:2,capacity_children:0,sort_order:9099}).select('id').single(),'crear habitación ficticia');fixtureRoom=fr.id;
 const fixture=await take(db.from('hostal_ical_calendars').insert(['booking','airbnb'].map(channel=>({room_id:fr.id,channel,is_active:true}))).select('id,channel,export_token'),'crear calendarios sintéticos sin URL');touched.push(...fixture.map(c=>c.id));
 const fb=fixture.find(c=>c.channel==='booking'),fa=fixture.find(c=>c.channel==='airbnb');
 const manual=await take(db.from('hostal_reservations').insert({code:'INT64D1-M-'+fr.id,status:'confirmed',source:'manual',room_id:fr.id,check_in:'2027-03-10',check_out:'2027-03-14',nights:4,adults:1,children:0,total_price:0,amount_paid:0,fulfillment_type:'INTERNAL',notes:'Prueba sintética INT64D1; sin huésped ni ingreso'}).select('*').single(),'crear reserva administrativa sintética');
 const manualBefore=hash(manual);
 let feed=[ev('int64d1-link','2027-03-10','2027-03-14'),ev('int64d1-root','2027-04-10','2027-04-14'),ev('int64d1-target','2027-04-10','2027-04-14')];await apply(fb,feed);
 let link=await ledger(fb,'int64d1-link'),root=await ledger(fb,'int64d1-root'),target=await ledger(fb,'int64d1-target');
 const page=await roles.superadmin.newPage();let jsErrors=0;page.on('pageerror',()=>jsErrors++);page.on('dialog',d=>d.accept());
 await page.goto(base+'/panel/calendarios-externos');await page.getByRole('heading',{name:'Conciliación e incidencias'}).waitFor();
 const card=page.locator('article').filter({has:page.getByText(new RegExp('Evento '+link.id+'$'))});
 await card.getByRole('button',{name:'Confirmar vínculo'}).click();
 await page.waitForTimeout(1000);link=await ledger(fb,'int64d1-link');check(link.resolution==='linked','interfaz real confirma vínculo administrativo por API y PostgREST');
 check(hash(await reservation(manual.id))===manualBefore,'conciliación preserva todas las columnas administrativas sintéticas');
 for(const e of [root,target])check((await decision(roles.superadmin,e,'independent')).status===200,'rechazo de coincidencias mediante independencia explícita');
 await apply(fa,[ev('int64d1-copy','2027-04-10','2027-04-14'),ev('int64d1-unknown','2027-05-10','2027-05-14')]);
 let copy=await ledger(fa,'int64d1-copy'),unknown=await ledger(fa,'int64d1-unknown');root=await ledger(fb,'int64d1-root');
 check((await decision(roles.superadmin,copy,'copy',root.id)).status===200,'confirmación explícita de copia gestionada');
 check((await reservation(copy.reservation_id)).status==='cancelled','copia confirmada no duplica ocupación efectiva');
 root=await ledger(fb,'int64d1-root');target=await ledger(fb,'int64d1-target');
 const incompatible=await decision(roles.superadmin,root,'copy',target.id);check(incompatible.status===409&&incompatible.data.error.includes('copias asociadas'),'API rechaza raíz con dependientes con mensaje seguro');
 check((await decision(roles.superadmin,pilotEvents[0],'independent')).status===409,'API rechaza decisión obsoleta');
 const race=await Promise.all([decision(roles.superadmin,target,'independent'),decision(roles.superadmin,target,'independent')]);check(race.map(r=>r.status).sort().join(',')==='200,409','concurrencia gestionada: una decisión y un rechazo CAS');
 feed[1]=ev('int64d1-root','2027-04-11','2027-04-16');await apply(fb,feed);root=await ledger(fb,'int64d1-root');
 check(root.resolution==='independent'&&(await exported(fa)).some(e=>e.check_in==='2027-04-11'&&e.check_out==='2027-04-16'),'cambio de fechas conserva exportación gestionada');
 check((await reservation(copy.reservation_id)).status==='cancelled','copia antigua no prolonga ni rematerializa bloqueo al cambiar raíz');
 await patch('hostal_reservations',manual.id,{check_out:'2027-03-16',nights:6});link=await ledger(fb,'int64d1-link');
 check(link.resolution==='pending'&&link.linked_reservation_id===null&&link.propagation_confirmed,'cambio administrativo invalida vínculo y conserva identidad externa');
 check((await exported(fb)).some(e=>e.id===manual.id)&&(await exported(fa)).some(e=>e.id===link.reservation_id),'exportación conserva fechas administrativas nuevas y externas pendientes');
 check((await decision(roles.superadmin,link,'independent')).status===200,'rechazo explícito de coincidencia reabierta');
 await apply(fb,[feed[0]]);check((await reservation(root.reservation_id)).status==='cancelled'&&(await reservation(copy.reservation_id)).status==='cancelled','cancelación de raíz no deja bloqueo residual de copia');
 await apply(fa,[ev('int64d1-copy','2027-04-10','2027-04-14')]);unknown=await ledger(fa,'int64d1-unknown');
 check(unknown.state==='gone'&&(await reservation(unknown.reservation_id)).status==='blocked','evento desconocido desaparecido conserva protección interna');
 check((await decision(roles.superadmin,unknown,'release')).status===200&&(await reservation(unknown.reservation_id)).status==='cancelled','liberación humana de bloqueo retenido');
 const review=(await api(roles.superadmin,'/api/ical/review')).data.data;
 const reviewed=review.find(e=>e.id===Number(link.id));check(reviewed.history.some(h=>h.actor&&h.at),'historial gestionado acredita actor y fecha');
 const reviewText=JSON.stringify(review);check(pilot.every(c=>!reviewText.includes(c.import_url)&&!reviewText.includes(c.export_token)),'RPC de conciliación no expone URLs ni tokens privados');
 const receptionData=await api(roles.recepcion,'/api/ical/calendars');check(receptionData.status===200&&receptionData.data.data.calendars.every(c=>!c.export_url&&!('import_url' in c)),'recepción recibe configuración enmascarada sin exportaciones privadas');
 for(const role of ['superadmin','recepcion']){
  const p=role==='superadmin'?page:await roles[role].newPage();await p.goto(base+'/panel/calendarios-externos');await p.getByRole('heading',{name:'Conciliación e incidencias'}).waitFor();
  check((await p.locator('body').innerText()).includes('INT64B-H01'),'interfaz real muestra piloto para '+role);
  const decisions=await p.getByRole('button',{name:'Confirmar independiente / rechazar coincidencias'}).count();
  check(role==='recepcion'?decisions===0:decisions>0,'controles de conciliación según perfil '+role);
  const visible=await p.locator('body').innerText();const inputs=await p.locator('input').evaluateAll(xs=>xs.map(x=>x.value));
  check(pilot.every(c=>!visible.includes(c.import_url)&&inputs.every(v=>!v.includes(c.import_url))),'URLs importadas no aparecen en interfaz real '+role);
 }
 check(jsErrors===0,'interfaz gestionada sin errores JavaScript');
 // Cierre de fixtures: conserva auditoría, sin ocupaciones ni ingresos ficticios vigentes.
 for(let i=0;i<3;i++)await apply(fb,[]);
 await apply(fa,[]);await patch('hostal_reservations',manual.id,{status:'cancelled'});await patch('hostal_rooms',fr.id,{is_archived:true});
 check((await take(db.from('hostal_reservations').select('status').eq('room_id',fr.id),'cierre ficticio')).every(r=>r.status==='cancelled'),'fixtures cerrados sin ocupaciones activas');
 const after=await take(db.from('hostal_reservations').select('*').in('id',priorIds).order('id'),'reservas anteriores al cierre');check(hash(after)===priorHash,'29 reservas anteriores conservadas íntegramente');
 check(hash(await take(db.from('hostal_guests').select('*').order('id'),'huéspedes al cierre'))===guestsBefore,'huéspedes conservados íntegramente');
 await writeFile('/tmp/int64d1-managed-result.json',JSON.stringify({checks,priorCount:prior.length,priorHash,fixtureRoom:fr.id,pilotEvents:4,pilotNights:13,success:true},null,2));
 console.log(`INT64D1 gestionado: ${checks} comprobaciones aprobadas.`);
}catch{console.error('FALLO SEGURO EN: '+stage);process.exitCode=1;}finally{
 for(const id of touched){const r=await db.from('hostal_ical_calendars').update({is_active:false}).eq('id',id);if(r.error){console.error('No se pudo cerrar un calendario de testing');process.exitCode=1;}}
 for(const client of authClients)await client.auth.signOut({scope:'local'}).catch(()=>{});
 for(const ctx of contexts)await ctx.close().catch(()=>{});if(browser)await browser.close();
}

// Solo testing autorizado; URLs y UID se mantienen en memoria, nunca en salidas.
import{createRequire}from'node:module';import{writeFile}from'node:fs/promises';
const require=createRequire(import.meta.url);const{loadEnvConfig}=require('@next/env');const{createClient}=require('@supabase/supabase-js');
const{syncCalendar,syncMany}=await import('../src/lib/ical/sync.ts');const{fetchIcs}=await import('../src/lib/ical/ssrf.ts');const{parseIcs}=await import('../src/lib/ical/parser.ts');
const ref='fswcpfscdanufxqlubut';if(process.env.INT64_MANAGED_TESTING!==ref)throw Error('Falta destino explícito');loadEnvConfig(process.cwd(),true,{info(){},error(){}});
if(process.env.NEXT_PUBLIC_SUPABASE_URL!==`https://${ref}.supabase.co`||process.env.CRON_SECRET||process.env.ICAL_CRON_TOKEN)throw Error('Entorno no aislado');
const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const check=(v,label)=>{if(!v)throw Error(label);console.log('ok - '+label);};const take=async p=>{const r=await p;if(r.error)throw Error('Consulta testing rechazada');return r.data;};
let targets=[];const result={project:ref,individual:[],joint:[],success:false};let stage='preestado';
try{
 const rooms=await take(db.from('hostal_rooms').select('id,code').in('code',['INT64B-H01','INT64D-H02','INT64D-H03','INT64D-H04','INT64D-H05','INT64D-H06']));check(rooms.length===6,'seis habitaciones ficticias independientes');
 const all=await take(db.from('hostal_ical_calendars').select('id,room_id,channel,is_active,import_url,export_token').in('room_id',rooms.map(r=>r.id)));
 check(all.every(c=>!c.is_active),'todos los calendarios del piloto permanecen inicialmente inactivos');targets=rooms.sort((a,b)=>a.code.localeCompare(b.code)).map(r=>({...all.find(c=>c.room_id===r.id&&c.channel==='booking'),room_code:r.code}));
 check(targets.every(c=>c.id&&c.import_url)&&new Set(targets.map(c=>c.import_url)).size===6,'seis URLs configuradas y distintas');
 for(const c of targets){
  stage='individual '+c.room_code;await take(db.from('hostal_ical_calendars').update({is_active:true}).eq('id',c.id));const start=performance.now();
  const outcome=await syncCalendar(db,c.id,{trigger:'manual',env:{LB_ICAL_SYNC:'1'}});const ms=Math.round(performance.now()-start);check(outcome.status==='ok','importación individual '+c.room_code);
  const raw=await fetchIcs(c.import_url,'booking');const parsed=parseIcs(raw,{channel:'booking'});
  const events=await take(db.from('hostal_ical_events').select('uid,start_date,end_date,state,reservation_id,resolution,issue').eq('calendar_id',c.id).eq('state','active'));
  check(events.length===parsed.events.length&&parsed.events.every(e=>events.some(x=>x.uid===e.uid&&x.start_date===e.start_date&&x.end_date===e.end_date)),'fechas y eventos acreditados por feed '+c.room_code);
  const reservations=events.length?await take(db.from('hostal_reservations').select('id,room_id,check_in,check_out,status,source,total_price,guest_id').in('id',events.map(e=>e.reservation_id))):[];
  check(events.every(e=>reservations.some(r=>r.id===e.reservation_id&&r.room_id===c.room_id&&r.check_in===e.start_date&&r.check_out===e.end_date&&r.status==='blocked'&&r.source==='ical:booking'&&r.total_price===0&&r.guest_id===null)),'cobertura interna exacta sin huésped ni ingreso '+c.room_code);
  const out=await take(db.rpc('hostal_ical_export_events',{p_token:c.export_token}));check(out.events.length===0,'no devuelve bloqueos Booking a su propio canal '+c.room_code);
  const summary={room:c.room_code,roomId:c.room_id,elapsedMs:ms,events:events.length,eventNights:events.reduce((n,e)=>n+(Date.parse(e.end_date)-Date.parse(e.start_date))/86400000,0),pending:events.filter(e=>e.resolution==='pending').length,initialCounts:outcome.counts,parserWarnings:parsed.warnings.length,sourceSelfExport:0};result.individual.push(summary);console.log(JSON.stringify(summary));
  await take(db.from('hostal_ical_calendars').update({is_active:false}).eq('id',c.id));
 }
 stage='corrida conjunta';await take(db.from('hostal_ical_calendars').update({is_active:true}).in('id',targets.map(c=>c.id)));
 const start=performance.now();const joint=await syncMany(db,targets.map(c=>c.id),{trigger:'manual',env:{LB_ICAL_SYNC:'1'},budgetMs:50000});result.jointElapsedMs=Math.round(performance.now()-start);result.budgetMs=50000;
 check(joint.length===6&&joint.every(o=>o.status==='ok'),'corrida conjunta completa dentro del presupuesto');
 for(const o of joint){const c=targets.find(c=>c.id===o.calendar_id),prev=result.individual.find(r=>r.room===c.room_code);check(o.counts.inserted===0&&o.counts.unchanged===prev.events,'reimportación conjunta idempotente '+c.room_code);result.joint.push({room:c.room_code,status:o.status,counts:o.counts});}
 const freshness=await take(db.from('hostal_ical_calendars').select('id,last_success_at,last_status,consecutive_failures').in('id',targets.map(c=>c.id)));
 check(freshness.every(c=>c.last_status==='ok'&&c.consecutive_failures===0&&Date.now()-Date.parse(c.last_success_at)<120000),'seis calendarios con última lectura exitosa reciente');
 result.freshnessMaxAgeSeconds=Math.ceil(Math.max(...freshness.map(c=>Date.now()-Date.parse(c.last_success_at)))/1000);result.success=true;
 console.log(JSON.stringify({jointElapsedMs:result.jointElapsedMs,budgetMs:result.budgetMs,freshnessMaxAgeSeconds:result.freshnessMaxAgeSeconds,success:true}));
}catch{console.error('FALLO SEGURO: '+stage);process.exitCode=1;}finally{
 for(const c of targets){if(!c.id)continue;const r=await db.from('hostal_ical_calendars').update({is_active:false}).eq('id',c.id);if(r.error){result.success=false;process.exitCode=1;}}
 await writeFile('/tmp/int64d1-six-result.json',JSON.stringify(result,null,2));
}

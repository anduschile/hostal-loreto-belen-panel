// INT-64D1: PostgreSQL 17 descartable LOCAL. No carga .env ni admite conexiones remotas.
// npm install --prefix /tmp/int64c-pg-runtime embedded-postgres@17.12.0-beta.19 pg
// INT64_PG_RUNTIME=/tmp/int64c-pg-runtime node --import tsx tests/db/run-int64d-review.mjs
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
const runtime=process.env.INT64_PG_RUNTIME;
if(!runtime){console.error('NO EJECUTADO: falta INT64_PG_RUNTIME (dependencias de PostgreSQL descartable).');process.exit(3);}
const dep=createRequire(join(resolve(runtime),'package.json'));
const {default:EmbeddedPostgres}=await import(dep.resolve('embedded-postgres'));
const root=resolve(new URL('../..',import.meta.url).pathname);
const migration='supabase/migrations/20261213194921_int64c_ical_reconciliation.sql';
const clusterDir=await mkdtemp(join(tmpdir(),'int64c-pg-'));
const pg=new EmbeddedPostgres({databaseDir:clusterDir,user:'postgres',password:'local-synthetic-only',port:54364,persistent:false,
 postgresFlags:['-c','listen_addresses=127.0.0.1'],onLog:()=>{},onError:()=>{}});
let db;let checks=0;
const check=(condition,label)=>{assert.ok(condition,label);checks++;console.log('ok - '+label);};
async function sqlFile(file){let sql=await readFile(join(root,file),'utf8');
 sql=sql.replace(/^\s*\\set.*$/gm,'');
 for(const line of [...sql.matchAll(/^\s*\\i\s+(.+)$/gm)]){const included=await readFile(join(root,line[1].trim()),'utf8');sql=sql.replace(line[0],()=>included);}
 return db.query(sql);
}
const q=async(sql,args=[])=> (await db.query(sql,args)).rows;
const one=async(sql,args=[])=> (await q(sql,args))[0];
const admin='00000000-0000-0000-0000-000000000001';
let roomSeq=0;
const room=async()=> (await one("insert into hostal_rooms(code,name,room_type,status,capacity_adults,capacity_children) values($1,'INT64 ficticia','doble','disponible',2,0) returning id",['INT64-'+(++roomSeq)])).id;
const calendar=async(r,channel)=>await one('insert into hostal_ical_calendars(room_id,channel,is_active,import_url) values($1,$2,true,$3) returning id,export_token',[r,channel,'https://'+(channel==='booking'?'ical.booking.com':'www.airbnb.com')+'/ficticio']);
const d=async n=>(await one("select (current_date+$1::int)::text d",[n])).d;
let date;
const event=(uid,start=10,end=14)=>({uid,start_date:date[start],end_date:date[end]});
const apply=async(c,events)=> (await one('select hostal_ical_apply_feed($1,$2::jsonb) result',[c.id,JSON.stringify(events)])).result;
const ledger=async(c,uid)=>(await one('select * from hostal_ical_events where calendar_id=$1 and uid=$2',[c.id,uid]));
const review=async(e,action,target=null,actor=admin,version=e.review_version)=>await one('select hostal_ical_review_event($1,$2,$3,$4,$5) result',[e.id,action,target,version,actor]);
const exported=async(c)=>(await one('select hostal_ical_export_events($1) result',[c.export_token])).result.events;
const block=async(e)=>await one('select * from hostal_reservations where id=$1',[e.reservation_id]);
const manual=async(r,start=10,end=14)=>await one("insert into hostal_reservations(code,status,source,room_id,check_in,check_out,nights,adults,children,guest_id,total_price,amount_paid,invoice_number,invoice_status,notes) values($1,'confirmed','booking',$2,$3,$4,$5,2,0,1,10000,5000,'INT64-INV','issued','Historial ficticio') returning *",['M-'+r,r,date[start],date[end],end-start]);
async function fails(work,code,label){try{await work();assert.fail('No falló: '+label);}catch(e){assert.equal(e.code,code,label+': '+e.message);checks++;console.log('ok - '+label);}}
try{
 await pg.initialise();await pg.start();await pg.createDatabase('int64c_disposable');db=pg.getPgClient('int64c_disposable','127.0.0.1');await db.connect();
 console.log('PostgreSQL local: '+(await one("select current_setting('server_version') v")).v);
 await sqlFile('tests/db/00_base.sql');await sqlFile('tests/db/01_privilegios_supabase.sql');
 for(const f of ['20261207120000_lb35_ical_sync.sql','20261208120000_lb36_move_reservation.sql','20261209120000_lb37a_manual_reservation_lock.sql','20261209130000_lb37b_integrity_residual.sql','20261210120000_panel55a_move_with_dates.sql','20261210130000_lb37c_hold_integrity.sql','20261210140000_panel55c_reservation_version.sql','20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web.sql'])await sqlFile('supabase/migrations/'+f);
 const publicRpcBefore=await one("select proacl::text acl,md5(pg_get_functiondef(oid)) def from pg_proc where proname='hostal_public_create_request'");
 await sqlFile(migration);
 check(true,'migración aplicada una vez en PostgreSQL descartable sobre dependencias existentes');
 assert.deepEqual(await one("select proacl::text acl,md5(pg_get_functiondef(oid)) def from pg_proc where proname='hostal_public_create_request'"),publicRpcBefore);check(true,'RPC pública: definición y permisos cerrados intactos');
 date={};for(let i=0;i<=60;i++)date[i]=await d(i);

 const findings=[];
 const report=(control,details)=>{findings.push({control,...details});console.log(JSON.stringify(findings.at(-1)));};
 // 1. Mismo calendario/UID confirmado conserva su propagación al cambiar fechas.
 const r1=await room(),b1=await calendar(r1,'booking'),a1=await calendar(r1,'airbnb');
 await apply(b1,[event('d-independent')]);let e1=await ledger(b1,'d-independent');
 await review(e1,'independent');const before1=(await exported(a1)).length;
 await apply(b1,[event('d-independent',20,24)]);e1=await ledger(b1,'d-independent');
 const after1=(await exported(a1)).length;
 check(before1===1&&after1===1&&e1.resolution==='independent'&&e1.issue==='event_changed'&&(await block(e1)).status==='blocked','C1: continuidad de exportación del UID confirmado con incidencia');
 report('C1',{before:before1,after:after1,resolution:e1.resolution,internal:(await block(e1)).status});
 // Ampliación, reducción y conflicto nuevo no convierten coincidencias en vínculos.
 for(const [start,end] of [[20,26],[21,23]]){
  await apply(b1,[event('d-independent',start,end)]);e1=await ledger(b1,'d-independent');
  const ex=await exported(a1);
  check(ex.length===1&&ex[0].check_in===date[start]&&ex[0].check_out===date[end],'C1: ampliación/reducción exporta únicamente fechas actuales');
 }
 const m1=await manual(r1,30,34);const m1hash=(await one('select md5(r::text) h from hostal_reservations r where id=$1',[m1.id])).h;
 await apply(b1,[event('d-independent',30,34)]);e1=await ledger(b1,'d-independent');
 check(e1.resolution==='independent'&&e1.linked_reservation_id===null&&(await exported(a1)).length===2,'C1: conflicto conserva cobertura sin autofusión administrativa');
 check((await one('select md5(r::text) h from hostal_reservations r where id=$1',[m1.id])).h===m1hash,'C1: conflicto conserva íntegra reserva administrativa');
 for(let i=0;i<3;i++)await apply(b1,[]);
 check((await block(e1)).status==='cancelled'&&(await exported(a1)).length===1,'C1: cancelación acreditada retira solo bloqueo externo, conserva reserva administrativa');
 // 2. La referencia histórica queda en auditoría, sin exclusión comercial operativa.
 const r2=await room(),b2=await calendar(r2,'booking'),a2=await calendar(r2,'airbnb'),m2=await manual(r2);
 await apply(b2,[event('d-linked')]);let e2=await ledger(b2,'d-linked');await review(e2,'link',m2.id);
 await q('update hostal_reservations set check_in=$1,check_out=$2,nights=4 where id=$3',[date[30],date[34],m2.id]);
 e2=await ledger(b2,'d-linked');const out2=await exported(b2);
 check(e2.resolution==='pending'&&e2.linked_reservation_id===null&&out2.some(x=>String(x.id)===String(m2.id)),'C2: vínculo invalidado deja de excluir reserva administrativa');
 check(e2.propagation_confirmed&&(await exported(a2)).length===2,'C2: identidad externa conocida conserva protección mientras se revisa el vínculo');
 check((await one("select count(*)::int n from hostal_ical_review_log where event_id=$1 and details->>'previous_reservation_id'=$2",[e2.id,String(m2.id)])).n>0,'C2: vínculo histórico preservado solo en auditoría');
 report('C2',{resolution:e2.resolution,historical_link_retained:false,admin_exported_to_origin:true,external_block:(await block(e2)).status,other_channel_exports:(await exported(a2)).length});
 // 3. Root with dependent -> copy of another independent root. Repeat with reversed row insertion order.
 for(const reverse of [false,true]){
  const r=await room(),b=await calendar(r,'booking'),a=await calendar(r,'airbnb');
  if(reverse)await apply(a,[event('dependent')]);
  await apply(b,[event('root'),event('target')]);
  let rootEvent=await ledger(b,'root'),target=await ledger(b,'target');
  await review(rootEvent,'independent');await review(target,'independent');
  if(!reverse)await apply(a,[event('dependent')]);
  let dependent=await ledger(a,'dependent');await review(dependent,'copy',rootEvent.id);
  rootEvent=await ledger(b,'root');dependent=await ledger(a,'dependent');
  const oldVersions=[rootEvent.review_version,dependent.review_version];
  const oldAudit=(await one('select count(*)::int n from hostal_ical_review_log')).n;
  await fails(()=>review(rootEvent,'copy',target.id),'P0001','C3: rechazo transaccional de raíz con copias ('+reverse+')');
  dependent=await ledger(a,'dependent');rootEvent=await ledger(b,'root');
  check(rootEvent.resolution==='independent'&&dependent.resolution==='copy'&&oldVersions[0]===rootEvent.review_version&&oldVersions[1]===dependent.review_version&&oldAudit===(await one('select count(*)::int n from hostal_ical_review_log')).n,'C3: rechazo preserva clasificaciones, versiones y auditoría');
  check((await block(dependent)).status==='cancelled'&&(await exported(b)).length===0&&(await exported(a)).length===2,'C3: preserva cobertura de las dos raíces, sin duplicado de copia');
  await fails(()=>review(rootEvent,'copy',dependent.id),'P0001','C3: intento de ciclo rechazado');
  await q('select hostal_ical_refresh_integrity($1)',[r]);
  report('C3',{reverse_order:reverse,root:rootEvent.resolution,dependent:dependent.resolution,indirect_chain:false,active_copy_cycle:false});
  if(reverse){
   // Resolver explícitamente la dependiente quita su arista; luego sí es válida la reclasificación.
   await review(dependent,'independent');rootEvent=await ledger(b,'root');
   await review(rootEvent,'copy',target.id);rootEvent=await ledger(b,'root');
   check(rootEvent.resolution==='copy'&&(await ledger(a,'dependent')).copy_of_event_id===null,'C3: reclasificación válida después de resolver dependencias explícitamente');
  }
 }
 // Carrera real entre crear dependencia y convertir su raíz en copia: solo una operación compatible.
 const raceRoom=await room(),raceB=await calendar(raceRoom,'booking'),raceA=await calendar(raceRoom,'airbnb');
 await apply(raceB,[event('race-root'),event('race-target')]);await apply(raceA,[event('race-child')]);
 let raceRoot=await ledger(raceB,'race-root'),raceTarget=await ledger(raceB,'race-target'),raceChild=await ledger(raceA,'race-child');
 await review(raceRoot,'independent');await review(raceTarget,'independent');raceRoot=await ledger(raceB,'race-root');
 const raceClients=[pg.getPgClient('int64c_disposable','127.0.0.1'),pg.getPgClient('int64c_disposable','127.0.0.1')];
 await Promise.all(raceClients.map(c=>c.connect()));
 try{
  const requests=[[raceRoot,raceTarget],[raceChild,raceRoot]];
  const results=await Promise.all(requests.map(async([e,t],i)=>{try{await raceClients[i].query("select hostal_ical_review_event($1,'copy',$2,$3,$4)",[e.id,t.id,e.review_version,admin]);return 'ok';}catch(err){return err.code;}}));
  check(results.filter(x=>x==='ok').length===1&&results.includes('P0001'),'C3: carrera raíz/dependencia admite solo una operación compatible');
  check((await one("select count(*)::int n from hostal_ical_events x join hostal_ical_events y on y.id=x.copy_of_event_id where x.resolution='copy' and y.copy_of_event_id is not null")).n===0,'C3: carrera no crea cadenas ni ciclos');
 }finally{await Promise.all(raceClients.map(c=>c.end()));}
 // 4. Cancelled technical copy keeps historical dates while ledger gets current dates.
 const r4=await room(),b4=await calendar(r4,'booking'),a4=await calendar(r4,'airbnb');
 await apply(b4,[event('rb-root')]);let root4=await ledger(b4,'rb-root');await review(root4,'independent');
 await apply(a4,[event('rb-copy')]);let copy4=await ledger(a4,'rb-copy');await review(copy4,'copy',root4.id);
 await apply(a4,[event('rb-copy',20,24)]);copy4=await ledger(a4,'rb-copy');
 const currentDates={start:copy4.start_date.toISOString().slice(0,10),end:copy4.end_date.toISOString().slice(0,10)};
 const before4=await block(copy4);
 const wrongRoom=await room();
 await q('update hostal_reservations set room_id=$1 where id=$2',[wrongRoom,copy4.reservation_id]);
 const rMissing=await room(),bMissing=await calendar(rMissing,'booking');
 await apply(bMissing,[event('rb-missing')]);let missing=await ledger(bMissing,'rb-missing');
 await q('delete from hostal_reservations where id=$1',[missing.reservation_id]);
 const rGone=await room(),bGone=await calendar(rGone,'booking');
 await apply(bGone,[event('rb-pending-gone')]);let gone=await ledger(bGone,'rb-pending-gone');
 for(let i=0;i<3;i++)await apply(bGone,[]);
 const administrativeBefore=(await one("select md5(string_agg(r::text,'|' order by id)) h from hostal_reservations r where source not like 'ical:%' or source is null")).h;
 await fails(()=>sqlFile('supabase/rollback/20261213194921_int64c_rollback.sql'),'P0001','C5: SQL rechaza rollback con calendarios activos');
 await q('rollback'); // failed explicit transaction must be closed before continuing
 await q('update hostal_ical_calendars set is_active=false');
 await sqlFile('supabase/rollback/20261213194921_int64c_rollback.sql');
 const after4=await block(copy4);const restoredDates={start:after4.check_in.toISOString().slice(0,10),end:after4.check_out.toISOString().slice(0,10)};
 check(after4.status==='blocked'&&JSON.stringify(currentDates)===JSON.stringify(restoredDates)&&after4.room_id===r4&&after4.nights===4,'C4: rollback usa habitación, fechas y noches vigentes del evento');
 check((await one("select md5(string_agg(r::text,'|' order by id)) h from hostal_reservations r where source not like 'ical:%' or source is null")).h===administrativeBefore,'C4: reservas administrativas intactas por huella');
 report('C4',{event_room:r4,restored_room:after4.room_id,event_dates:currentDates,technical_dates_before:{start:before4.check_in.toISOString().slice(0,10),end:before4.check_out.toISOString().slice(0,10)},restored_dates:restoredDates,restored_status:after4.status});
 missing=await ledger(bMissing,'rb-missing');gone=await ledger(bGone,'rb-pending-gone');
 check(missing.reservation_id!==null&&(await block(missing)).status==='blocked','C4: rollback recupera bloque técnico borrado');
 check(gone.state==='gone'&&(await block(gone)).status==='blocked','C4: rollback conserva retención del desaparecido pendiente');
 const schema=await one("select to_regclass('public.hostal_ical_review_log') is not null audit_retained,exists(select 1 from information_schema.columns where table_name='hostal_ical_events' and column_name='resolution') columns_retained,to_regprocedure('public.hostal_ical_review_ready()') is not null ready");
 check(schema.audit_retained&&schema.columns_retained&&!schema.ready,'C5: rollback funcional conserva columnas y auditoría; no restaura esquema completo');
 report('C5',{...schema,env_flag_verified_by_sql:false,inflight_quiescence_verified_by_sql:false});
 await sqlFile('supabase/rollback/20261213194921_int64c_rollback.sql');
 check(true,'C4: reversión repetible sin borrar auditoría');
 await sqlFile(migration);
 check((await one('select hostal_ical_review_ready() ready')).ready,'C4: reinstalación de migración corregida');
 console.log(`INT64D1 focal: ${checks} regresiones aprobadas, 0 fallidas. Ninguna conexión remota.`);
}catch(error){console.error(error);process.exitCode=1;}finally{if(db)await db.end();await pg.stop();}

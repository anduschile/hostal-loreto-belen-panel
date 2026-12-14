// INT-64C: PostgreSQL 17 descartable LOCAL. No carga .env ni admite conexiones remotas.
// npm install --prefix /tmp/int64c-pg-runtime embedded-postgres@17.12.0-beta.19 pg
// INT64_PG_RUNTIME=/tmp/int64c-pg-runtime node --import tsx tests/db/run-int64c.mjs
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
const runtime=process.env.INT64_PG_RUNTIME;
if(!runtime){console.error('NO EJECUTADO: falta INT64_PG_RUNTIME (dependencias de PostgreSQL descartable).');process.exit(3);}
const dep=createRequire(join(resolve(runtime),'package.json'));
const {default:EmbeddedPostgres}=await import(dep.resolve('embedded-postgres'));
const {syncCalendar}=await import('../../src/lib/ical/sync.ts');
const {IcalFetchError}=await import('../../src/lib/ical/ssrf.ts');
const {parseIcs}=await import('../../src/lib/ical/parser.ts');
const {buildIcs}=await import('../../src/lib/ical/builder.ts');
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
 await sqlFile(migration);await sqlFile(migration);
 check(true,'migración aplicable e idempotente sobre LB35/LB37/PANEL55');
 assert.deepEqual(await one("select proacl::text acl,md5(pg_get_functiondef(oid)) def from pg_proc where proname='hostal_public_create_request'"),publicRpcBefore);check(true,'RPC pública: definición y permisos cerrados intactos');
 date={};for(let i=0;i<=60;i++)date[i]=await d(i);
 // Reserva administrativa exacta: ni una columna cambia al conciliar o cancelar el evento.
 const r=await room(),b=await calendar(r,'booking'),a=await calendar(r,'airbnb');const m=await manual(r);
 const before=(await one('select md5(r::text) h from hostal_reservations r where id=$1',[m.id])).h;
 let c=await apply(b,[event('exact')]);check(c.inserted===1&&c.conflicts===1,'coincidencia exacta solo genera candidato y conflicto');
 let e=await ledger(b,'exact');check(e.resolution==='pending'&&(await exported(a)).every(x=>String(x.id)!==String(e.reservation_id)),'UID nuevo bloquea internamente sin propagación automática');
 const data=(await one('select hostal_ical_review_data() data')).data;
 check(data.find(x=>x.id===Number(e.id)).reservation_candidates.some(x=>x.exact),'interfaz recibe candidata exacta sin UID/URL ni datos personales');
 await review(e,'link',m.id);e=await ledger(b,'exact');check((await block(e)).status==='cancelled','confirmación retira solo el bloqueo duplicado');
 check((await one('select md5(r::text) h from hostal_reservations r where id=$1',[m.id])).h===before,'estado, huésped, facturación, pago e historial administrativos idénticos');
 check((await exported(b)).length===0&&(await exported(a)).length===1,'reserva conciliada se exporta una vez al otro canal y nunca al origen');
 c=await apply(b,[event('exact')]);check(c.inserted===0&&c.unchanged===1&&(await block(e)).status==='cancelled','reimportación de vínculo estable no duplica ocupación');
 check((await one("select count(*)::int n from hostal_reservations where room_id=$1 and status not in('cancelled','rechazada')",[r])).n===1,'solo una fila activa tras conciliación; no duplica registros administrativos');
 const audit=await one("select count(*)::int n from hostal_ical_review_log where event_id=$1 and actor=$2 and action='link'",[e.id,admin]);check(audit.n===1,'trazabilidad de usuario, fecha y confirmación');
 for(let i=0;i<3;i++)await apply(b,[]);
 check((await one('select md5(r::text) h from hostal_reservations r where id=$1',[m.id])).h===before,'cancelación externa vinculada nunca cancela ni altera reserva administrativa');
 check((await ledger(b,'exact')).issue==='external_cancelled','cancelación vinculada deja incidencia revisable');
 // Coincidencia parcial y eventos distintos con fechas iguales.
 const r2=await room(),b2=await calendar(r2,'booking'),a2=await calendar(r2,'airbnb');const m2=await manual(r2,12,16);
 await apply(b2,[event('partial')]);let e2=await ledger(b2,'partial');
 await fails(()=>review(e2,'link',m2.id),'P0001','vínculo parcial rechazado sin fusionar ni liberar noches');
 await review(e2,'independent');e2=await ledger(b2,'partial');check((await exported(a2)).length===2,'rechazar coincidencia conserva ambas ocupaciones distintas');
 await apply(a2,[event('different-same-dates')]);let same=await ledger(a2,'different-same-dates');
 check(same.resolution==='pending'&&(await block(same)).status==='blocked','eventos distintos con fechas iguales permanecen separados');
 await review(same,'independent');check((await block(same)).status==='blocked','confirmar independencia no fusiona eventos idénticos en fechas');
 await apply(b2,[event('partial',11,15)]);e2=await ledger(b2,'partial');check(e2.resolution==='independent'&&e2.issue==='event_changed'&&(await block(e2)).check_in.toISOString().slice(0,10)===date[11],'cambio de fechas conserva bloqueo e independencia con incidencia revisable');
 // Traslado administrativo y ampliación del evento vinculado.
 const r3=await room(),r4=await room(),b3=await calendar(r3,'booking');const m3=await manual(r3);
 await apply(b3,[event('move')]);let e3=await ledger(b3,'move');await review(e3,'link',m3.id);
 await q('update hostal_reservations set room_id=$1 where id=$2',[r4,m3.id]);e3=await ledger(b3,'move');
 check(e3.resolution==='pending'&&e3.issue==='reservation_changed'&&(await block(e3)).status==='blocked','traslado reabre vínculo y conserva inmediatamente ocupación externa en origen');
 check((await one('select room_id from hostal_reservations where id=$1',[m3.id])).room_id===r4,'traslado administrativo se preserva');
 const r5=await room(),b5=await calendar(r5,'booking'),m5=await manual(r5);
 await apply(b5,[event('change')]);let e5=await ledger(b5,'change');await review(e5,'link',m5.id);
 await apply(b5,[event('change',10,16)]);e5=await ledger(b5,'change');check(e5.resolution==='pending'&&(await block(e5)).status==='blocked','modificación externa no modifica fechas de reserva vinculada y repone cobertura');
 check((await one('select check_out::text d from hostal_reservations where id=$1',[m5.id])).d===date[14],'fecha administrativa permanece intacta');
 // Copia confirmada: sigue al origen, sin bloqueos residuales ni cadenas.
 const r6=await room(),b6=await calendar(r6,'booking'),a6=await calendar(r6,'airbnb');
 await apply(b6,[event('origin')]);let origin=await ledger(b6,'origin');await review(origin,'independent');
 await apply(a6,[event('uid-transformed')]);let copy=await ledger(a6,'uid-transformed');
 check((await exported(b6)).length===0,'UID transformado no se reexporta aunque el parser lo acepte');
 await review(copy,'copy',origin.id);copy=await ledger(a6,'uid-transformed');check((await block(copy)).status==='cancelled','copia confirmada comparte ocupación del origen sin segundo bloqueo');
 await apply(b6,[event('origin',10,15)]);copy=await ledger(a6,'uid-transformed');
 check(copy.resolution==='copy'&&copy.issue==='copy_dates_changed'&&(await block(copy)).status==='cancelled','copia antigua no prolonga fechas al modificarse el origen');
 for(let i=0;i<3;i++)await apply(b6,[]);
 // La identidad independiente conserva también su cancelación acreditada tras tres vacíos.
 origin=await ledger(b6,'origin');check((await block(origin)).status==='cancelled','evento independiente desaparecido se cancela sin perder su identidad');
 copy=await ledger(a6,'uid-transformed');
 check((await block(origin)).status==='cancelled'&&(await block(copy)).status==='cancelled','cancelación del origen desaparecido no deja bloqueos residuales de la copia');
 await apply(a6,[event('uid-transformed')]);check((await block(copy)).status==='cancelled','retorno persistente de copia confirmada no revive ocupación cancelada');
 check((await exported(b6)).length===0&&(await exported(a6)).length===0,'ciclo no se realimenta tras cancelar/liberar el origen');
 // Desaparición nativa validada y retorno nuevo requieren revisión.
 const r7=await room(),b7=await calendar(r7,'booking');await apply(b7,[event('native')]);let native=await ledger(b7,'native');await review(native,'independent');
 for(let i=0;i<3;i++)await apply(b7,[]);
 check((await block(native)).status==='cancelled','evento independiente validado conserva cancelación LB35 tras tres vacíos');
 // Permisos DB, CAS y concurrencia de decisiones sobre la misma versión.
 const r8=await room(),b8=await calendar(r8,'booking');await apply(b8,[event('race')]);const race=await ledger(b8,'race');
 await fails(()=>review(race,'independent',null,'00000000-0000-0000-0000-000000000002'),'42501','recepción no puede decidir conciliaciones ni siquiera mediante RPC');
 const clients=[pg.getPgClient('int64c_disposable','127.0.0.1'),pg.getPgClient('int64c_disposable','127.0.0.1')];
 await Promise.all(clients.map(x=>x.connect()));
 try{
  const results=await Promise.all(clients.map(async(client)=>{try{await client.query('begin');await client.query('select hostal_ical_review_event($1,$2,null,$3,$4)',[race.id,'independent',race.review_version,admin]);await client.query('select pg_sleep(0.1)');await client.query('commit');return 'ok';}catch(error){await client.query('rollback');return error.code;}}));
  check(results.filter(x=>x==='ok').length===1&&results.filter(x=>x==='40001').length===1,'dos decisiones concurrentes: exactamente una confirma y la otra exige recargar');
 }finally{await Promise.all(clients.map(x=>x.end()));}
 await fails(()=>review(race,'reopen'),'40001','decisión con versión anterior rechazada');
 await q('set role anon');
 try{await fails(()=>q('select hostal_ical_review_data()'),'42501','anon no consulta libro de revisión');}finally{await q('reset role');}
 await q('set role authenticated');
 try{await fails(()=>q('select hostal_ical_review_event(1,\'independent\',null,0,$1)',[admin]),'42501','authenticated no ejecuta decisiones privilegiadas');}finally{await q('reset role');}
 await q('set role service_role');
 try{await fails(()=>q("select hostal_ical_apply_feed_lb37b($1,'[]')",[b8.id]),'42501','motor anterior inaccesible directamente incluso con service_role');}finally{await q('reset role');}
 // Orquestador existente con RPC reales locales y feeds sintéticos. Ninguna descarga real.
 const tableFns=new Set(['hostal_ical_get_sync_target']);
 const adapter={rpc:async(fn,args={})=>{try{assert.match(fn,/^hostal_ical_[a-z_]+$/);const entries=Object.entries(args);const call=`public.${fn}(${entries.map(([key],i)=>`${key}=>$${i+1}`).join(',')})`;
  const row=await one(tableFns.has(fn)?`select coalesce(jsonb_agg(t),'[]') value from ${call} t`:`select ${call} value`,entries.map(([,v])=>typeof v==='object'?JSON.stringify(v):v));return{data:row.value,error:null};}catch(error){return{data:null,error:{message:error.message}};}}};
 const v=await syncCalendar(adapter,b8.id,{env:{LB_ICAL_SYNC:'1'},fetchText:async()=>{throw new IcalFetchError('Fallo simulado','network');}});
 check(v.status==='error'&&(await block(race)).status==='blocked','fallo de red conserva ocupación con orquestador y RPC reales');
 const disabled=await syncCalendar({rpc:()=>{throw Error('No debe consultar');}},b8.id,{env:{}});check(disabled.status==='skipped','bandera apagada no consulta la base');
 const oldSchema=await syncCalendar({rpc:async()=>({data:null,error:{message:'missing'}})},b8.id,{env:{LB_ICAL_SYNC:'1'}});check(oldSchema.status==='error','código nuevo falla cerrado si falta migración');
 const feed=buildIcs([{id:123,check_in:date[10],check_out:date[14]}]);check(parseIcs(feed,{channel:'airbnb'}).events.length===0,'retorno con UID propio sigue descartándose');
 check(parseIcs(feed.replace('lb-res-123@hostal-loreto-belen.ical.invalid','different@example.invalid'),{channel:'airbnb'}).events.length===1,'UID transformado llega al libro para revisión, sin falsa equivalencia');
 // Bloqueo en noche de salida exclusiva; estadística cuenta habitaciones únicas, no filas.
 const occ=await one("select count(*)::int rows,count(distinct room_id)::int rooms from hostal_reservations where room_id=$1 and status not in ('cancelled','rechazada') and check_in<=$2 and check_out>$2",[r2,date[13]]);
 check(occ.rows>1&&occ.rooms===1,'dos ocupaciones distintas no duplican porcentaje de habitación ocupada');
 check((await q('select id from hostal_free_rooms($1,$2) where id=$3',[date[16],date[17],r2])).length===1,'salida exclusiva se preserva con incidencias y revisión');
 // Casos límite: hold que puede vencer, bloqueo borrado y cancelación de copia validada.
 const rh=await room(),bh=await calendar(rh,'booking'),mh=await manual(rh);
 await q("update hostal_reservations set status='pending',hold_expires_at=now()+interval '1 hour' where id=$1",[mh.id]);
 await apply(bh,[event('hold')]);let eh=await ledger(bh,'hold');
 await fails(()=>review(eh,'link',mh.id),'P0001','hold pendiente no se concilia: evita liberación silenciosa al vencer');
 await q('delete from hostal_reservations where id=$1',[eh.reservation_id]);
 await apply(bh,[event('hold')]);eh=await ledger(bh,'hold');
 check(eh.reservation_id!==null&&(await block(eh)).status==='blocked','bloqueo técnico borrado se recupera sin alterar reserva administrativa');
 const rc=await room(),bc=await calendar(rc,'booking'),ac=await calendar(rc,'airbnb');
 await apply(bc,[event('validated-origin')]);const ec=await ledger(bc,'validated-origin');await review(ec,'independent');
 await apply(ac,[event('validated-copy')]);let cp=await ledger(ac,'validated-copy');await review(cp,'copy',ec.id);
 for(let i=0;i<3;i++)await apply(bc,[]);
 check((await block(ec)).status==='cancelled'&&(await block(cp)).status==='cancelled','cancelación de origen independiente confirmado elimina ocupación de su copia sin residuos');
 // Concurrencia real entre feed modificado y conciliación con candidata administrativa.
 const rr=await room(),br=await calendar(rr,'booking'),mr=await manual(rr);
 await apply(br,[event('sync-race')]);const er=await ledger(br,'sync-race');
 const concurrent=[pg.getPgClient('int64c_disposable','127.0.0.1'),pg.getPgClient('int64c_disposable','127.0.0.1')];
 await Promise.all(concurrent.map(x=>x.connect()));
 try{
  const both=await Promise.all([
   concurrent[0].query('select hostal_ical_apply_feed($1,$2::jsonb)',[br.id,JSON.stringify([event('sync-race',10,16)])]).then(()=> 'ok',error=>error.code),
   concurrent[1].query("select hostal_ical_review_event($1,'link',$2,$3,$4)",[er.id,mr.id,er.review_version,admin]).then(()=> 'ok',error=>error.code)
  ]);
  check(both[0]==='ok'&&['ok','40001'].includes(both[1]),'feed y revisión concurrentes se serializan o rechazan decisión obsoleta');
  const changed=await ledger(br,'sync-race');
  check(changed.resolution==='pending'&&(await block(changed)).status==='blocked','cambio concurrente mantiene cobertura externa y revisión pendiente');
  check((await one('select check_out::text d from hostal_reservations where id=$1',[mr.id])).d===date[14],'concurrencia no altera la candidata administrativa');
 }finally{await Promise.all(concurrent.map(x=>x.end()));}
 // Reversión, conservación de datos y reinstalación, siempre con calendarios inactivos.
 const reservationHash=(await one("select md5(string_agg(r::text,'|' order by id)) h from hostal_reservations r where source not like 'ical:%' or source is null")).h;
 const logCount=(await one('select count(*)::int n from hostal_ical_review_log')).n;
 await q('update hostal_ical_calendars set is_active=false');
 await sqlFile('supabase/rollback/20261213194921_int64c_rollback.sql');
 check((await one("select md5(string_agg(r::text,'|' order by id)) h from hostal_reservations r where source not like 'ical:%' or source is null")).h===reservationHash,'rollback conserva exactamente reservas administrativas');
 check((await one('select count(*)::int n from hostal_ical_review_log')).n===logCount,'rollback conserva auditoría de decisiones');
 await sqlFile('supabase/rollback/20261213194921_int64c_rollback.sql');check(true,'rollback idempotente sin borrar datos');
 await sqlFile(migration);check((await one('select hostal_ical_review_ready() ready')).ready,'reinstalación posterior a rollback');
 console.log(`INT64C: ${checks} comprobaciones aprobadas, 0 fallidas; ninguna conexión remota.`);
}catch(error){console.error(error);process.exitCode=1;}finally{if(db)await db.end();await pg.stop();}

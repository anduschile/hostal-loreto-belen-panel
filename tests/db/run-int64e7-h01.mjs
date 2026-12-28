// INT-64E7: ensayo exclusivamente LOCAL del estado real de H01 (28-12-2026) con datos ficticios. Clúster nuevo por ejecución, socket
// privado, sin TCP, sin .env. LB_PG_BIN=/ruta/postgresql/bin node --import tsx tests/db/run-int64e7-h01.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { authorizedScope, POLICY, validateSyncResponse } from '../../scripts/ical-automation.mjs';
import { buildIcs } from '../../src/lib/ical/builder.ts';
import { parseIcs } from '../../src/lib/ical/parser.ts';

const root = resolve(new URL('../..', import.meta.url).pathname);
const bin = process.env.LB_PG_BIN || '/usr/lib/postgresql/16/bin';
const temp = mkdtempSync(join(tmpdir(), 'int64e7-')), data = join(temp, 'data');
const env = { PATH: process.env.PATH, HOME: temp, LANG: 'C.UTF-8', PGCONNECT_TIMEOUT: '3' };
const run = (exe, args, input) => {
  const r = spawnSync(exe, args, { cwd: root, env, input, encoding: 'utf8' });
  assert.equal(r.status, 0, `${exe}: ${r.stderr || r.error}`);
  return r.stdout.trim();
};
const q = sql => run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', temp, '-p', '54376', '-U', 'postgres', '-d', 'postgres'], sql);
const json = sql => JSON.parse(q(sql) || 'null');
const file = path => q(readFileSync(join(root, path), 'utf8'));
let checks = 0;
const check = (value, label) => { assert.ok(value, label); console.log('ok - ' + label); checks++; };
const same = (a, b, label) => { assert.deepEqual(a, b, label); console.log('ok - ' + label); checks++; };

// Inventario protegido: [id, entrada, salida, estado]; días contados desde el 28-12-2026 (= hoy en el ensayo).
const INV = [[3244, 0, 4, 'confirmed'], [3237, 6, 10, 'confirmed'], [3411, 10, 21, 'pending'], [3455, 21, 22, 'pending'], [3370, 22, 25, 'confirmed'],
  [3412, 25, 34, 'pending'], [3490, 35, 36, 'pending'], [2347, 42, 44, 'confirmed'], [3505, 48, 49, 'pending'], [3417, 80, 84, 'confirmed']];
const ALL = INV.map(r => r[0]);
const EMPRESA = [3244, 3237, 3455, 3490, 2347, 3505]; // con company_id en producción
const LINKS = [[1, 3244], [2, 3237], [3, 3370], [4, 2347]];
const admin = '00000000-0000-0000-0000-000000000001';
const AIRBNB = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const T = "(now() at time zone 'America/Punta_Arenas')::date";
const ev = (uid, a, b) => `jsonb_build_object('uid','${uid}','start_date',${T}+${a},'end_date',${T}+${b})`;
const apply = (cal, events) => `select hostal_ical_apply_feed('${cal}',jsonb_build_array(${events.join(',')}))`;
const span = id => INV.find(r => r[0] === id).slice(1, 3);
const booking = (...extra) => [...LINKS.map(([n, id]) => ev('bk-' + n, ...span(id))), ...extra];
const exported = channel => `(select coalesce(jsonb_agg((x->>'id')::int order by (x->>'id')::int),'[]') from jsonb_array_elements(hostal_ical_export_events((select export_token from hostal_ical_calendars where channel='${channel}' and room_id=31))->'events') x)`;
const review = (uid, action, target = 'null') => `select hostal_ical_review_event(e.id,'${action}',${target},e.review_version,'${admin}') from hostal_ical_events e where uid='${uid}'`;
const event = uid => `(select to_jsonb(e) from hostal_ical_events e where uid='${uid}')`;
const conflicts = '(select count(*)::int from hostal_ical_conflicts() where room_id=31)';
const adminHash = "(select md5(string_agg(r::text,'|' order by id)) from hostal_reservations r where source not like 'ical:%' and room_id=31)";
// Escenario que se deshace siempre: devuelve la última fila JSON.
const trial = (steps, select) => { const lines = q(`begin; ${steps.map(s => s + ';').join('\n')} select 'R'||(${select})::text; rollback;`).split('\n'); return JSON.parse(lines.findLast(l => l.startsWith('R')).slice(1)); };
const sorted = a => [...a].sort((x, y) => x - y);
const verdict = (counts, channels = 'booking') => {
  const scope = authorizedScope(channels === 'booking' ? {} : { ICAL_AUTOMATION_CHANNELS: channels, ICAL_AUTOMATION_AIRBNB_CALENDAR_ID: AIRBNB });
  const list = [].concat(counts);
  try { validateSyncResponse(200, { ok: true, synced: list.length, scope: { room_id: 31, channels }, results: scope.calendars.map((c, i) => ({ calendar_id: c.id, status: 'ok', counts: list[i], warnings: [] })) }, scope); return 'aceptado'; }
  catch (e) { return e.code; }
};

let started = false;
try {
  run(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
  run(join(bin, 'pg_ctl'), ['-D', data, '-l', join(temp, 'server.log'), '-o', `-k ${temp} -p 54376 -c listen_addresses=''`, '-w', 'start']);
  started = true;
  console.log('PostgreSQL local ' + q('show server_version'));
  file('tests/db/00_base.sql'); file('tests/db/01_privilegios_supabase.sql');
  for (const f of ['20261207120000_lb35_ical_sync', '20261208120000_lb36_move_reservation', '20261209120000_lb37a_manual_reservation_lock', '20261209130000_lb37b_integrity_residual',
    '20261210120000_panel55a_move_with_dates', '20261210130000_lb37c_hold_integrity', '20261210140000_panel55c_reservation_version', '20261213194921_int64c_ical_reconciliation']) file(`supabase/migrations/${f}.sql`);

  // Las funciones ensayadas son las que sirven producción (md5 de prosrc leído el 28-12-2026 con el conector de solo lectura).
  const PROD = { hostal_guard_reservation_overlap: '692f22d5d840395aee7792cab0084941', hostal_ical_apply_feed: '8e6906e84baea0cf9792ff31b341c335', hostal_ical_apply_feed_lb37b: 'd8c92a0b757904365a77a25cde5b5094',
    hostal_ical_conflicts: 'bd93408065ead73b5c3bae1a5e2daaed', hostal_ical_export_events: '9b81341976ab95672630f9ce65ec7c0c', hostal_ical_link_changed: '899e42b0b02e9bda86ce314b2c25c921',
    hostal_ical_record_failure: '554a62a8ff41140d27c4862676f51871', hostal_ical_refresh_integrity: 'ae95ad7daf8185f0e50907aa9a8662d9', hostal_ical_review_event: '66783c506f37c02402a963b0d3bcb0e0' };
  // Cuatro se instalaron desde Windows (CRLF): se comparan con ese fin de línea; cualquier otra diferencia hace fallar el ensayo.
  const CRLF = "'hostal_guard_reservation_overlap','hostal_ical_apply_feed_lb37b','hostal_ical_conflicts','hostal_ical_record_failure'";
  same(json(`select json_object_agg(proname,md5(case when proname in (${CRLF}) then replace(prosrc,chr(10),chr(13)||chr(10)) else prosrc end) order by proname) from pg_proc where proname in (${Object.keys(PROD).map(n => `'${n}'`).join(',')})`), PROD, 'funciones locales idénticas a las productivas (9 hashes)');

  q(`insert into hostal_companies(name) values('Empresa ficticia E7');
    insert into hostal_rooms(id,code,name,room_type,status,capacity_adults,capacity_children) overriding system value values(31,'E7-1','H01 ficticia','matrimonial','disponible',2,0);
    insert into hostal_ical_calendars(id,room_id,channel,is_active,import_url) values('${POLICY.calendarId}',31,'booking',true,'https://ical.booking.com/ficticio');
    ${INV.map(([id, a, b, s]) => `insert into hostal_reservations(id,code,status,source,room_id,check_in,check_out,adults,children,guest_id,total_price,fulfillment_type,company_id) overriding system value values(${id},'E7-${id}','${s}','manual',31,${T}+${a},${T}+${b},2,0,1,1000,'INTERNAL',${EMPRESA.includes(id) ? '(select min(id) from hostal_companies)' : 'null'});`).join('\n')}
    select setval(pg_get_serial_sequence('hostal_reservations','id'),4000);`);
  // Secuencia histórica: importación, cuatro vínculos, cambio transitorio de 3370 (19-12) y borrado de su bloqueo técnico.
  q(`${apply(POLICY.calendarId, booking())}; ${LINKS.map(([n, id]) => review('bk-' + n, 'link', id)).join(';')};
    update hostal_reservations set status='pending' where id=3370; update hostal_reservations set status='confirmed' where id=3370;
    delete from hostal_reservations where id=(select reservation_id from hostal_ical_events where uid='bk-3');`);
  const e3 = json(`select ${event('bk-3')}`);
  same([e3.resolution, e3.issue, e3.review_version, e3.reservation_id, e3.propagation_confirmed], ['pending', 'reservation_changed', 3, null, true], 'preestado del evento 3 reproducido igual que en producción');

  check(json('select count(*)::int from hostal_reservations where room_id=31 and company_id is not null') === EMPRESA.length, 'seis reservas empresariales en el ensayo');
  const nights = json(`select count(distinct d)::int from hostal_reservations r, generate_series(r.check_in,r.check_out-1,'1 day') d where room_id=31 and status in ('confirmed','pending')`);
  check(nights === 40, 'diez períodos: 40 noches sin superposición');

  // ── Riesgo mientras el evento 3 siga pendiente ──
  const checkin = trial(["update hostal_reservations set status='checked_in' where id=3244"], `select jsonb_build_object('conflicts',${conflicts},'block',(select status from hostal_reservations where id=(${event('bk-3')}->>'reservation_id')::bigint))`);
  same(checkin, { conflicts: 1, block: 'blocked' }, 'HALLAZGO: el check-in de 3244 recrea el bloqueo duplicado sobre 3370');
  const early = trial([], `${apply(POLICY.calendarId, booking())}`);
  check(early.conflicts === 1 && early.pending_review === 1 && verdict(early) === 'conflicts-present', 'sincronizar antes de conciliar: conflicto, revisión pendiente y rechazo del ejecutor');

  // Causa exacta del duplicado de 3370: hacen falta las TRES condiciones (vínculo roto + bloqueo borrado + cualquier cambio en otra reserva vinculada de H01).
  same(trial(["update hostal_reservations set notes='sin efecto' where id=3244"], `select ${conflicts}`), 0, 'causa 3370: editar 3244 sin cambiar estado, fechas ni habitación no recrea nada');
  same(trial(["update hostal_reservations set status='confirmed' where id=3417", "update hostal_reservations set status='checked_in' where id=3417"], `select ${conflicts}`), 0, 'causa 3370: cambiar una reserva NO vinculada no recrea nada');
  same(trial(["update hostal_reservations set status='checked_in' where id=3237"], `select ${conflicts}`), 1, 'causa 3370: cambiar cualquier OTRA vinculada (3237) también lo recrea; no es propio de 3244');
  same(trial([review('bk-3', 'link', 3370), "update hostal_reservations set status='checked_in' where id=3244"], `select ${conflicts}`), 0, 'causa 3370: con el vínculo restituido, el check-in de 3244 no recrea nada');

  // ── Conciliación propuesta (vincular evento 3 con 3370), con calendario INACTIVO ──
  q(`update hostal_ical_calendars set is_active=false`);
  const before = json(`select to_jsonb(${adminHash})`);
  q(review('bk-3', 'link', 3370));
  const fixed = json(`select ${event('bk-3')}`);
  check(fixed.resolution === 'linked' && fixed.linked_reservation_id === 3370 && fixed.issue === null && fixed.review_version >= 4, 'vínculo 3→3370 aceptado con el calendario inactivo');
  same([json(`select ${conflicts}`), json(`select to_jsonb(${adminHash})`)], [0, before], 'sin conflictos y reservas administrativas idénticas byte a byte');
  q(`update hostal_ical_calendars set is_active=true`);
  const clean = json(apply(POLICY.calendarId, booking()));
  check(verdict(clean) === 'aceptado' && clean.unchanged === 4 && clean.inserted + clean.updated + clean.cancelled === 0, 'sincronización posterior limpia: aceptada con un calendario');

  // ── Exportación por canal ──
  q(`insert into hostal_ical_calendars(id,room_id,channel,is_active,import_url) values('${AIRBNB}',31,'airbnb',true,'https://www.airbnb.com/ficticio')`);
  same(json(`select ${exported('airbnb')}`), sorted(ALL), 'Airbnb recibe los diez períodos (Booking, pendientes y empresas)');
  same(json(`select ${exported('booking')}`), sorted([3411, 3455, 3412, 3490, 3505, 3417]), 'Booking recibe los seis propios del PANEL y no sus cuatro de origen');
  const airEmpty = json(`select hostal_ical_apply_feed('${AIRBNB}','[]')`);
  check(verdict([clean, airEmpty], 'booking,airbnb') === 'aceptado', 'dos calendarios limpios: conjunto aceptado');
  same(trial(["insert into hostal_reservations(id,code,status,source,room_id,check_in,check_out,adults,children,guest_id,total_price,fulfillment_type) overriding system value values(3999,'E7-NUEVA','pending','manual',31," + T + "+60," + T + "+62,1,0,1,0,'INTERNAL')"],
    `select jsonb_build_array(${exported('booking')} @> '3999',${exported('airbnb')} @> '3999')`), [true, true], 'nueva reserva pendiente sin vencimiento se propaga a ambos canales');
  same(trial(["update hostal_reservations set hold_expires_at=now()-interval '1 minute' where id=3490"], `select ${exported('booking')} @> '3490'`), false, 'una pendiente con vencimiento cumplido deja de protegerse (por eso importa hold nulo)');

  // ── Ciclos ──
  const events = json(`select hostal_ical_export_events((select export_token from hostal_ical_calendars where channel='airbnb'))->'events'`);
  const ics = buildIcs(events);
  same(['booking', 'airbnb'].map(channel => parseIcs(ics, { channel }).events.length), [0, 0], 'retorno con UID del PANEL: descartado en ambos canales');
  same(parseIcs(ics.replaceAll('hostal-loreto-belen.ical.invalid', 'airbnb.com').replaceAll('SUMMARY:No disponible', 'SUMMARY:Airbnb (Not available)'), { channel: 'airbnb' }).events.length, 0, 'eco de Airbnb como «Not available»: descartado (tampoco se importan sus bloqueos manuales)');
  const S = span(3417);
  const echo = trial([], apply(POLICY.calendarId, booking(ev('eco-3417', ...S))));
  check(verdict(echo) === 'conflicts-present', 'eco de Booking con UID propio: conflicto y rechazo, nunca aceptación silenciosa');
  same(trial([apply(POLICY.calendarId, booking(ev('eco-3417', ...S))), review('eco-3417', 'link', 3417)], `select ${exported('booking')} @> '3417'`), false, 'HALLAZGO: vincular un eco a 3417 deja de enviarla a Booking (podría reabrir sus fechas)');
  const both = trial([apply(POLICY.calendarId, booking(ev('bk-new', 60, 62))), apply(AIRBNB, [ev('ab-copy', 60, 62)])], `select (select last_counts from hostal_ical_calendars where channel='airbnb')`);
  check(both.conflicts >= 1 && verdict([clean, both], 'booking,airbnb') === 'conflicts-present', 'conexión directa Booking–Airbnb: la misma reserva vuelve por ambos canales y detiene el circuito');

  // ── Reserva OTA nueva ──
  const NEW = [apply(AIRBNB, [ev('ab-1', 60, 62)])];
  const block = uid => `to_jsonb((${event(uid)}->>'reservation_id')::int)`;
  same(trial(NEW, `select jsonb_build_object('interno',(select status from hostal_reservations where id=(${event('ab-1')}->>'reservation_id')::bigint),'aBooking',${exported('booking')} @> ${block('ab-1')},'pend',(select last_counts->'pending_review' from hostal_ical_calendars where channel='airbnb'))`),
    { interno: 'blocked', aBooking: false, pend: 1 }, 'HALLAZGO: reserva Airbnb nueva bloquea el PANEL pero NO llega a Booking hasta clasificarla, y detiene el circuito');
  same(trial([...NEW, review('ab-1', 'independent')], `select jsonb_build_array(${exported('booking')} @> ${block('ab-1')},${exported('airbnb')} @> ${block('ab-1')},${conflicts})`), [true, false, 0], 'clasificada «independiente»: llega a Booking, no vuelve a Airbnb, sin conflictos');

  // ── Operación normal de recepción ──
  const checkout = trial(["update hostal_reservations set status='checked_in' where id=3244", "update hostal_reservations set status='checked_out' where id=3244"], apply(POLICY.calendarId, booking()));
  check(checkout.pending_review === 1 && verdict(checkout) !== 'aceptado', `HALLAZGO: el check-out de una reserva vinculada reabre revisión y detiene el circuito (${verdict(checkout)})`);
  const old = trial(["update hostal_reservations set status='checked_in' where id=3244", "update hostal_reservations set status='checked_out' where id=3244",
    `update hostal_ical_events set start_date=${T}-5,end_date=${T}-1 where uid='bk-1'`], apply(POLICY.calendarId, booking().slice(1)));
  check(old.pending_review === 1, 'HALLAZGO: esa revisión no caduca sola aunque la estadía ya haya terminado');
  same(trial(["update hostal_reservations set status='checked_in' where id=3244", "update hostal_reservations set status='checked_out' where id=3244", review('bk-1', 'independent')], apply(POLICY.calendarId, booking())).pending_review, 0, 'salida operativa disponible: marcar «independiente» tras el check-out cierra la revisión');

  // ── Fallos ──
  const occupancy = `(select jsonb_build_array(${adminHash},${exported('booking')},${exported('airbnb')}))`;
  const ref = json(`select ${occupancy}`);
  same(trial([`select hostal_ical_record_failure('${AIRBNB}','fallo ficticio','cron')`], occupancy), ref, 'fallo de descarga: ocupación y exportaciones intactas');
  const held = trial([], `select hostal_ical_apply_feed('${POLICY.calendarId}','[]')`);
  check(held.held_empty_feed === true, 'feed vacío inesperado: retenido, sin cancelaciones');
  same(json(`select ${occupancy}`), ref, 'estado final: los diez períodos intactos tras todos los ensayos');

  // ════════ LB-COORD-28: misma base, con la migración de protección inmediata ════════
  const MIG = 'supabase/migrations/20261228140000_int64e7_proteccion_inmediata.sql', RB = 'supabase/rollback/20261228140000_int64e7_rollback.sql';
  const whole = "(select jsonb_build_array((select md5(string_agg(r::text,'|' order by id)) from hostal_reservations r),(select md5(string_agg(e::text,'|' order by id)) from hostal_ical_events e),(select md5(string_agg(c::text,'|' order by id)) from hostal_ical_calendars c)))";
  // 3244 llevada a su día de salida (hoy), sin disparadores: equivale al 01-01-2027.
  const departure = ["set session_replication_role=replica", `update hostal_reservations set check_in=${T}-4,check_out=${T} where id=3244 or id=(${event('bk-1')}->>'reservation_id')::bigint`,
    `update hostal_ical_events set start_date=${T}-4,end_date=${T} where uid='bk-1'`, "set session_replication_role=origin"];
  const stay = [...departure, "update hostal_reservations set status='checked_in' where id=3244", "update hostal_reservations set status='checked_out' where id=3244"];
  const rest = booking().slice(1), leaving = [ev('bk-1', -4, 0), ...rest];
  const oldOut = trial(stay, apply(POLICY.calendarId, leaving));
  check(oldOut.pending_review === 1 && verdict(oldOut) === 'review-pending', 'ANTES: el check-out normal de 3244 en su día de salida detiene la automatización');
  const pre = json(`select ${whole}`);
  file(MIG); file(MIG);
  same(json(`select ${whole}`), pre, 'migración idempotente y sin modificar ninguna reserva, evento ni calendario');

  // ── A. Reserva nueva de un canal ──
  const ids = "(select coalesce(jsonb_agg(id),'[]') from hostal_reservations where source not like 'ical:%' and room_id=31)";
  for (const [cal, uid, from, to] of [[POLICY.calendarId, 'bk-new', 'booking', 'airbnb'], [AIRBNB, 'ab-new', 'airbnb', 'booking']]) {
    const feed = from === 'booking' ? booking(ev(uid, 60, 62)) : [ev(uid, 60, 62)];
    const counts = trial([], apply(cal, feed));
    check(verdict(counts) === 'aceptado' && counts.inserted === 1 && counts.pending_review === 1 && counts.uncovered_nights === 0, `reserva ${from} nueva: aceptada con aviso, sin detener la automatización`);
    same(trial([apply(cal, feed)], `select jsonb_build_array(${exported(to)} @> ${block(uid)},${exported(from)} @> ${block(uid)},${conflicts})`), [true, false, 0], `reserva ${from} nueva: bloquea ${to} de inmediato y no vuelve a ${from}`);
    same(trial([apply(cal, feed)], `select jsonb_build_object('r',(select resolution from hostal_ical_events where uid='${uid}'),'g',guest_id,'p',total_price,'s',status,'admin',${adminHash}) from hostal_reservations where id=(${event(uid)}->>'reservation_id')::bigint`),
      { r: 'pending', g: null, p: 0, s: 'blocked', admin: json(`select to_jsonb(${adminHash})`) }, `reserva ${from} nueva: sin confirmar, sin huésped, sin cobro y sin tocar reservas administrativas`);
  }
  // Conciliación posterior: recepción registra la reserva (cruce autorizado) y se vincula.
  const enter = `set local hostal.allow_overlap='on'; insert into hostal_reservations(id,code,status,source,room_id,check_in,check_out,adults,children,guest_id,total_price,fulfillment_type) overriding system value values(3998,'E7-OTA','confirmed','manual',31,${T}+60,${T}+62,2,0,1,1000,'INTERNAL'); set local hostal.allow_overlap='off'`;
  same(trial([apply(POLICY.calendarId, booking(ev('bk-new', 60, 62))), enter, review('bk-new', 'link', 3998), apply(POLICY.calendarId, booking(ev('bk-new', 60, 62)))],
    `select jsonb_build_object('ocupaciones',(select count(*) from hostal_reservations where room_id=31 and check_in=${T}+60 and status in ('confirmed','blocked')),'aAirbnb',(select count(*) from jsonb_array_elements(hostal_ical_export_events((select export_token from hostal_ical_calendars where channel='airbnb'))->'events') x where x->>'check_in'=(${T}+60)::text),'aBooking',${exported('booking')} @> '3998','conflictos',${conflicts},'pend',(select last_counts->'pending_review' from hostal_ical_calendars where channel='booking'))`),
    { ocupaciones: 1, aAirbnb: 1, aBooking: false, conflictos: 0, pend: 0 }, 'conciliación posterior: una sola ocupación, exportada una vez, sin duplicados');
  const clash = trial([], apply(AIRBNB, [ev('ab-clash', 23, 26)]));
  check(verdict(clash) === 'conflicts-present', 'reserva Airbnb sobre 3370/3412: conflicto real, la automatización se detiene');

  // ── B. Check-out ──
  for (const [feed, label] of [[leaving, 'Booking todavía la publica'], [rest, 'Booking ya la retiró']]) {
    const counts = trial(stay, apply(POLICY.calendarId, feed));
    check(verdict(counts) === 'aceptado' && counts.pending_review === 0, `check-out normal de 3244 (01-01): aceptado, sin revisión (${label})`);
  }
  same(trial(stay, `select jsonb_build_object('res',e.resolution,'link',e.linked_reservation_id,'bloque',r.status,'conf',${conflicts}) from hostal_ical_events e join hostal_reservations r on r.id=e.reservation_id where uid='bk-1'`),
    { res: 'linked', link: 3244, bloque: 'cancelled', conf: 0 }, 'check-out normal: conserva el vínculo como historial y no aparece bloqueo rojo');
  const leave = ["update hostal_reservations set status='checked_in' where id=3244", "update hostal_reservations set status='checked_out' where id=3244"];
  const earlyCounts = trial(leave, apply(POLICY.calendarId, booking()));
  check(verdict(earlyCounts) === 'aceptado' && earlyCounts.pending_review === 1 && earlyCounts.uncovered_nights === 0, 'salida anticipada: noches restantes protegidas, con aviso y sin detener');
  same(trial([...leave, "set session_replication_role=replica", `update hostal_ical_events set start_date=${T}-5,end_date=${T}-1 where uid='bk-1'`, "set session_replication_role=origin"], apply(POLICY.calendarId, rest)).pending_review, 0, 'salida anticipada: el aviso caduca solo al terminar la estadía');
  const extended = trial(stay, apply(POLICY.calendarId, [ev('bk-1', -4, 2), ...rest]));
  check(extended.uncovered_nights === 0 && extended.pending_review === 1, 'si Booking prolonga una estadía ya cerrada, las noches nuevas vuelven a protegerse');

  // ── Cancelaciones y modificaciones ──
  const gone = [apply(POLICY.calendarId, booking(ev('bk-new', 60, 62))), apply(POLICY.calendarId, booking())];
  same(trial(gone, `select jsonb_build_array((select status from hostal_reservations where id=(${event('bk-new')}->>'reservation_id')::bigint),${exported('airbnb')} @> ${block('bk-new')},${conflicts},(select last_counts->'pending_review' from hostal_ical_calendars where channel='booking'))`), ['blocked', true, 0, 1], 'cancelada antes de clasificarse: fechas retenidas en ambos lados hasta que alguien las libere');
  same(trial([...gone, review('bk-new', 'release')], `select jsonb_build_array((select status from hostal_reservations where id=(${event('bk-new')}->>'reservation_id')::bigint),${exported('airbnb')} @> ${block('bk-new')})`), ['cancelled', false], 'liberación explícita: las fechas se reabren en ambos lados');
  const NEWI = [apply(AIRBNB, [ev('ab-new', 60, 62), ev('ab-keep', 70, 71)]), review('ab-new', 'independent'), review('ab-keep', 'independent')];
  const moved = trial(NEWI, apply(AIRBNB, [ev('ab-new', 61, 64), ev('ab-keep', 70, 71)]));
  check(verdict(moved) === 'aceptado' && moved.updated === 1 && moved.pending_review === 1, 'Airbnb cambia fechas de una reserva clasificada: se aplica y avisa');
  same(trial([...NEWI, apply(AIRBNB, [ev('ab-new', 61, 64), ev('ab-keep', 70, 71)])], `select jsonb_agg(((x->>'check_in')::date-${T}) order by x->>'check_in') from jsonb_array_elements(hostal_ical_export_events((select export_token from hostal_ical_calendars where channel='booking'))->'events') x where (x->>'check_in')::date between ${T}+55 and ${T}+75`), [61, 70], 'el cambio de fechas llega a Booking');
  const canc = trial(NEWI, apply(AIRBNB, [ev('ab-keep', 70, 71)]));
  check(verdict(canc) === 'aceptado' && canc.cancelled === 1 && canc.pending_review === 0, 'Airbnb cancela una reserva clasificada: se libera sola');
  const linkedGone = booking().filter((_, i) => i !== 3);
  same(trial([apply(POLICY.calendarId, linkedGone)], `select jsonb_build_array((select status from hostal_reservations where id=2347),(${event('bk-4')}->>'issue'),${exported('booking')} @> '2347',(select last_counts->'uncovered_nights' from hostal_ical_calendars where channel='booking'))`), ['confirmed', 'external_cancelled', true, 0], 'Booking cancela una vinculada: la reserva administrativa se conserva y queda aviso');
  same(trial([apply(POLICY.calendarId, linkedGone), "update hostal_reservations set status='cancelled' where id=2347"], apply(POLICY.calendarId, linkedGone)).pending_review, 0, 'al cancelarla también recepción, el aviso se cierra solo');
  const enlarge = trial([], apply(POLICY.calendarId, booking().map((e, i) => i === 2 ? ev('bk-3', 22, 26) : e)));
  check(verdict(enlarge) === 'conflicts-present', 'Booking amplía 3370 sobre 3412: conflicto real, se detiene');
  const orphan = trial([apply(POLICY.calendarId, booking(ev('bk-o', 60, 62))), review('bk-o', 'independent'), apply(AIRBNB, [ev('ab-o', 60, 62)]),
    review('ab-o', 'copy', "(select id from hostal_ical_events where uid='bk-o')"), apply(POLICY.calendarId, booking())], apply(AIRBNB, [ev('ab-o', 60, 62)]));
  check(orphan.uncovered_nights === 2 && verdict(orphan) === 'unprotected-nights', 'canal ocupado sin cobertura en el PANEL (copia sin origen): se detiene');

  // ── Dos calendarios, ciclos y feeds defectuosos ──
  const dual = [json(apply(POLICY.calendarId, booking())), json(apply(AIRBNB, []))];
  check(verdict(dual, 'booking,airbnb') === 'aceptado' && verdict(dual[0]) === 'aceptado', 'uno y dos calendarios sin novedades: aceptados');
  const loop = trial([apply(AIRBNB, [ev('ab-new', 60, 62)])], "select hostal_ical_export_events((select export_token from hostal_ical_calendars where channel='booking'))->'events'");
  same(parseIcs(buildIcs(loop), { channel: 'booking' }).events.length, 0, 'ciclo: Booking devuelve lo que exportamos y no se reimporta');
  const rounds = [apply(AIRBNB, [ev('ab-new', 60, 62)])]; for (let i = 0; i < 5; i++) rounds.push(apply(POLICY.calendarId, booking()), apply(AIRBNB, [ev('ab-new', 60, 62)]));
  same(trial(rounds, `select count(*) from hostal_reservations where room_id=31 and status not in ('cancelled')`), 11, 'cinco ciclos completos: ni una ocupación adicional');
  check(verdict(trial([apply(AIRBNB, [ev('ab-new', 60, 62)])], apply(POLICY.calendarId, booking(ev('bk-echo', 60, 62))))) === 'conflicts-present', 'si Booking devolviera lo importado con otro UID: se detiene, no se realimenta');
  const ref2 = json(`select ${occupancy}`);
  same(ref2, ref, 'la migración no cambia lo exportado cuando no hay eventos pendientes');
  same(trial([`select hostal_ical_record_failure('${AIRBNB}','fallo ficticio','cron')`, `select hostal_ical_apply_feed('${POLICY.calendarId}','[]')`, `select hostal_ical_apply_feed('${POLICY.calendarId}','[]')`], occupancy), ref2, 'fallo de red y dos feeds vacíos seguidos: ocupación y exportaciones intactas');

  // ── Concurrencia real (procesos separados) ──
  const conn = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate', '-h', temp, '-p', '54376', '-U', 'postgres', '-d', 'postgres'];
  const async_ = sql => new Promise(done => { const p = spawn('psql', conn, { env }); let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('close', code => done({ code, out })); p.stdin.end(sql); });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const manualInsert = "insert into hostal_reservations(id,code,status,source,room_id,check_in,check_out,adults,children,guest_id,total_price,fulfillment_type) overriding system value values(3997,'E7-RACE','confirmed','manual',31," + T + "+60," + T + "+62,1,0,1,0,'INTERNAL')";
  const feedTx = async_(`begin; ${apply(AIRBNB, [ev('ab-race', 60, 62)])}; select pg_sleep(1); commit;`); await wait(300);
  const [f1, m1] = await Promise.all([feedTx, async_(manualInsert)]);
  check(f1.code === 0 && m1.code !== 0 && m1.out.includes('23P01'), 'recepción y sincronización a la vez: la segunda reserva sobre las mismas fechas se rechaza');
  const both2 = await Promise.all([async_(apply(POLICY.calendarId, booking())), async_(apply(AIRBNB, [ev('ab-race', 60, 62)])), async_(apply(POLICY.calendarId, booking()))]);
  check(both2.every(r => r.code === 0), 'tres sincronizaciones simultáneas: se serializan sin interbloqueo');
  same(json(`select jsonb_build_array(${conflicts},(select count(*) from hostal_ical_events e join hostal_ical_calendars c on c.id=e.calendar_id where c.room_id=31))`), [0, 5], 'concurrencia: sin duplicados ni conflictos');
  q(`${apply(AIRBNB, [ev('ab-tmp', 90, 91)])}; ${review('ab-race', 'release')}; ${apply(AIRBNB, [ev('ab-tmp', 90, 91)])}`);

  // ── Permisos, rollback y reaplicación ──
  same(json("select jsonb_agg(has_function_privilege(r,f,'execute')) from (values('anon'),('authenticated')) a(r),(values('hostal_ical_apply_feed(uuid,jsonb,text)'),('hostal_ical_export_events(text)'),('hostal_ical_refresh_integrity(bigint)'),('hostal_ical_uncovered_nights(bigint)')) b(f)"), Array(8).fill(false), 'anon y authenticated no pueden ejecutar ninguna de las funciones');
  const rbTry = await async_(readFileSync(join(root, RB), 'utf8'));
  check(rbTry.code !== 0, 'rollback rechazado mientras haya calendarios activos');
  q('update hostal_ical_calendars set is_active=false');
  const preRb = json(`select ${whole}`);
  file(RB); file(RB);
  same(json(`select json_object_agg(proname,md5(case when proname in (${CRLF}) then replace(prosrc,chr(10),chr(13)||chr(10)) else prosrc end) order by proname) from pg_proc where proname in (${Object.keys(PROD).map(n => `'${n}'`).join(',')})`), PROD, 'rollback: las nueve funciones vuelven a ser idénticas a las de producción');
  same(json(`select ${whole}`), preRb, 'rollback: ninguna fila modificada');
  file(MIG); check(json("select to_jsonb(to_regprocedure('hostal_ical_uncovered_nights(bigint)') is not null)"), 'reaplicación tras el rollback');
  q("begin; create or replace function hostal_ical_export_events(p_token text) returns jsonb language sql as $$ select null::jsonb $$; commit;");
  check((await async_(readFileSync(join(root, MIG), 'utf8'))).code !== 0, 'si una función fue modificada por otro cambio, la migración se niega a sobrescribirla');

  // ── Disparador (pg_cron, pg_net y Vault simulados) ──
  q(`create schema vault; create table vault.decrypted_secrets(name text,decrypted_secret text); create schema net; create table net.calls(url text,body jsonb,headers jsonb,t int);
    create function net.http_post(url text,body jsonb default '{}',params jsonb default '{}',headers jsonb default '{}',timeout_milliseconds int default 5000) returns bigint language sql as $$ insert into net.calls values(url,body,headers,timeout_milliseconds); select 1::bigint $$;
    create schema cron; create table cron.job(jobid serial,jobname text unique,schedule text,command text);
    create function cron.schedule(n text,s text,c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values(n,s,c) on conflict(jobname) do update set schedule=excluded.schedule,command=excluded.command returning jobid::bigint $$;
    create function cron.unschedule(j bigint) returns boolean language sql as $$ delete from cron.job where jobid=j; select true $$; create function cron.unschedule(j int) returns boolean language sql as $$ delete from cron.job where jobid=j; select true $$;`);
  const activar = readFileSync(join(root, 'supabase/operacion/int64e7_disparador_activar.sql'), 'utf8').replace(/^create extension.*$/gm, '');
  q(activar); q(activar);
  same(json("select jsonb_agg(jsonb_build_array(jobname,schedule) order by jobname) from cron.job"), [['hostal-ical-sync', '7,37 * * * *'], ['hostal-ical-watchdog', '22,52 * * * *']], 'disparador: dos trabajos, sin duplicarse al repetir');
  check((await async_("select hostal_ops.ical_dispatch('ical-sync.yml')")).code !== 0 && (await async_("insert into vault.decrypted_secrets values('ical_github_dispatch','FICTICIO'); select hostal_ops.ical_dispatch('otro.yml')")).code !== 0, 'disparador: sin secreto o con otro workflow, no llama');
  q("select hostal_ops.ical_dispatch('ical-sync.yml'); select hostal_ops.ical_dispatch('ical-watchdog.yml')");
  same(json("select jsonb_agg(jsonb_build_array(split_part(url,'/workflows/',2),body->'ref',body->'inputs'->'operation')) from net.calls"), [['ical-sync.yml/dispatches', 'master', 'sync'], ['ical-watchdog.yml/dispatches', 'master', 'check']], 'disparador: una llamada exacta por workflow');
  file('supabase/operacion/int64e7_disparador_desactivar.sql');
  same(json("select jsonb_build_array((select count(*) from cron.job),to_regnamespace('hostal_ops') is null)"), [0, true], 'disparador: apagado completo');

  same([json(`select to_jsonb(${adminHash})`), json(`select count(distinct d)::int from hostal_reservations r, generate_series(r.check_in,r.check_out-1,'1 day') d where room_id=31 and source not like 'ical:%' and status in ('confirmed','pending')`)], [before, 40], 'cierre: los diez períodos (40 noches) idénticos al inicio');
  console.log(`INT64E7: ${checks} comprobaciones aprobadas; ninguna conexión remota.`);
} catch (error) { console.error(error); process.exitCode = 1; }
finally {
  if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], { env });
  rmSync(temp, { recursive: true, force: true });
}

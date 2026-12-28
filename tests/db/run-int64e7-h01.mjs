// INT-64E7: ensayo exclusivamente LOCAL del estado real de H01 (28-12-2026) con datos ficticios. Clúster nuevo por ejecución, socket
// privado, sin TCP, sin .env. LB_PG_BIN=/ruta/postgresql/bin node --import tsx tests/db/run-int64e7-h01.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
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
  console.log(`INT64E7: ${checks} comprobaciones aprobadas; ninguna conexión remota.`);
} catch (error) { console.error(error); process.exitCode = 1; }
finally {
  if (started) spawnSync(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], { env });
  rmSync(temp, { recursive: true, force: true });
}

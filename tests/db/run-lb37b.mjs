// LB-37B (PANEL-48B) — cierre residual de integridad sobre LB-37A: origen manipulable (source='ical:…'), confirmación de solicitudes web con hold vencido,
// excepciones de solapamiento autorizadas e interbloqueos residuales, con VARIAS SESIONES psql REALES contra un PostgreSQL local descartable.
//
//   LB_TEST_DB_URL=postgresql://postgres:x@127.0.0.1:54338/lbtest_lb37_h4  [LB_PSQL=/ruta/a/psql]  node tests/db/run-lb37b.mjs
//   LB_B_PRE=1 ...    → NO aplica la migración LB-37B (queda LB-37A): reproduce los riesgos residuales (solo informa; sale 0 si logró observar la carrera)
//
// Salida: 0 = TODO verificado · 1 = alguna comprobación falló · 2 = destino rechazado · 3 = NO EJECUTADO (falta LB_TEST_DB_URL).
// Seguridad: host local y base llamada exactamente lbtest_lb37_<[a-z0-9]{1,16}>; solo se descarta una base existente si lleva la marca de
// «descartable» que esta misma prueba le puso. Nunca debe apuntar a Supabase. Datos 100 % ficticios.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig35 = join(root, "supabase/migrations/20261207120000_lb35_ical_sync.sql");
const mig36 = join(root, "supabase/migrations/20261208120000_lb36_move_reservation.sql");
const mig37a = join(root, "supabase/migrations/20261209120000_lb37a_manual_reservation_lock.sql");
const rb37a = join(root, "supabase/rollback/20261209120000_lb37a_rollback.sql");
const PRE = process.env.LB_B_PRE === "1";
const mig37b = join(root, "supabase/migrations/20261209130000_lb37b_integrity_residual.sql");
const rb37b = join(root, "supabase/rollback/20261209130000_lb37b_rollback.sql");
const psql = process.env.LB_PSQL || "psql";
const raw = process.env.LB_TEST_DB_URL;
if (!raw) { console.error("NO EJECUTADO: define LB_TEST_DB_URL (PostgreSQL local aislado). Una prueba omitida no es una prueba aprobada."); process.exit(3); }
const url = new URL(raw);
const dbName = url.pathname.replace(/^\//, "");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || !/^lbtest_lb37_[a-z0-9]{1,16}$/.test(dbName)) {
    console.error(`ABORTADO: la URL debe ser local y la base debe llamarse lbtest_lb37_<a-z0-9, 1-16>. Recibido host=${url.hostname} db=${dbName}`);
    process.exit(2);
}
const MARK = "LB_DISPOSABLE_LB37_DO_NOT_USE_FOR_DATA";
process.env.PGOPTIONS = "-c lc_messages=C";
process.env.PGCLIENTENCODING = "UTF8";
if (url.password) process.env.PGPASSWORD = decodeURIComponent(url.password);
const conn = (db) => { const u = new URL(raw); u.pathname = "/" + db; u.password = ""; return u.toString(); };
let passed = 0, failed = 0, reproduced = 0, notReproduced = 0;
const fail = (msg) => { failed++; console.error(`  ✖ FALLÓ - ${msg}`); };
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else fail(msg); };
// Comprobación de la CORRECCIÓN: en modo normal es una verificación; en modo PRE solo se observa si la carrera se manifiesta.
const fixed = (ok, msg) => {
    if (!PRE) return check(ok, msg);
    if (ok) { notReproduced++; console.log(`  --  - sin efecto observado: ${msg}`); } else { reproduced++; console.log(`  H4  - REPRODUCIDO (sin corrección): ${msg}`); }
};

function psqlSync(db, args, input) { return spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input }); }
const admin = (sql) => { const r = psqlSync("postgres", ["-At", "-c", sql]); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const q = (sql) => { const r = psqlSync(dbName, ["-At"], sql); if (r.status !== 0) { fail(`consulta falló: ${sql.slice(0, 90)} → ${r.stderr.trim()}`); return ""; } return r.stdout.trim(); };
const first = (s) => s.split("\n")[0];
function file(f, label) {
    const r = psqlSync(dbName, ["-f", f]);
    const bad = r.status !== 0;
    console.log(`${bad ? "✖" : "✔"} ${label}`);
    if (bad) { failed++; console.error(r.stderr); }
    return r;
}
function session(name, sql, delayMs = 0) {
    return new Promise((resolve) => setTimeout(() => {
        const t0 = Date.now(); const p = spawn(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn(dbName)], { env: process.env }); let out = "", err = "";
        p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
        p.on("close", (code) => resolve({ name, code, out: out.trim(), err, ms: Date.now() - t0 })); p.stdin.end(sql);
    }, delayMs));
}

// ── base descartable ──
const exists = admin(`select count(*) from pg_database where datname = '${dbName}'`) === "1";
if (exists) {
    const mark = admin(`select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname = '${dbName}'`);
    if (mark !== MARK) { console.error(`ABORTADO: la base ${dbName} existe y no lleva la marca de base descartable de esta prueba; no se toca.`); process.exit(2); }
    admin(`drop database "${dbName}" with (force)`);
}
admin(`create database "${dbName}" template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`); admin(`comment on database "${dbName}" is '${MARK}'`);
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}  ·  modo: ${PRE ? "PRE (LB-37A sin LB-37B: reproducción de los riesgos residuales)" : "CORREGIDO (LB-37A + LB-37B)"}`);

file(join(dir, "00_base.sql"), "base aislada (réplica de producción relevante)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");
file(mig35, "migración LB-35 (iCal) aplicada");
file(mig36, "migración LB-36 (traslado atómico) aplicada");

if (!PRE) {
    // Solapamiento histórico ANTES de instalar las protecciones (las migraciones no deben rechazarlo ni tocarlo).
    q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('H1','Hab Historica','doble','disponible',2,1,90)");
    const H = Number(q("select id from hostal_rooms where code = 'H1'"));
    q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes) values
       ('HIST1','confirmed','manual',current_date+400,current_date+404,4,2,0,${H},1,'INTERNAL','solape historico'),
       ('HIST2','confirmed','manual',current_date+402,current_date+406,4,2,0,${H},1,'INTERNAL','solape historico')`);
}
file(mig37a, "migración LB-37A aplicada (base de partida)");
if (!PRE) {
    file(mig37b, "migración LB-37B aplicada (solo en la base aislada)");
    file(mig37b, "la migración LB-37B es idempotente: segunda ejecución");
    check(q("select count(*) from hostal_reservations where code like 'HIST%'") === "2", "datos históricos con solapamiento intactos tras instalar LB-37B");
    check(q("select count(*) from pg_trigger where tgname = 'hostal_guard_reservation_overlap' and not tgisinternal") === "1", "alcance: sigue habiendo un único trigger sobre hostal_reservations");
    check(q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized'") === "1", "alcance: una sola versión de la función de escritura autorizada (la de 2 argumentos se eliminó)");
}

// ── Utilidades ──
q("update hostal_rooms set is_archived = true where code = '301'");
const mkRoom = (code, type = "doble") => Number(first(q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('${code}','Hab ${code}','${type}','disponible',4,1,80) returning id;`)));
const D = (k) => `(((now() at time zone 'America/Punta_Arenas')::date) + ${k})`;
let seq = 0;
const staffIns = (code, room, a, b, extra = "") => `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type${extra ? ", notes" : ""}) values ('${code}','confirmed','manual',${D(a)},${D(b)},${b - a},2,0,${room},1,'INTERNAL'${extra ? `, '${extra}'` : ""});`;
const mkRes = (code, room, a, b, status = "confirmed") => Number(first(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name) values ('${code}','${status}','manual',${D(a)},${D(b)},${b - a},2,0,${room},100000,'INTERNAL','Huesped ${code}') returning id;`)));
const move = (id, to, room) => `select public.hostal_move_reservation(${id}, ${to}, ${room}, null, null, 'Traslado de prueba');`;
const web = (a, b, tag) => `select * from public.hostal_public_create_request(${D(a)}, ${D(b)}, 'cuadruple', 2, 0, 'Ficticio ${tag}', '${tag}@example.invalid', '000', 'prueba concurrencia');`;
const IGN = "('cancelled','cancelada','rechazada','checked_out','salida')";
const occupantsOn = (room, a, b) => Number(q(`select count(*) from hostal_reservations where room_id = ${room} and status not in ${IGN} and check_in < ${D(b)} and ${D(a)} < check_out`));
const overlapsIn = (room) => Number(q(`select count(*) from hostal_reservations a join hostal_reservations b on a.room_id = b.room_id and a.id < b.id where a.room_id = ${room} and a.status not in ${IGN} and b.status not in ${IGN} and a.check_in < b.check_out and b.check_in < a.check_out`));
const j = (s) => { try { return JSON.parse(s.split("\n").filter(Boolean).pop() || "{}"); } catch { return {}; } };
const rejected = (x) => x.code !== 0 && /habitacion_ocupada/.test(x.err);
const deadlock = (...xs) => xs.some((x) => /deadlock/i.test(x.err));
const U = (p) => `${p}${++seq}`;

// ── Utilidades específicas de LB-37B ──
const originRej = (x) => x.code !== 0 && /origen_reservado/.test(x.err);
const insSrc = (code, room, a, b, source, status = "confirmed") => `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values ('${code}','${status}',${source === null ? "null" : `'${source}'`},${D(a)},${D(b)},${b - a},2,0,${room},1,'INTERNAL');`;
const feed = (...evs) => `jsonb_build_array(${evs.map(([u, a, b]) => `jsonb_build_object('uid','${u}','start_date',${D(a)},'end_date',${D(b)})`).join(",")})`;
const mkCal = (room, channel) => first(q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${room}, '${channel}', true, 'https://ical.example.invalid/${channel}${++seq}') returning id;`));
const sync = (cal, ...evs) => `select hostal_ical_apply_feed('${cal}', ${feed(...evs)}, 'cron');`;
const mkHold = (code, room, a, b, expired = true) => Number(first(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name, hold_expires_at) values ('${code}','pending','web',${D(a)},${D(b)},${b - a},2,0,${room},100000,'INTERNAL','Huesped ${code}', now() ${expired ? "- interval '2 hours'" : "+ interval '40 hours'"}) returning id;`)));
const confirm = (id) => `update hostal_reservations set status = 'confirmed', hold_expires_at = null where id = ${id};`;
const EXP = (t) => `not (${t}.status = 'pending' and ${t}.hold_expires_at <= now())`;
const overlapsManual = (room) => Number(q(`select count(*) from hostal_reservations a join hostal_reservations b on a.room_id = b.room_id and a.id < b.id where a.room_id = ${room} and a.status not in ${IGN} and b.status not in ${IGN} and coalesce(a.source,'') not like 'ical%' and coalesce(b.source,'') not like 'ical%' and ${EXP("a")} and ${EXP("b")} and a.check_in < b.check_out and b.check_in < a.check_out`));
const statusOf = (id) => q(`select status from hostal_reservations where id = ${id}`);
const srcOf = (id) => q(`select coalesce(source,'<null>') from hostal_reservations where id = ${id}`);
const impId = (uid, cal) => Number(q(`select reservation_id from hostal_ical_events where uid = '${uid}' and calendar_id = '${cal}'`));

// ═════ 1. Origen de la reserva ═════
console.log("\n── 1. Origen de la reserva (source='ical:…' manipulado) ──");
{
    const R = mkRoom("O1"); mkRes(U("O1base"), R, 1100, 1104);
    const a = await session("S", insSrc(U("O1a"), R, 1101, 1103, "ical:booking"));
    fixed(originRej(a) && overlapsManual(R) === 0 && occupantsOn(R, 1100, 1104) === 1, `(1a) alta manual con source='ical:booking' sobre una habitación ocupada: rechazada con origen_reservado; no eludió el solapamiento (ocupantes=${occupantsOn(R, 1100, 1104)})`);
    let allRej = true; const names = [];
    for (const [i, s] of ["ICAL:airbnb", " ical:x", "channel:booking", "icalfoo", "Ical:BOOKING"].entries()) {
        const x = await session("S", insSrc(U("O1v"), R, 1101 + i, 1103 + i, s)); if (!originRej(x)) { allRej = false; names.push(s); }
    }
    fixed(allRej && occupantsOn(R, 1100, 1110) === 1, `(1b) variantes de mayúsculas/espacios/prefijo (ICAL:, ' ical:', channel:, icalfoo) también rechazadas${names.length ? " — NO rechazadas: " + names.join(",") : ""}`);
    const free = await session("S", insSrc(U("O1f"), R, 1200, 1202, "ical:booking", "blocked"));
    fixed(originRej(free), "(1c) ni siquiera un 'bloqueo' ical: sobre fechas LIBRES se puede crear a mano (quedaría fuera de la exportación y de hostal_ical_conflicts)");
    const m = mkRes(U("O1m"), mkRoom("O1b"), 1300, 1303);
    const e = await session("S", `update hostal_reservations set source = 'ical:booking' where id = ${m};`);
    fixed(originRej(e) && srcOf(m) === "manual", `(1d) edición manual que cambia source a 'ical:booking': rechazada; el origen sigue 'manual' (=${srcOf(m)})`);
    // importación legítima
    const T = mkRoom("O2"); const cal = mkCal(T, "booking");
    const s1 = await session("SYNC", sync(cal, ["o-1", 1400, 1403], ["o-2", 1410, 1412]));
    check(s1.code === 0 && j(s1.out).inserted === 2, "(1e) la importación iCal legítima sigue creando bloqueos (2 insertados)");
    const imp = impId("o-1", cal);
    check(srcOf(imp) === "ical:booking" && statusOf(imp) === "blocked", "(1e) la fila importada tiene source='ical:booking' y estado 'blocked' (lo establece la importación, no el cliente)");
    const s2 = await session("SYNC", sync(cal, ["o-1", 1400, 1404], ["o-2", 1410, 1412]));
    check(s2.code === 0 && j(s2.out).updated === 1, "(1e) la reimportación con cambio de fechas sigue actualizando el bloqueo");
    const s3 = await session("SYNC", sync(cal, ["o-2", 1410, 1412]));
    check(s3.code === 0 && statusOf(imp) === "cancelled", "(1e) un evento que desaparece del feed sigue cancelando su bloqueo");
    const s4 = await session("SYNC", sync(cal, ["o-1", 1400, 1404], ["o-2", 1410, 1412]));
    check(s4.code === 0 && statusOf(imp) === "blocked", "(1e) un evento que reaparece reactiva el bloqueo");
    // conflicto legítimo registrado (el canal ya ocupó: no se rechaza)
    const C = mkRoom("O3"); const mine = mkRes(U("O3m"), C, 1500, 1504); const calC = mkCal(C, "airbnb");
    const sc = await session("SYNC", sync(calC, ["c-1", 1502, 1506]));
    check(sc.code === 0 && j(sc.out).inserted === 1 && j(sc.out).conflicts >= 1, `(1f) importación que se cruza con una reserva propia: NO se rechaza (el canal ya ocupó) y el cruce queda registrado (conflictos=${j(sc.out).conflicts})`);
    check(q(`select count(*) from hostal_ical_conflicts() c where c.room_id = ${C} and c.other_reservation_id = ${mine}`) === "1", "(1f) hostal_ical_conflicts() lista el cruce con la reserva propia");
    // la reserva importada no puede volverse manual
    const imp2 = impId("c-1", calC);
    const c1 = await session("S", `update hostal_reservations set source = 'manual' where id = ${imp2};`);
    const c2 = await session("S", `update hostal_reservations set source = null where id = ${imp2};`);
    const c3 = await session("S", `update hostal_reservations set source = 'web' where id = ${imp2};`);
    fixed(originRej(c1) && originRej(c2) && originRej(c3) && srcOf(imp2) === "ical:airbnb", `(1g) una reserva importada NO puede pasar a 'manual', null ni 'web' desde una escritura manual (origen actual=${srcOf(imp2)})`);
    const mvI = await session("M", move(imp2, mkRoom("O3b"), C));
    check(j(mvI.out).error === "imported_channel", "(1g) y el traslado la sigue rechazando (imported_channel)");
    // edición manual de un bloqueo importado: ya no se salta la validación
    const T2 = mkRoom("O4"); mkRes(U("O4m"), T2, 1610, 1614); const cal2 = mkCal(T2, "booking");
    await session("SYNC", sync(cal2, ["e-1", 1600, 1603]));
    const imp3 = impId("e-1", cal2);
    const ed1 = await session("S", `update hostal_reservations set check_in = ${D(1611)}, check_out = ${D(1613)} where id = ${imp3};`);
    fixed(rejected(ed1) && overlapsManual(T2) === 0 && q(`select check_in = ${D(1600)} from hostal_reservations where id = ${imp3}`) === "t", "(1h) edición manual de un bloqueo importado hacia fechas ocupadas: se valida y se rechaza (antes: omitida por ser source 'ical:')");
    const ed2 = await session("S", `update hostal_reservations set check_in = ${D(1620)}, check_out = ${D(1622)} where id = ${imp3};`);
    check(ed2.code === 0, "(1h) edición del bloqueo hacia fechas libres: permitida");
    const ed3 = await session("S", `update hostal_reservations set status = 'cancelled' where id = ${imp3};`);
    check(ed3.code === 0 && statusOf(imp3) === "cancelled" && srcOf(imp3) === "ical:booking", "(1h) cancelar un bloqueo importado a mano sigue permitido y conserva su origen");
    // reservas manuales legítimas
    const L = mkRoom("O5");
    const l1 = await session("S", insSrc(U("O5a"), L, 1700, 1703, "manual")), l2 = await session("S", insSrc(U("O5b"), L, 1703, 1706, null)), l3 = await session("S", insSrc(U("O5c"), L, 1710, 1712, "web", "pending"));
    check(l1.code === 0 && l2.code === 0 && l3.code === 0, "(1i) altas manuales legítimas (source manual, null, web; consecutivas) siguen funcionando");
    const l4 = await session("S", insSrc(U("O5d"), L, 1701, 1704, "manual"));
    check(rejected(l4), "(1i) y un cruce real sigue rechazándose");
    const fa = await session("S", `select hostal_reservation_write_overlap_authorized(null, jsonb_build_object('code','${U("O6")}','status','confirmed','source','ical:booking','check_in',${D(1800)},'check_out',${D(1802)},'room_id',${L},'fulfillment_type','INTERNAL','adults',1,'children',0,'nights',2,'total_price',1), 'superadmin@example.invalid');`);
    fixed(originRej(fa), "(1j) la escritura con excepción autorizada tampoco puede fijar un origen de canal");
}

// ═════ 2. Confirmación de solicitudes web con hold vencido ═════
console.log("\n── 2. Confirmación de solicitudes web con hold vencido ──");
{
    mkRoom("V1", "triple");
    const w = await session("WEB", `select out_reservation_id from public.hostal_public_create_request(${D(2000)}, ${D(2003)}, 'triple', 2, 0, 'Ficticio v2a', 'v2a@example.invalid', '000', 'prueba', null);`);
    const idA = Number(w.out.split("\n").pop());
    const ca = await session("S", confirm(idA));
    check(w.code === 0 && ca.code === 0 && statusOf(idA) === "confirmed", "(2a) hold VIGENTE y disponibilidad válida: la confirmación prospera");
    const V2 = mkRoom("V2"); const xb = mkHold(U("V2x"), V2, 2010, 2013);
    const cb = await session("S", confirm(xb));
    check(cb.code === 0 && statusOf(xb) === "confirmed" && occupantsOn(V2, 2010, 2013) === 1, "(2b) hold VENCIDO con la habitación todavía libre: la confirmación prospera");
    const V3 = mkRoom("V3"); const xc = mkHold(U("V3x"), V3, 2020, 2023);
    const mc = await session("S", staffIns(U("V3m"), V3, 2020, 2023));
    check(mc.code === 0, "(2c) mientras el hold está vencido la habitación se puede vender (política existente: un hold vencido no ocupa)");
    const cc = await session("S", confirm(xc));
    fixed(rejected(cc) && statusOf(xc) === "pending" && overlapsManual(V3) === 0, `(2c) confirmar el hold vencido con la habitación ocupada después: rechazada con habitacion_ocupada; la solicitud sigue 'pending' (=${statusOf(xc)}); solapamientos=${overlapsManual(V3)}`);
    check(PRE || /"code"/.test(cc.err), "(2c) el error trae el detalle de la reserva que ocupa la habitación");
    // 2d: confirmación simultánea con alta manual
    const V4 = mkRoom("V4"); const xd = mkHold(U("V4x"), V4, 2030, 2033);
    const [a, b] = await Promise.all([session("CONF", `begin; ${confirm(xd)} select pg_sleep(1.5); commit;`, 0), session("STAFF", staffIns(U("V4m"), V4, 2030, 2033), 400)]);
    check(a.code === 0 && statusOf(xd) === "confirmed", "(2d) la confirmación en curso se completa");
    fixed(rejected(b) && b.ms >= 800 && overlapsManual(V4) === 0, `(2d) alta manual simultánea a la confirmación: espera (${b.ms} ms) y se rechaza; solapamientos=${overlapsManual(V4)}`);
    const V5 = mkRoom("V5"); const xd2 = mkHold(U("V5x"), V5, 2040, 2043);
    const [c, d] = await Promise.all([session("STAFF", `begin; ${staffIns(U("V5m"), V5, 2040, 2043)} select pg_sleep(1.5); commit;`, 0), session("CONF", confirm(xd2), 400)]);
    check(c.code === 0, "(2d') el alta manual en curso se completa");
    fixed(rejected(d) && d.ms >= 800 && statusOf(xd2) === "pending" && overlapsManual(V5) === 0, `(2d') confirmación simultánea a un alta manual: espera (${d.ms} ms) y se rechaza; sigue 'pending'; solapamientos=${overlapsManual(V5)}`);
    // 2e: confirmación simultánea con traslado
    const V6 = mkRoom("V6"), V7 = mkRoom("V7"); const xe = mkHold(U("V6x"), V6, 2050, 2053); const z = mkRes(U("V7z"), V7, 2050, 2053);
    const [e1, e2] = await Promise.all([session("CONF", `begin; ${confirm(xe)} select pg_sleep(1.5); commit;`, 0), session("MOVE", move(z, V6, V7), 400)]);
    check(e1.code === 0, "(2e) la confirmación en curso se completa");
    fixed(j(e2.out).error === "habitacion_ocupada" && e2.ms >= 800 && overlapsManual(V6) === 0, `(2e) traslado simultáneo a la confirmación: espera (${e2.ms} ms) y recibe habitacion_ocupada; solapamientos=${overlapsManual(V6)}`);
    const V8 = mkRoom("V8"), V9 = mkRoom("V9"); const xe2 = mkHold(U("V8x"), V8, 2060, 2063); const z2 = mkRes(U("V9z"), V9, 2060, 2063);
    const [e3, e4] = await Promise.all([session("MOVE", `begin; ${move(z2, V8, V9)} select pg_sleep(1.5); commit;`, 0), session("CONF", confirm(xe2), 400)]);
    check(j(e3.out).ok === true, "(2e') el traslado en curso se completa");
    fixed(rejected(e4) && e4.ms >= 800 && statusOf(xe2) === "pending" && overlapsManual(V8) === 0, `(2e') confirmación simultánea a un traslado: espera (${e4.ms} ms) y se rechaza; sigue 'pending'; solapamientos=${overlapsManual(V8)}`);
    // 2f: solicitudes incompatibles (todas con hold vencido) confirmadas a la vez
    const VA = mkRoom("VA"); const f1 = mkHold(U("VAa"), VA, 2070, 2074), f2 = mkHold(U("VAb"), VA, 2072, 2076), f3 = mkHold(U("VAc"), VA, 2073, 2075);
    const fr = await Promise.all([session("C1", `begin; ${confirm(f1)} select pg_sleep(1.2); commit;`, 0), session("C2", confirm(f2), 200), session("C3", confirm(f3), 300)]);
    const okN = fr.filter((x) => x.code === 0).length;
    fixed(okN === 1 && fr.filter((x) => x.code !== 0).every(rejected) && overlapsManual(VA) === 0, `(2f) 3 solicitudes incompatibles con hold vencido confirmadas a la vez: exactamente 1 prospera (prosperaron=${okN}); solapamientos=${overlapsManual(VA)}`);
    check(!deadlock(...fr), "(2f) sin interbloqueos");
    // 2g: otro hold vencido (que no ocupa) no impide confirmar
    const VB = mkRoom("VB"); const g1 = mkHold(U("VBa"), VB, 2080, 2083), g2 = mkHold(U("VBb"), VB, 2080, 2083);
    const g = await session("S", confirm(g1));
    check(g.code === 0 && statusOf(g1) === "confirmed" && statusOf(g2) === "pending", "(2g) un hold vencido ajeno NO bloquea la confirmación (política de expiración intacta)");
    // 2h: rechazar/editar un hold vencido cuya habitación se vendió sigue permitido
    const VC = mkRoom("VC"); const h1 = mkHold(U("VCa"), VC, 2090, 2093); mkRes(U("VCm"), VC, 2090, 2093);
    const h = await session("S", `update hostal_reservations set notes = 'nota' where id = ${h1}; update hostal_reservations set status = 'rechazada', hold_expires_at = null where id = ${h1};`);
    check(h.code === 0 && statusOf(h1) === "rechazada", "(2h) rechazar o editar un hold vencido cuya habitación se vendió sigue permitido (no se revalida lo que no ocupa)");
    // 2i: solapamientos históricos siguen editables
    const hi = q("select id from hostal_reservations where code = 'HIST1'");
    const hh = await session("S", `update hostal_reservations set notes = 'editada' where id = ${hi}; update hostal_reservations set status = 'checked_in' where id = ${hi};`);
    check(PRE || hh.code === 0, "(2i) los solapamientos históricos siguen siendo editables (sin cambio de habitación ni fechas)");
}

// ═════ 3. Autorización de excepciones de solapamiento ═════
console.log("\n── 3. Autorización de excepciones ──");
{
    const R = mkRoom("A1"); const base = mkRes(U("A1b"), R, 2200, 2204);
    const rowJson = (code, a, b, extra = "") => `jsonb_build_object('code','${code}','status','confirmed','source','manual','check_in',${D(a)},'check_out',${D(b)},'room_id',${R},'fulfillment_type','INTERNAL','adults',2,'children',0,'nights',${b - a},'total_price',1${extra})`;
    const auth = (id, row, actor = "'superadmin@example.invalid'") => `select hostal_reservation_write_overlap_authorized(${id}, ${row}, ${actor});`;
    const f1 = await session("S", `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes) values ('${U("A1f")}','confirmed','manual',${D(2201)},${D(2203)},2,2,0,${R},1,'INTERNAL','Solapamiento autorizado por superadmin@example.invalid el 01/01/2027 10:00 allow_overlap=true');`);
    fixed(rejected(f1) && overlapsManual(R) === 0, "(3a) texto de autorización falsificado en las notas: no elude el control (la autorización no viaja en el texto)");
    const f2 = await session("S", auth("null", rowJson(U("A1g"), 2201, 2203, ", 'allow_overlap', true, 'hostal.allow_overlap', 'on'")));
    check(PRE || f2.code !== 0 && /columna no permitida/.test(f2.err) && overlapsManual(R) === 0, "(3b) claves extra en el payload (allow_overlap, hostal.allow_overlap) hacia la función autorizada: rechazadas");
    const f3 = await session("S", auth(base, `jsonb_build_object('id', 999999)`));
    check(PRE || (f3.code !== 0 && /columna no permitida/.test(f3.err)), "(3c) el payload no puede incluir 'id'");
    for (const role of ["anon", "authenticated"]) {
        const x = await session("S", `set role ${role}; ${auth("null", rowJson(U("A1r"), 2201, 2203))}`);
        check(PRE || (x.code !== 0 && /permission denied/.test(x.err) && overlapsManual(R) === 0), `(3d) el rol ${role} NO puede ejecutar la escritura con excepción (permission denied)`);
        const y = await session("S", `set role ${role}; select count(*) from hostal_reservation_overlap_audit;`);
        check(PRE || (y.code !== 0 && /permission denied/.test(y.err)), `(3e) el rol ${role} NO puede leer la auditoría de excepciones`);
        const z = await session("S", `set role ${role}; insert into hostal_reservation_overlap_audit (op, conflicts) values ('x','[]');`);
        check(PRE || (z.code !== 0 && /permission denied/.test(z.err)), `(3e) el rol ${role} NO puede escribir en la auditoría`);
    }
    const sr = await session("S", `set role service_role; select count(*) from hostal_reservation_overlap_audit;`);
    check(PRE || sr.code === 0, "(3f) service_role (el servidor) sí puede leer la auditoría");
    if (!PRE) check(q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized' and pronargs = 2") === "0", "(3g) no queda la versión de 2 argumentos (sin actor) de la función");
    if (!PRE) {
        const na = await session("S", auth("null", rowJson(U("A1n"), 2201, 2203), "''")), nn = await session("S", auth("null", rowJson(U("A1n"), 2201, 2203), "null"));
        check(na.code !== 0 && nn.code !== 0 && /actor obligatorio/.test(na.err + nn.err) && overlapsManual(R) === 0, "(3h) sin actor la excepción no se escribe");
    }
    const n0 = PRE ? 0 : Number(q("select count(*) from hostal_reservation_overlap_audit"));
    const callOk = PRE ? `select hostal_reservation_write_overlap_authorized(null, ${rowJson(U("A1ok"), 2201, 2203)});` : auth("null", rowJson(U("A1ok"), 2201, 2203));
    const ok1 = await session("S", callOk);
    check(ok1.code === 0 && overlapsManual(R) === 1, "(3i) la excepción autorizada por la función escribe el cruce (única vía)");
    if (!PRE) {
        const aud = q(`select actor || '|' || op || '|' || jsonb_array_length(conflicts) || '|' || coalesce(reservation_code,'') from hostal_reservation_overlap_audit order by id desc limit 1`);
        check(Number(q("select count(*) from hostal_reservation_overlap_audit")) === n0 + 1 && /^superadmin@example\.invalid\|INSERT\|1\|A1ok/.test(aud), `(3j) la excepción deja registro de auditoría (actor, operación, cruces, código): ${aud || "(sin registro)"}`);
        const idOk = Number(q(`select id from hostal_reservations where code like 'A1ok%' order by id desc limit 1`));
        const ed = await session("S", auth(idOk, `jsonb_build_object('check_in',${D(2202)},'check_out',${D(2204)})`, "'otro.admin@example.invalid'"));
        const aud2 = q(`select actor || '|' || op from hostal_reservation_overlap_audit order by id desc limit 1`);
        check(ed.code === 0 && aud2 === "otro.admin@example.invalid|UPDATE", `(3k) la edición con excepción también se audita: ${aud2}`);
        const nAud = Number(q("select count(*) from hostal_reservation_overlap_audit"));
        const free = await session("S", auth("null", rowJson(U("A1fr"), 2300, 2303)));
        check(free.code === 0 && Number(q("select count(*) from hostal_reservation_overlap_audit")) === nAud, "(3l) una escritura autorizada SIN cruce no genera registro de excepción");
        const leak = await session("S", `begin; ${auth("null", rowJson(U("A1l"), 2400, 2403))} ${insSrc(U("A1m"), R, 2201, 2203, "manual")} commit;`);
        check(leak.code !== 0 && q(`select count(*) from hostal_reservations where code like 'A1m%' or code like 'A1l%'`) === "0", "(3m) tras la escritura autorizada la marca se limpia: un insert solapado posterior en la MISMA transacción se rechaza (y la transacción entera se deshace)");
        const nl = await session("S", `select current_setting('hostal.allow_overlap', true);`);
        check(!/^on/.test(nl.out), "(3n) en una conexión nueva la marca no existe");
        const cx = await session("S", `update hostal_reservations set status = 'cancelled' where id = ${idOk};`);
        check(cx.code === 0, "(3o) cancelar una reserva solapada no requiere excepción");
    }
}

// ═════ 4. Interbloqueos residuales ═════
console.log("\n── 4. Interbloqueos residuales (edición manual ↔ importación iCal) ──");
{
    // 4a: el escenario nombrado en PANEL-48A: reserva ligada a un evento iCal cuyo origen ya fue pasado a manual (fila legada de LB-37A),
    // editada a mano (fila tomada, luego el candado) mientras la importación la actualiza (candado tomado, luego la fila).
    const T = mkRoom("D1"); const cal = mkCal(T, "booking");
    await session("SYNC", sync(cal, ["d-1", 2500, 2503]));
    const R = impId("d-1", cal);
    q(`begin; set local session_replication_role = replica; update hostal_reservations set source = 'manual' where id = ${R}; commit;`);
    const [e, s] = await Promise.all([
        session("EDIT", `begin; select 1 from hostal_reservations where id = ${R} for update; select pg_sleep(1.2); update hostal_reservations set check_in = ${D(2505)}, check_out = ${D(2508)} where id = ${R}; commit;`, 0),
        session("SYNC", sync(cal, ["d-1", 2500, 2504]), 300)]);
    const dl = deadlock(e, s);
    fixed(!dl && e.code === 0 && s.code === 0, `(4a) edición manual (fila→candado) vs importación (antes candado→fila) sobre la MISMA reserva: ${dl ? "INTERBLOQUEO (PostgreSQL abortó una de las dos)" : "sin interbloqueo, ambas terminan"} [edición=${e.code}, importación=${s.code}]`);
    if (dl) console.log(`      detalle: ${(e.err + s.err).split("\n").find((l) => /deadlock/i.test(l)) || ""}`);
    // 4b: bloqueo importado vigente editado a mano (origen intacto) vs importación que lo actualiza
    const T2 = mkRoom("D2"); const cal2 = mkCal(T2, "airbnb");
    await session("SYNC", sync(cal2, ["d-2", 2600, 2603]));
    const R2 = impId("d-2", cal2);
    const [e2, s2] = await Promise.all([
        session("EDIT", `begin; select 1 from hostal_reservations where id = ${R2} for update; select pg_sleep(1.2); update hostal_reservations set check_in = ${D(2605)}, check_out = ${D(2608)} where id = ${R2}; commit;`, 0),
        session("SYNC", sync(cal2, ["d-2", 2600, 2604]), 300)]);
    check(!deadlock(e2, s2) && e2.code === 0 && s2.code === 0, `(4b) edición manual de un bloqueo importado (origen de canal) vs importación del mismo bloqueo: sin interbloqueo [edición=${e2.code}, importación=${s2.code}]`);
    // 4c: traslado vs importación al mismo destino: resultado coherente en ambos órdenes, sin interbloqueo
    const T3 = mkRoom("D3"), S3 = mkRoom("D3s"); const mov = mkRes(U("D3m"), S3, 2700, 2703); const cal3 = mkCal(T3, "booking");
    const [m3, i3] = await Promise.all([session("MOVE", `begin; ${move(mov, T3, S3)} select pg_sleep(1.2); commit;`, 0), session("SYNC", sync(cal3, ["d-3", 2700, 2703]), 300)]);
    const conf = Number(q(`select count(*) from hostal_ical_conflicts() c where c.room_id = ${T3}`));
    check(!deadlock(m3, i3) && i3.code === 0 && j(m3.out).ok === true && conf === 1, `(4c) traslado en curso vs importación al mismo destino: sin interbloqueo; el canal no se rechaza y el cruce queda registrado (conflictos=${conf})`);
    const T4 = mkRoom("D4"), S4 = mkRoom("D4s"); const mov4 = mkRes(U("D4m"), S4, 2710, 2713); const cal4 = mkCal(T4, "booking");
    const [i4, m4] = await Promise.all([session("SYNC", `begin; ${sync(cal4, ["d-4", 2710, 2713])} select pg_sleep(1.2); commit;`, 0), session("MOVE", move(mov4, T4, S4), 300)]);
    check(!deadlock(i4, m4) && i4.code === 0 && j(m4.out).error === "habitacion_ocupada" && q(`select room_id from hostal_reservations where id = ${mov4}`) === String(S4), "(4c') importación en curso vs traslado al mismo destino: el traslado ve el bloqueo, se rechaza y la reserva no se mueve");
    // 4d: tormenta repetida con todas las operaciones
    let deadlocks = 0, rounds = 0, bad = 0;
    for (let k = 0; k < 3; k++) {
        const TR = mkRoom(`DS${k}`, "triple"), SR1 = mkRoom(`DS${k}a`), SR2 = mkRoom(`DS${k}b`), SR3 = mkRoom(`DS${k}c`);
        const calB = mkCal(TR, "booking"), calA = mkCal(TR, "airbnb"); const b0 = 3000 + k * 40;
        const ex = [mkHold(U("DSx"), TR, b0, b0 + 4), mkHold(U("DSx"), TR, b0 + 1, b0 + 5), mkHold(U("DSx"), TR, b0 + 2, b0 + 6)];
        const mv1 = mkRes(U("DSm"), SR1, b0, b0 + 4), mv2 = mkRes(U("DSm"), SR2, b0, b0 + 4), ed = mkRes(U("DSe"), SR3, b0, b0 + 4);
        const jobs = [
            ...ex.map((id, i) => session(`C${i}`, confirm(id), i * 30)),
            session("M1", move(mv1, TR, SR1), 20), session("M2", move(mv2, TR, SR2), 60),
            session("E1", `update hostal_reservations set room_id = ${TR} where id = ${ed};`, 40),
            session("S1", staffIns(U("DSs"), TR, b0, b0 + 4), 10), session("S2", staffIns(U("DSs"), TR, b0 + 1, b0 + 5), 50), session("S3", staffIns(U("DSs"), TR, b0 + 2, b0 + 6), 90),
            session("I1", sync(calB, [`s${k}b`, b0, b0 + 4]), 15), session("I2", sync(calA, [`s${k}a`, b0 + 1, b0 + 5]), 45),
            session("W1", `select * from public.hostal_public_create_request(${D(b0)}, ${D(b0 + 4)}, 'triple', 2, 0, 'Ficticio st${k}', 'st${k}@example.invalid', '000', 'x', null);`, 25),
        ];
        const res = await Promise.all(jobs); rounds++;
        if (deadlock(...res)) deadlocks++;
        if (overlapsManual(TR) !== 0) bad++;
    }
    check(deadlocks === 0, `(4d) tormenta de 13 operaciones × ${rounds} rondas (confirmaciones con hold vencido, traslados, altas, ediciones, importaciones de 2 canales, solicitud web): interbloqueos observados = ${deadlocks}`);
    fixed(bad === 0, `(4d) invariante: en la habitación disputada nunca hay un cruce entre reservas propias (solo los bloqueos de canal pueden cruzarse y quedan en hostal_ical_conflicts); rondas con violación = ${bad}`);
    check(q("select count(*) from pg_locks where locktype = 'advisory' and granted") === "0", "(4d) sin candados retenidos al terminar");
    // 4e: caso residual conocido: DOS importaciones del MISMO calendario + edición manual de un bloqueo recién creado por la primera.
    // La edición toma la fila apenas existe; la segunda importación, ya con el candado, necesita esa fila. Con temporización forzada (sondeo cada 2 ms).
    let dl4e = 0, lt4e = 0, edBad = 0, okBoth = 0; const N = 12;
    for (let i = 0; i < N; i++) {
        const rm = mkRoom(`DR${i}`); const cl = mkCal(rm, "booking"); const b0 = 6000 + i * 20;
        const code = `(select 'IC' || upper(substr(md5('${cl}' || ':u2'), 1, 12)))`;
        const edit = `do $$ declare v bigint; begin loop select id into v from hostal_reservations where code = ${code}; exit when v is not null; perform pg_sleep(0.002); end loop; perform 1 from hostal_reservations where id = v for update; perform pg_sleep(0.3); update hostal_reservations set check_in = ${D(b0 + 8)}, check_out = ${D(b0 + 10)} where id = v; end $$;`;
        const [x, y, z] = await Promise.all([session("SYNC2", `begin; ${sync(cl, ["u2", b0, b0 + 4])} select pg_sleep(1.0); commit;`, 0), session("SYNC1", sync(cl, ["u2", b0, b0 + 5]), 300), session("EDIT", edit, 350)]);
        if (deadlock(x, y, z)) dl4e++; else if (/lock timeout/i.test(y.err)) lt4e++; else if (y.code === 0) okBoth++;
        if (z.code !== 0 || x.code !== 0) edBad++;
    }
    fixed(dl4e === 0 && edBad === 0, `(4e) residual forzado (2 importaciones del mismo calendario + edición manual de un bloqueo recién creado), ${N} intentos: interbloqueos de PostgreSQL=${dl4e}; ediciones/importaciones primeras abortadas=${edBad}; la 2.ª importación terminó=${okBoth}, falló limpiamente por tiempo de espera de fila (reintento en el siguiente ciclo)=${lt4e}`);
    check(q("select count(*) from pg_locks where locktype = 'advisory' and granted") === "0", "(4e) sin candados retenidos tras el residual");
}

// ═════ Limpieza / rollback / resumen ═════
check(q("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()") === "0", "no quedan conexiones de prueba abiertas");
if (!PRE) {
    const auditN = q("select count(*) from hostal_reservation_overlap_audit");
    file(rb37b, "rollback LB-37B aplicado");
    check(q("select count(*) from pg_trigger where tgname = 'hostal_guard_reservation_overlap' and not tgisinternal") === "1" && q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized' and pronargs = 2") === "1" && q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized' and pronargs = 3") === "0", "rollback LB-37B: vuelven el trigger y la función de LB-37A (2 argumentos); la de 3 argumentos se elimina");
    check(q("select count(*) from hostal_reservation_overlap_audit") === auditN && Number(auditN) > 0, `rollback LB-37B: la auditoría se CONSERVA (${auditN} registros)`);
    check(q("select count(*) from hostal_reservations where code like 'HIST%'") === "2", "rollback LB-37B: no borra datos");
    check(q("select pg_get_functiondef('hostal_ical_apply_feed(uuid,jsonb,text)'::regprocedure) like '%hostal.ical_import%'") === "f", "rollback LB-37B: hostal_ical_apply_feed vuelve al cuerpo de LB-35");
    const roomO5 = Number(q("select id from hostal_rooms where code = 'O5'"));
    const probe = await session("S", insSrc(U("RB"), roomO5, 5000, 5002, "ical:booking"));
    check(probe.code === 0, "rollback LB-37B: con LB-37A el origen 'ical:' vuelve a aceptarse (confirma que la protección pertenece a LB-37B)");
    file(rb37b, "el rollback LB-37B es idempotente");
    file(mig37b, "LB-37B se puede reinstalar tras el rollback");
    const probe2 = await session("S", insSrc(U("RB"), roomO5, 5010, 5012, "ical:booking"));
    check(originRej(probe2), "reinstalación LB-37B: el origen 'ical:' manual vuelve a rechazarse");
}
if (PRE) {
    console.log(`\nREPRODUCCIÓN (LB-37A sin LB-37B): ${reproduced} escenarios con el riesgo observado, ${notReproduced} sin efecto observado; ${passed} comprobaciones de control correctas, ${failed} fallidas`);
    process.exit(failed === 0 && reproduced > 0 ? 0 : 1);
}
console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed > 0 || passed < 60 ? 1 : 0);

// LB-37A (PANEL-48A) — cierre de la carrera H4: altas/ediciones MANUALES de reservas contra traslados, solicitudes web e importaciones iCal,
// con VARIAS SESIONES psql REALES contra un PostgreSQL local descartable.
//
//   LB_TEST_DB_URL=postgresql://postgres:x@127.0.0.1:54338/lbtest_lb37_h4  [LB_PSQL=/ruta/a/psql]  node tests/db/run-lb37a.mjs
//   LB_H4_PRE=1 ...   → NO aplica la migración LB-37A: reproduce H4 (solo informa; sale 0 si logró observar la carrera)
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
const PRE = process.env.LB_H4_PRE === "1";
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
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}  ·  modo: ${PRE ? "PRE (sin la migración LB-37A: reproducción de H4)" : "CORREGIDO (con la migración LB-37A)"}`);

file(join(dir, "00_base.sql"), "base aislada (réplica de producción relevante)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");
file(mig35, "migración LB-35 (iCal) aplicada");
file(mig36, "migración LB-36 (traslado atómico) aplicada");

if (!PRE) {
    // Datos históricos con solapamiento ANTES de instalar la protección (la migración no debe rechazarlos ni tocarlos).
    q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('H1','Hab Historica','doble','disponible',2,1,90)");
    const H = Number(q("select id from hostal_rooms where code = 'H1'"));
    q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes) values
       ('HIST1','confirmed','manual',current_date+400,current_date+404,4,2,0,${H},1,'INTERNAL','solape historico'),
       ('HIST2','confirmed','manual',current_date+402,current_date+406,4,2,0,${H},1,'INTERNAL','solape historico')`);
    q("select set_config('x.h', '" + H + "', false)");
    globalThis.__hist = H;
    file(mig37a, "migración LB-37A aplicada (solo en la base aislada)");
    file(mig37a, "la migración LB-37A es idempotente: segunda ejecución");
    check(q("select count(*) from hostal_reservations where code like 'HIST%'") === "2", "datos históricos con solapamiento intactos tras instalar la protección");
    check(q("select count(*) from pg_trigger where tgname = 'hostal_guard_reservation_overlap' and not tgisinternal") === "1", "alcance: un único trigger nuevo sobre hostal_reservations");
    check(q("select count(*) from pg_constraint where conrelid = 'hostal_reservations'::regclass and contype = 'x'") === "0", "alcance: sin restricciones EXCLUDE (no se rompe la autorización de solapamiento)");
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

// ═════ 1. Traslado contra creación manual ═════
console.log("\n── 1. Traslado vs alta manual ──");
{ // 1a: el traslado en curso (candado tomado) → el alta manual espera y no se cruza
    const E1 = mkRoom("A1"), E2 = mkRoom("A2"); const r = mkRes(U("T1a"), E1, 100, 103);
    const [m, s] = await Promise.all([session("MOVE", `begin; ${move(r, E2, E1)} select pg_sleep(1.5); commit;`, 0), session("STAFF", staffIns(U("S1a"), E2, 100, 103), 500)]);
    check(m.code === 0 && j(m.out).ok === true, "(1a) el traslado se confirma");
    fixed(rejected(s) && s.ms >= 800 && overlapsIn(E2) === 0, `(1a) alta manual simultánea al traslado: espera el candado (${s.ms} ms) y recibe habitacion_ocupada; 0 solapamientos (solapamientos=${overlapsIn(E2)})`);
}
{ // 1b: alta manual en curso → el traslado espera, ve la ocupación y se rechaza
    const E1 = mkRoom("B1"), E2 = mkRoom("B2"); const r = mkRes(U("T1b"), E1, 110, 113);
    const [s, m] = await Promise.all([session("STAFF", `begin; ${staffIns(U("S1b"), E2, 110, 113)} select pg_sleep(1.5); commit;`, 0), session("MOVE", move(r, E2, E1), 500)]);
    check(s.code === 0, "(1b) el alta manual se confirma");
    fixed(j(m.out).error === "habitacion_ocupada" && m.ms >= 800 && overlapsIn(E2) === 0 && q(`select room_id from hostal_reservations where id = ${r}`) === String(E1),
        `(1b) traslado simultáneo al alta manual: espera (${m.ms} ms), recibe habitacion_ocupada y la reserva sigue en su habitación`);
}
// ═════ 2. Traslado contra modificación manual ═════
console.log("\n── 2. Traslado vs modificación manual ──");
{ // 2a: la edición manual mueve OTRA reserva a la habitación destino mientras se traslada
    const E1 = mkRoom("C1"), E2 = mkRoom("C2"), E3 = mkRoom("C3"); const r = mkRes(U("T2a"), E1, 120, 123); const x = mkRes(U("X2a"), E3, 120, 123);
    const [m, s] = await Promise.all([session("MOVE", `begin; ${move(r, E2, E1)} select pg_sleep(1.5); commit;`, 0), session("STAFF", `update hostal_reservations set room_id = ${E2} where id = ${x};`, 500)]);
    check(m.code === 0 && j(m.out).ok === true, "(2a) el traslado se confirma");
    fixed(rejected(s) && s.ms >= 800 && overlapsIn(E2) === 0 && q(`select room_id from hostal_reservations where id = ${x}`) === String(E3), `(2a) cambio de habitación manual vs traslado al mismo destino: la edición espera (${s.ms} ms) y se rechaza; 0 solapamientos`);
}
{ // 2b: edición manual en curso (cambia de habitación) → el traslado espera, ve la ocupación y se rechaza
    const E1 = mkRoom("D1"), E2 = mkRoom("D2"), E3 = mkRoom("D3"); const r = mkRes(U("T2b"), E1, 130, 133); const x = mkRes(U("X2b"), E3, 130, 133);
    const [s, m] = await Promise.all([session("STAFF", `begin; update hostal_reservations set room_id = ${E2} where id = ${x}; select pg_sleep(1.5); commit;`, 0), session("MOVE", move(r, E2, E1), 500)]);
    check(s.code === 0, "(2b) la edición manual se confirma");
    fixed(j(m.out).error === "habitacion_ocupada" && m.ms >= 800 && overlapsIn(E2) === 0, `(2b) traslado vs edición manual en curso: el traslado espera (${m.ms} ms) y se rechaza; 0 solapamientos`);
}
{ // 2c: la edición manual cambia FECHAS de una reserva ya en el destino mientras se traslada otra a esas fechas
    const E1 = mkRoom("E1x"), E2 = mkRoom("E2x"); const r = mkRes(U("T2c"), E1, 140, 143); const y = mkRes(U("Y2c"), E2, 150, 153);
    const [m, s] = await Promise.all([session("MOVE", `begin; ${move(r, E2, E1)} select pg_sleep(1.5); commit;`, 0), session("STAFF", `update hostal_reservations set check_in = ${D(140)}, check_out = ${D(143)}, nights = 3 where id = ${y};`, 500)]);
    check(m.code === 0 && j(m.out).ok === true, "(2c) el traslado se confirma");
    fixed(rejected(s) && overlapsIn(E2) === 0, `(2c) cambio de fechas manual hacia fechas recién ocupadas por un traslado: se rechaza; 0 solapamientos`);
}
{ // 2d: traslado y edición de la MISMA reserva, en ambos órdenes: sin interbloqueo, sin solapamientos
    const E1 = mkRoom("F1"), E2 = mkRoom("F2"); const r = mkRes(U("T2d"), E1, 160, 163);
    const [s, m] = await Promise.all([session("STAFF", `begin; update hostal_reservations set check_out = ${D(164)}, nights = 4 where id = ${r}; select pg_sleep(1.2); commit;`, 0), session("MOVE", `select public.hostal_move_reservation(${r}, ${E2}, ${E1}, ${D(160)}, ${D(163)}, 'Traslado de prueba');`, 300)]);
    check(!deadlock(s, m) && s.code === 0 && m.code === 0, "(2d-1) edición de fechas en curso + traslado de la MISMA reserva: sin interbloqueo");
    check(j(m.out).error === "reserva_modificada" && q(`select room_id from hostal_reservations where id = ${r}`) === String(E1), "(2d-1) el traslado ve que la reserva cambió (reserva_modificada) y no pisa la edición");
    const r2 = mkRes(U("T2d2"), E1, 170, 173);
    const [m2, s2] = await Promise.all([session("MOVE", `begin; ${move(r2, E2, E1)} select pg_sleep(1.2); commit;`, 0), session("STAFF", `update hostal_reservations set check_out = ${D(174)}, nights = 4 where id = ${r2};`, 300)]);
    check(!deadlock(m2, s2) && m2.code === 0 && s2.code === 0 && j(m2.out).ok === true, "(2d-2) traslado en curso + edición de fechas de la MISMA reserva: sin interbloqueo; ambas prosperan en orden");
    check(overlapsIn(E1) === 0 && overlapsIn(E2) === 0, "(2d) sin solapamientos");
}
{ // 2e: el interleaving que provocaría un interbloqueo si el traslado tomara candado -> fila (la edición ya tiene la fila y aún no pide el candado)
    const E1 = mkRoom("F3"), E2 = mkRoom("F4"); const r = mkRes(U("T2e"), E1, 190, 193);
    const [s, m] = await Promise.all([session("STAFF", `begin; select 1 from hostal_reservations where id = ${r} for update; select pg_sleep(1.2); update hostal_reservations set check_out = ${D(194)}, nights = 4 where id = ${r}; commit;`, 0), session("MOVE", move(r, E2, E1), 400)]);
    check(!deadlock(s, m) && s.code === 0 && m.code === 0 && overlapsIn(E1) === 0 && overlapsIn(E2) === 0, "(2e) fila bloqueada por la edición + traslado de la misma reserva: sin interbloqueo (orden fila -> candado)");
}
// ═════ 3. Dos traslados hacia la misma habitación ═════
console.log("\n── 3. Dos traslados al mismo destino con fechas solapadas ──");
{
    const E1 = mkRoom("G1"), E2 = mkRoom("G2"), T = mkRoom("G3"); const r1 = mkRes(U("T3a"), E1, 180, 184), r2 = mkRes(U("T3b"), E2, 182, 186);
    const [a, b] = await Promise.all([session("M1", `begin; ${move(r1, T, E1)} select pg_sleep(1.5); commit;`, 0), session("M2", move(r2, T, E2), 400)]);
    check(j(a.out).ok === true && j(b.out).ok === false && j(b.out).error === "habitacion_ocupada" && b.ms >= 800, `(3) gana uno y el otro recibe habitacion_ocupada tras esperar (${b.ms} ms)`);
    check(overlapsIn(T) === 0 && occupantsOn(T, 180, 186) === 1, "(3) 1 ocupante y 0 solapamientos en el destino");
}
// ═════ 4. Dos altas manuales con fechas solapadas ═════
console.log("\n── 4. Dos altas manuales para la misma habitación con fechas solapadas ──");
{
    const R = mkRoom("H4a");
    const [a, b] = await Promise.all([session("S1", `begin; ${staffIns(U("S4a"), R, 200, 204)} select pg_sleep(1.5); commit;`, 0), session("S2", staffIns(U("S4b"), R, 202, 206), 400)]);
    check(a.code === 0, "(4a) la primera alta se confirma");
    fixed(rejected(b) && occupantsOn(R, 200, 206) === 1 && overlapsIn(R) === 0, `(4a) la segunda alta solapada espera (${b.ms} ms) y se rechaza; 1 ocupante, 0 solapamientos (solapamientos=${overlapsIn(R)})`);
    const R2 = mkRoom("H4b");
    const res = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => session(`P${i}`, staffIns(U("S4c"), R2, 210 + (i % 3), 214 + (i % 3)))));
    const okN = res.filter((x) => x.code === 0).length;
    fixed(okN === 1 && res.filter((x) => x.code !== 0).every(rejected) && overlapsIn(R2) === 0, `(4b) 6 altas manuales simultáneas sin esperas artificiales: exactamente 1 prospera (prosperaron=${okN}) y 0 solapamientos (=${overlapsIn(R2)})`);
}
// ═════ 5. Habitaciones diferentes y reservas consecutivas ═════
console.log("\n── 5. Habitaciones diferentes y reservas consecutivas ──");
{
    const R1 = mkRoom("I1"), R2 = mkRoom("I2");
    const [a, b] = await Promise.all([session("S1", `begin; ${staffIns(U("S5a"), R1, 300, 304)} select pg_sleep(1.0); commit;`, 0), session("S2", staffIns(U("S5b"), R2, 300, 304), 300)]);
    check(a.code === 0 && b.code === 0 && occupantsOn(R1, 300, 304) === 1 && occupantsOn(R2, 300, 304) === 1, `(5a) mismas fechas en habitaciones distintas: ambas prosperan (la 2.ª esperó ${b.ms} ms por el candado global compartido, sin error)`);
    const R3 = mkRoom("I3");
    const [c, d] = await Promise.all([session("S3", `begin; ${staffIns(U("S5c"), R3, 310, 313)} select pg_sleep(1.0); commit;`, 0), session("S4", staffIns(U("S5d"), R3, 313, 316), 300)]);
    check(c.code === 0 && d.code === 0 && overlapsIn(R3) === 0, "(5b) reservas consecutivas (salida = entrada del siguiente) en la misma habitación: ambas prosperan, 0 solapamientos");
    const E = mkRoom("I4"), T = mkRoom("I5"); const r = mkRes(U("T5"), E, 320, 323); mkRes(U("T5b"), T, 323, 326);
    const mv = await session("M", move(r, T, E)); check(j(mv.out).ok === true, "(5c) traslado a una habitación con una reserva contigua (sin solapamiento): permitido");
}
// ═════ 6. Liberación de bloqueos tras errores / rollback ═════
console.log("\n── 6. Liberación de bloqueos tras error o rollback ──");
{
    const R = mkRoom("J1");
    const [a, b] = await Promise.all([session("S1", `begin; ${staffIns(U("S6a"), R, 400 + 100, 504 - 0)} select pg_sleep(1.2); rollback;`, 0), session("S2", staffIns(U("S6b"), R, 502, 505), 300)]);
    check(a.code === 0 && b.code === 0 && occupantsOn(R, 500, 506) === 1, `(6a) ROLLBACK explícito: la alta solapada de la sesión en espera prospera (la 1.ª se deshizo) y solo queda 1 ocupante`);
    fixed(b.ms >= 600, `(6a) la sesión en espera esperó el candado hasta el ROLLBACK (${b.ms} ms) y luego lo obtuvo`);
    const [c, d] = await Promise.all([session("S3", `begin; ${staffIns(U("S6c"), R, 600, 603)} select pg_sleep(1.0); select 1/0; commit;`, 0), session("S4", staffIns(U("S6d"), R, 601, 604), 300)]);
    check(c.code !== 0 && d.code === 0, `(6b) error de ejecución a mitad de la transacción: la sesión en espera prospera (${d.ms} ms)`);
    fixed(d.ms >= 500, `(6b) la sesión esperó mientras el candado estaba retenido y lo obtuvo al fallar la otra (${d.ms} ms)`);
    const e = await session("S5", staffIns(U("S6e"), R, 601, 604));
    fixed(rejected(e) && e.ms < 800, `(6c) tras el error el candado NO quedó retenido: el siguiente intento responde de inmediato (${e.ms} ms) con habitacion_ocupada`);
    const e2 = await session("S6", staffIns(U("S6f"), R, 650, 653));
    check(e2.code === 0 && e2.ms < 800, `(6d) alta libre inmediatamente posterior: prospera sin esperar (${e2.ms} ms)`);
    check(q("select count(*) from pg_locks where locktype = 'advisory' and granted") === "0", "(6e) no queda ningún candado consultivo retenido tras cerrar las sesiones");
    check(q("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'") === "0", "(6f) no quedan sesiones de prueba activas");
}
// ═════ 7. Solicitudes web e importaciones iCal frente a las altas manuales ═════
console.log("\n── 7. Solicitudes web e importaciones iCal ──");
{
    const T = mkRoom("W1", "cuadruple");   // única habitación «cuadruple» disponible (301 archivada)
    // 7a: alta manual en curso → la solicitud web espera y NO obtiene la habitación
    const [s, w] = await Promise.all([session("STAFF", `begin; ${staffIns(U("S7a"), T, 700, 703)} select pg_sleep(1.5); commit;`, 0), session("WEB", web(700, 703, "w7a"), 400)]);
    fixed(w.code !== 0 && /NO_DISPONIBLE/.test(w.err) && occupantsOn(T, 700, 703) === 1, `(7a) alta manual en curso vs solicitud web: la web espera y recibe NO_DISPONIBLE (${w.ms} ms); 1 ocupante`);
    // 7b: solicitud web en curso → el alta manual espera y se rechaza
    const [w2, s2] = await Promise.all([session("WEB", `begin; ${web(710, 713, "w7b")} select pg_sleep(1.5); commit;`, 0), session("STAFF", staffIns(U("S7b"), T, 710, 713), 400)]);
    fixed(w2.code === 0 && rejected(s2) && s2.ms >= 800 && overlapsIn(T) === 0, `(7b) solicitud web en curso vs alta manual: el alta espera (${s2.ms} ms) y recibe habitacion_ocupada; 0 solapamientos`);
    // 7c: la solicitud web (que ya valida bajo el candado) sigue funcionando con el trigger instalado
    const w3 = await session("WEB", web(720, 723, "w7c"));
    check(w3.code === 0 && occupantsOn(T, 720, 723) === 1, "(7c) la solicitud web sigue creando su reserva con el trigger instalado");
    // 7d/7e: importación iCal: un canal externo no se rechaza; el cruce queda registrado
    const cal = first(q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${T}, 'booking', true, 'https://ical.example.invalid/h4') returning id;`));
    const feed = (uid, a, b) => `jsonb_build_array(jsonb_build_object('uid','${uid}','start_date',${D(a)},'end_date',${D(b)}))`;
    const [s3, i1] = await Promise.all([session("STAFF", `begin; ${staffIns(U("S7d"), T, 730, 733)} select pg_sleep(1.5); commit;`, 0), session("SYNC", `select hostal_ical_apply_feed('${cal}', ${feed("h4-i1", 730, 733)}, 'cron');`, 400)]);
    check(s3.code === 0 && i1.code === 0, `(7d) alta manual en curso vs importación iCal: la importación NO se rechaza (un canal externo no se puede rechazar)`);
    fixed(i1.ms >= 800, `(7d) la importación iCal espera el candado de la alta manual en curso (${i1.ms} ms)`);
    check(Number(q(`select count(*) from hostal_ical_conflicts() where room_id = ${T}`)) >= 1, "(7d) el cruce queda registrado en hostal_ical_conflicts (visible, no silencioso)");
    const [i2, s4] = await Promise.all([session("SYNC", `begin; select hostal_ical_apply_feed('${cal}', jsonb_build_array(jsonb_build_object('uid','h4-i1','start_date',${D(730)},'end_date',${D(733)}), jsonb_build_object('uid','h4-i2','start_date',${D(740)},'end_date',${D(743)})), 'cron'); select pg_sleep(1.5); commit;`, 0), session("STAFF", staffIns(U("S7e"), T, 740, 743), 400)]);
    fixed(i2.code === 0 && rejected(s4) && s4.ms >= 800, `(7e) importación iCal en curso vs alta manual: el alta espera (${s4.ms} ms) y se rechaza por el bloqueo importado`);
}
// ═════ 8. Reactivación, histórico y autorización de solapamiento ═════
console.log("\n── 8. Reactivación, solapamientos históricos y autorización ──");
{
    const R = mkRoom("K1"); const a = mkRes(U("R8a"), R, 800, 804); const c = mkRes(U("R8c"), R, 800, 804, "cancelled");
    const re = await session("RE", `update hostal_reservations set status = 'confirmed' where id = ${c};`);
    fixed(rejected(re), "(8a) reactivar una reserva cancelada sobre una habitación ya ocupada: se rechaza");
    q(`update hostal_reservations set status = 'confirmed' where id = ${a}`);   // no cambia ocupación: se permite
    const n = await session("N", `update hostal_reservations set notes = 'solo nota', guest_name = 'Otro' where id = ${a};`);
    check(n.code === 0, "(8b) editar nota/huésped de una reserva (sin tocar habitación, fechas ni ocupación) no se valida");
    if (!PRE) {
        const H = Number(q("select id from hostal_rooms where code = 'H1'"));
        const hn = await session("H", `update hostal_reservations set notes = 'editado' where code = 'HIST1';`);
        check(hn.code === 0, "(8c) los solapamientos históricos siguen siendo editables mientras no se cambie habitación/fechas");
        const hd = await session("H", `update hostal_reservations set check_out = ${D(405)}, nights = 5 where code = 'HIST1';`);
        check(rejected(hd), "(8d) pero cambiar sus fechas hacia otro solapamiento sí se rechaza");
        // autorización de solapamiento (superadmin)
        const R2 = mkRoom("K2"); mkRes(U("R8e"), R2, 810, 814);
        const authIns = (code, notes) => `select public.hostal_reservation_write_overlap_authorized(null, jsonb_build_object('code','${code}','status','confirmed','source','manual','check_in',${D(810)},'check_out',${D(813)},'nights',3,'adults',2,'children',0,'room_id',${R2},'total_price',1,'fulfillment_type','INTERNAL','notes','${notes}'));`;
        const au = await session("AUTH", authIns(U("R8f"), "Solapamiento autorizado por super@example.invalid"));
        check(au.code === 0 && overlapsIn(R2) === 1, "(8e) alta con solapamiento autorizado (función service_role): prospera");
        const forged = await session("FORGE", staffIns(U("R8g"), R2, 810, 813, "Solapamiento autorizado por falso@example.invalid"));
        check(rejected(forged), "(8f) escribir el texto de autorización en las notas NO sirve: se rechaza (no es falsificable desde la API normal)");
        const lk = await session("LEAK", `begin; ${authIns(U("R8h"), "aut")} ${staffIns(U("R8i"), R2, 810, 813)} commit;`);
        check(rejected(lk), "(8g) la autorización termina con la función: un alta normal en la misma transacción se rechaza");
        const bad = await session("BAD", `select public.hostal_reservation_write_overlap_authorized(null, '{"columna_inexistente": 1}'::jsonb);`);
        check(bad.code !== 0 && /no permitida/.test(bad.err), "(8h) la función rechaza claves que no son columnas de hostal_reservations");
        const idk = await session("IDK", `select public.hostal_reservation_write_overlap_authorized(null, '{"id": 99999}'::jsonb);`);
        check(idk.code !== 0, "(8i) la función no acepta fijar el id");
        const up = await session("UPD", `select public.hostal_reservation_write_overlap_authorized(${a}, jsonb_build_object('notes','editada con autorizacion','status','confirmed'));`);
        check(up.code === 0, "(8j) edición autorizada por función: prospera");
        const priv = q(`select has_function_privilege('anon','public.hostal_reservation_write_overlap_authorized(bigint,jsonb)','execute'), has_function_privilege('authenticated','public.hostal_reservation_write_overlap_authorized(bigint,jsonb)','execute'), has_function_privilege('service_role','public.hostal_reservation_write_overlap_authorized(bigint,jsonb)','execute')`);
        check(priv === "f|f|t", "(8k) privilegios: anon y authenticated no pueden ejecutar la escritura autorizada; service_role sí");
        const privM = q(`select has_function_privilege('anon','public.hostal_move_reservation(bigint,bigint,bigint,date,date,text)','execute'), has_function_privilege('service_role','public.hostal_move_reservation(bigint,bigint,bigint,date,date,text)','execute')`);
        check(privM === "f|t", "(8l) privilegios del traslado intactos tras redefinirlo");
        const exW = await session("EXT", `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values ('${U("R8x")}','confirmed','manual',${D(800)},${D(804)},4,2,0,null,1,'EXTERNAL');`);
        check(exW.code === 0, "(8m) reservas EXTERNAL (sin habitación) no se ven afectadas");
        void H;
    }
}
// ═════ 9. Tormenta mixta ═════
console.log("\n── 9. Tormenta: altas manuales + ediciones + traslados + solicitudes web, misma habitación y fechas ──");
{
    q(`update hostal_rooms set is_archived = true where code = 'W1'`);   // la única «cuadruple» disponible para la web será TW
    const TW = mkRoom("Z2", "cuadruple");
    const O = [mkRoom("ZO1"), mkRoom("ZO2"), mkRoom("ZO3"), mkRoom("ZO4")];
    const movers = O.map((o, i) => mkRes(U("Z9m"), o, 900, 903));
    const editors = O.map((o, i) => mkRes(U("Z9e"), mkRoom(`ZE${i}`), 900, 903));
    const jobs = [
        ...movers.map((id, i) => session(`M${i}`, move(id, TW, O[i]))),
        ...[0, 1, 2].map((i) => session(`I${i}`, staffIns(U("Z9i"), TW, 900 + (i % 2), 903 + (i % 2)))),
        ...editors.map((id, i) => session(`E${i}`, `update hostal_reservations set room_id = ${TW} where id = ${id};`)),
        ...[0, 1].map((i) => session(`W${i}`, web(900, 903, `z${i}`))),
    ];
    const res = await Promise.all(jobs);
    const wins = res.filter((x) => (x.name.startsWith("M") && j(x.out).ok === true) || (!x.name.startsWith("M") && x.code === 0)).length;
    check(!deadlock(...res), "(9) sin interbloqueos entre las 13 operaciones simultáneas");
    fixed(wins === 1 && occupantsOn(TW, 900, 904) === 1 && overlapsIn(TW) === 0, `(9) 13 operaciones simultáneas (4 traslados, 3 altas, 4 ediciones, 2 solicitudes web): exactamente 1 ocupa la habitación (ganadoras=${wins}, ocupantes=${occupantsOn(TW, 900, 904)}, solapamientos=${overlapsIn(TW)})`);
    check(q("select count(*) from pg_locks where locktype = 'advisory' and granted") === "0", "(9) sin candados retenidos al terminar");
}
// ═════ Limpieza de procesos / resumen ═════
check(q("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()") === "0", "no quedan conexiones de prueba abiertas");

if (!PRE) {
    file(rb37a, "rollback LB-37A aplicado");
    check(q("select count(*) from pg_trigger where tgname = 'hostal_guard_reservation_overlap'") === "0" && q("select count(*) from pg_proc where proname in ('hostal_guard_reservation_overlap','hostal_reservation_write_overlap_authorized')") === "0", "rollback LB-37A: trigger y funciones nuevas eliminados");
    check(q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "1" && q("select count(*) from pg_proc where proname like 'hostal\\_ical\\_%'") === "5", "rollback LB-37A: el traslado de LB-36 y las 5 funciones de LB-35 siguen presentes");
    check(q("select count(*) from hostal_reservations where code like 'HIST%'") === "2", "rollback LB-37A: no borra datos");
    file(rb37a, "el rollback LB-37A es idempotente");
    file(mig37a, "LB-37A se puede reinstalar tras el rollback");
}
if (PRE) {
    console.log(`\nREPRODUCCIÓN (sin corrección): ${reproduced} escenarios con carrera H4 observada, ${notReproduced} sin efecto observado; ${passed} comprobaciones de control correctas, ${failed} fallidas`);
    process.exit(failed === 0 && reproduced > 0 ? 0 : 1);
}
console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed > 0 || passed < 50 ? 1 : 0);

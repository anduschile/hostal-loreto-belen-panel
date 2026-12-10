// PANEL-55 — Pruebas de las migraciones A (traslado atómico con fechas), B (LB-37C, integridad de holds) y C (versión de edición)
// con VARIAS SESIONES psql REALES contra un PostgreSQL local descartable.
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54338/lbtest_lb37_p55  [LB_PSQL=/ruta/a/psql]  node tests/db/run-panel55.mjs
//
// Orden: base + LB-35 + LB-36 + LB-37A + LB-37B (estado actual de testing) → se REPRODUCEN los problemas → A → B → C → pruebas → rollbacks en orden inverso →
// reinstalación. Salida: 0 = TODO verificado · 1 = alguna comprobación falló · 2 = destino rechazado · 3 = NO EJECUTADO (falta LB_TEST_DB_URL).
// Seguridad: host local y base llamada exactamente lbtest_lb37_<[a-z0-9]{1,16}>; solo se descarta una base existente si lleva la marca de «descartable».
// Nunca debe apuntar a Supabase. Datos 100 % ficticios.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const M = (f) => join(root, "supabase/migrations", f);
const R = (f) => join(root, "supabase/rollback", f);
const mig = { m35: M("20261207120000_lb35_ical_sync.sql"), m36: M("20261208120000_lb36_move_reservation.sql"), m37a: M("20261209120000_lb37a_manual_reservation_lock.sql"), m37b: M("20261209130000_lb37b_integrity_residual.sql"),
    A: M("20261210120000_panel55a_move_with_dates.sql"), B: M("20261210130000_lb37c_hold_integrity.sql"), C: M("20261210140000_panel55c_reservation_version.sql") };
const rb = { A: R("20261210120000_panel55a_rollback.sql"), B: R("20261210130000_lb37c_rollback.sql"), C: R("20261210140000_panel55c_rollback.sql") };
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
let passed = 0, failed = 0;
const fail = (msg) => { failed++; console.error(`  ✖ FALLÓ - ${msg}`); };
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else fail(msg); };
const info = (msg) => console.log(`  ··  - ${msg}`);

function psqlSync(db, args, input) { return spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input }); }
const admin = (sql) => { const r = psqlSync("postgres", ["-At", "-c", sql]); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const q = (sql) => { const r = psqlSync(dbName, ["-At"], sql); if (r.status !== 0) { fail(`consulta falló: ${sql.slice(0, 100)} → ${r.stderr.trim()}`); return ""; } return r.stdout.replace(/\r/g, "").trim(); };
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
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}  ·  PANEL-55 (A + B + C)`);

file(join(dir, "00_base.sql"), "base aislada (réplica de producción relevante)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");
for (const k of ["m35", "m36"]) file(mig[k], `migración ${k} aplicada`);
// Solapamiento histórico ANTES de instalar las protecciones (las migraciones no deben rechazarlo ni tocarlo).
q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('H1','Hab Historica','doble','disponible',2,1,90)");
{
    const H = Number(q("select id from hostal_rooms where code = 'H1'"));
    q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, notes) values
       ('HIST1','confirmed','manual',current_date+400,current_date+404,4,2,0,${H},1,'INTERNAL','solape historico'),
       ('HIST2','confirmed','manual',current_date+402,current_date+406,4,2,0,${H},1,'INTERNAL','solape historico')`);
}
for (const k of ["m37a", "m37b"]) file(mig[k], `migración ${k} aplicada (estado actual de testing)`);

// ── Utilidades ──
const D = (k) => `(((now() at time zone 'America/Punta_Arenas')::date) + ${k})`;
let seq = 0; const U = (p) => `${p}${++seq}`;
const mkRoom = (code, { ad = 4, ch = 1, status = "disponible", arch = false } = {}) => Number(first(q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order, is_archived) values ('${code}','Hab ${code}','doble','${status}',${ad},${ch},80,${arch}) returning id;`)));
const mkRes = (code, room, a, b, o = {}) => Number(first(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name, notes) values ('${code}','${o.status ?? "confirmed"}','${o.source ?? "manual"}',${D(a)},${D(b)},${b - a},${o.adults ?? 2},${o.children ?? 0},${room},${o.price ?? 100000},'${o.ful ?? "INTERNAL"}','Huesped ${code}',${o.notes ? `'${o.notes}'` : "null"}) returning id;`)));
const mkHold = (code, room, a, b, expired = true) => Number(first(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name, hold_expires_at) values ('${code}','pending','web',${D(a)},${D(b)},${b - a},2,0,${room},100000,'INTERNAL','Huesped ${code}', now() ${expired ? "- interval '2 hours'" : "+ interval '40 hours'"}) returning id;`)));
// traslado: (id, destino, {a,b} fechas destino relativas | null, esperado)
const mv = (id, to, dates = null, o = {}) => `select public.hostal_move_reservation(${id}, ${to}, ${o.room === undefined ? "null" : o.room}, ${o.in ? D(o.in) : "null"}, ${o.out ? D(o.out) : "null"}, 'Traslado de prueba', ${dates ? D(dates[0]) : "null"}, ${dates ? D(dates[1]) : "null"}, ${o.status ? `'${o.status}'` : "null"});`;
const mv6 = (id, to) => `select public.hostal_move_reservation(${id}, ${to}, null, null, null, 'Traslado de prueba');`;
const j = (s) => { try { return JSON.parse(s.split("\n").filter(Boolean).pop() || "{}"); } catch { return {}; } };
const IGN = "('cancelled','cancelada','rechazada','checked_out','salida')";
const EXP = (t) => `not (${t}.status = 'pending' and ${t}.hold_expires_at <= now())`;
const overlapsIn = (room) => Number(q(`select count(*) from hostal_reservations a join hostal_reservations b on a.room_id = b.room_id and a.id < b.id where a.room_id = ${room} and a.status not in ${IGN} and b.status not in ${IGN} and ${EXP("a")} and ${EXP("b")} and a.check_in < b.check_out and b.check_in < a.check_out`));
const rejected = (x) => x.code !== 0 && /habitacion_ocupada/.test(x.err);
const deadlock = (...xs) => xs.some((x) => /deadlock/i.test(x.err));
const row = (id) => q(`select room_id||'|'||check_in||'|'||check_out||'|'||coalesce(nights,0)||'|'||status||'|'||total_price from hostal_reservations where id = ${id}`);
const fp = (id) => q(`select md5((to_jsonb(r) - 'room_id' - 'check_in' - 'check_out' - 'nights' - 'notes' - 'updated_at')::text) from hostal_reservations r where id = ${id}`);
const dateOf = (k) => q(`select ${D(k)}`);
const ver = (id) => q(`select updated_at from hostal_reservations where id = ${id}`);
const mkCal = (room, channel) => first(q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${room}, '${channel}', true, 'https://ical.example.invalid/${channel}${++seq}') returning id;`));

// ══════ 0. Estado ANTES de A/B/C: reproducción de los problemas ══════
console.log("\n── 0. Reproducción en el estado actual de testing (LB-37A + LB-37B) ──");
{
    const r = mkRoom("P0"); mkRes(U("P0o"), r, 10, 14);
    const hold = mkHold(U("P0h"), r, 11, 13, true);
    const x = await session("S", `update hostal_reservations set hold_expires_at = now() + interval '48 hours' where id = ${hold};`);
    check(x.code === 0 && overlapsIn(r) === 1, "(0a) REPRODUCIDO: un UPDATE solo de hold_expires_at reactiva un hold vencido y deja DOS reservas activas solapadas (LB-37C pendiente)");
    q(`update hostal_reservations set status = 'cancelled' where id = ${hold}`);
    check(q("select count(*) from pg_proc p where proname = 'hostal_guard_reservation_overlap' and has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('authenticated', p.oid, 'execute')") === "1", "(0b) REPRODUCIDO: la función trigger tiene EXECUTE para anon y authenticated");
    const e1 = mkRes(U("P0e"), mkRoom("P0b"), 20, 23);
    const v0 = ver(e1); await new Promise((r2) => setTimeout(r2, 30));
    q(`update hostal_reservations set notes = 'editada' where id = ${e1}`);
    check(ver(e1) === v0, "(0c) REPRODUCIDO: una edición NO actualiza updated_at (no sirve como versión sin trigger)");
    const m6 = q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "1" && q("select pronargs from pg_proc where proname = 'hostal_move_reservation'") === "6";
    check(m6, "(0d) hostal_move_reservation actual: 6 argumentos (sin fechas)");
}

// ══════ Aplicar A, B, C ══════
console.log("\n── Aplicación de las migraciones de PANEL-55 ──");
file(mig.A, "migración A (traslado con fechas) aplicada");
file(mig.B, "migración B (LB-37C holds) aplicada");
file(mig.C, "migración C (versión de edición) aplicada");
for (const k of ["A", "B", "C"]) file(mig[k], `la migración ${k} es idempotente: segunda ejecución`);
check(q("select count(*) from hostal_reservations where code like 'HIST%'") === "2", "datos históricos con solapamiento intactos tras instalar A, B y C");
check(q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "1" && q("select pronargs from pg_proc where proname = 'hostal_move_reservation'") === "9", "alcance A: una sola función de traslado (9 argumentos; la de 6 se eliminó)");
check(q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized'") === "1" && q("select pronargs from pg_proc where proname = 'hostal_reservation_write_overlap_authorized'") === "4", "alcance C: una sola función de escritura autorizada (4 argumentos)");
check(q("select count(*) from pg_trigger where tgrelid = 'hostal_reservations'::regclass and not tgisinternal and tgname in ('hostal_guard_reservation_overlap','hostal_touch_reservation_version')") === "2", "alcance: el trigger de integridad y el de versión existen (uno de cada)");

// ══════ A. Traslado ══════
console.log("\n── A. Traslado atómico con fechas ──");
{
    // A1 compatibilidad: llamada de 6 argumentos (solo habitación)
    const r1 = mkRoom("A1a"), r2 = mkRoom("A1b"); const id = mkRes(U("A1"), r1, 30, 33, { notes: "nota previa" });
    const f0 = fp(id), n0 = row(id).split("|").slice(1).join("|");
    const o = await session("M", mv6(id, r2));
    check(j(o.out).ok === true && row(id).startsWith(`${r2}|`) && row(id).split("|").slice(1).join("|") === n0 && fp(id) === f0, "(A1) llamada antigua de 6 argumentos: traslado solo de habitación; fechas, nights, importe y demás columnas intactos");
    check(q(`select notes from hostal_reservations where id = ${id}`) === "nota previa\nTraslado de prueba", "(A1) la nota previa se conserva y se anexa la línea de historial");

    // A2 horizontal / vertical / diagonal
    const hA = mkRoom("A2a"), hB = mkRoom("A2b");
    const hz = mkRes(U("A2h"), hA, 40, 42, { price: 180000 }); const f1 = fp(hz);
    const x = await session("M", mv(hz, hA, [45, 47]));
    check(j(x.out).ok === true && j(x.out).dates_changed === true && row(hz) === `${hA}|${dateOf(45)}|${dateOf(47)}|2|confirmed|180000` && fp(hz) === f1, "(A2) HORIZONTAL (misma habitación, otras fechas): ok; nights=2, importe 180000, huésped/estado/demás columnas intactos");
    const vt = mkRes(U("A2v"), hA, 50, 52); const y = await session("M", mv(vt, hB));
    check(j(y.out).ok === true && row(vt) === `${hB}|${dateOf(50)}|${dateOf(52)}|2|confirmed|100000`, "(A2) VERTICAL (otra habitación, mismas fechas): ok");
    const dg = mkRes(U("A2d"), hA, 60, 63); const z = await session("M", mv(dg, hB, [70, 73]));
    check(j(z.out).ok === true && row(dg) === `${hB}|${dateOf(70)}|${dateOf(73)}|3|confirmed|100000` && j(z.out).from_check_in === dateOf(60), "(A2) DIAGONAL (habitación y fechas): ok; nights=3; el resultado informa las fechas anteriores");
    check(q(`select notes from hostal_reservations where id = ${dg}`) === "Traslado de prueba", "(A2) historial: la nota del traslado queda en notes (una sola línea)");
    check(q(`select count(*) from hostal_free_rooms(${D(70)}, ${D(73)}) where id = ${hB}`) === "0" && q(`select count(*) from hostal_free_rooms(${D(60)}, ${D(63)}) where id = ${hA}`) === "1", "(A2) disponibilidad pública coherente: destino ocupado y origen libre tras el traslado");

    // A3 misma habitación y mismas fechas / solapamiento parcial con la propia reserva / contiguas / ocupadas
    const same = await session("M", mv(hz, hA, [45, 47])); check(j(same.out).error === "same_room", "(A3) misma habitación y mismas fechas: same_room (sin cambios)");
    const sr = mkRoom("A3"); const me = mkRes(U("A3m"), sr, 80, 84);
    const ps = await session("M", mv(me, sr, [82, 86]));
    check(j(ps.out).ok === true && row(me).includes(`|${dateOf(82)}|${dateOf(86)}|4|`), "(A3) solapamiento PARCIAL con la propia reserva (corrida +2 días): ok — la propia reserva se excluye");
    const oth = mkRes(U("A3o"), sr, 90, 93);
    const adj1 = await session("M", mv(me, sr, [86, 90])); check(j(adj1.out).ok === true, "(A3) la nueva estancia termina el día en que entra otra (salida=entrada): NO es conflicto");
    const adj2 = await session("M", mv(me, sr, [93, 97])); check(j(adj2.out).ok === true, "(A3) la nueva estancia entra el día en que sale otra (entrada=salida): NO es conflicto");
    const occ = await session("M", mv(me, sr, [91, 95]));
    check(j(occ.out).error === "habitacion_ocupada" && j(occ.out).conflicts?.[0]?.id === oth && row(me).includes(`|${dateOf(93)}|${dateOf(97)}|`), "(A3) fechas ocupadas en la misma habitación: habitacion_ocupada con el conflicto, sin escribir");
    const occV = await session("M", mv(hz, sr, [91, 93])); check(j(occV.out).error === "habitacion_ocupada", "(A3) diagonal hacia una habitación ocupada en esas fechas: habitacion_ocupada");

    // A4 destino no operativo
    const mt = mkRoom("A4m", { status: "mantenimiento" }), ar = mkRoom("A4a", { arch: true }), as = mkRoom("A4s", { status: "archivada" }), fs = mkRoom("A4f", { status: "fuera_servicio" });
    const g = mkRes(U("A4"), hA, 100, 102);
    check(j((await session("M", mv(g, mt, [100, 102]))).out).error === "room_out_of_service", "(A4) destino en mantenimiento: room_out_of_service");
    check(j((await session("M", mv(g, fs))).out).error === "room_out_of_service", "(A4) destino fuera de servicio: room_out_of_service");
    check(j((await session("M", mv(g, ar, [105, 107]))).out).error === "room_archived", "(A4) destino archivado (columna): room_archived");
    check(j((await session("M", mv(g, as))).out).error === "room_archived", "(A4) destino archivado (estado): room_archived");
    check(j((await session("M", mv(g, 999999))).out).error === "room_not_found", "(A4) destino inexistente: room_not_found");

    // A5 capacidad
    const small = mkRoom("A5", { ad: 1, ch: 0 }); const c3 = mkRes(U("A5"), hA, 110, 112, { adults: 2, children: 1 });
    check(j((await session("M", mv(c3, small))).out).error === "capacity", "(A5) capacidad insuficiente (3 personas en una de 1): capacity");
    const tight = mkRoom("A5t", { ad: 2, ch: 1 }); check(j((await session("M", mv(c3, tight))).out).ok === true, "(A5) adultos+niños = capacidad total (2+1 en una de 2+1): ok");

    // A6 estados, importada, vinculada, externa
    const ci = mkRes(U("A6ci"), hA, 120, 123, { status: "checked_in" });
    const cr = await session("M", mv(ci, hB)); check(j(cr.out).ok === true, "(A6) checked_in: el traslado de HABITACIÓN se mantiene");
    const cd = await session("M", mv(ci, hB, [125, 128])); check(j(cd.out).error === "checked_in_dates" && row(ci).includes(`|${dateOf(120)}|${dateOf(123)}|`), "(A6) checked_in: cambio de FECHAS rechazado (checked_in_dates), sin escribir");
    for (const st of ["cancelled", "checked_out", "blocked", "rechazada"]) {
        const s = mkRes(U("A6s"), hA, 130, 132, { status: st }); check(j((await session("M", mv(s, hB))).out).error === "reservation_not_movable", `(A6) estado '${st}': reservation_not_movable`);
    }
    const impRoom = mkRoom("A6c"); const cal = mkCal(impRoom, "booking");
    await session("SYNC", `select hostal_ical_apply_feed('${cal}', jsonb_build_array(jsonb_build_object('uid','a6','start_date',${D(150)},'end_date',${D(153)})), 'cron');`);
    const impId = Number(q(`select reservation_id from hostal_ical_events where uid = 'a6' and calendar_id = '${cal}'`));
    check(j((await session("M", mv(impId, hB, [160, 163]))).out).error === "imported_channel", "(A6) reserva importada de un canal (source ical:): imported_channel (con fechas)");
    check(j((await session("M", mv(impId, hB))).out).error === "imported_channel", "(A6) reserva importada de un canal: imported_channel (solo habitación)");
    const lnk = mkRes(U("A6l"), mkRoom("A6l"), 170, 173); const cal2 = mkCal(mkRoom("A6l2"), "airbnb");
    q(`insert into hostal_ical_events (calendar_id, uid, start_date, end_date, reservation_id) values ('${cal2}','vinc',${D(170)},${D(173)},${lnk})`);
    check(j((await session("M", mv(lnk, hB, [180, 183]))).out).error === "imported_channel" && row(lnk).includes(`|${dateOf(170)}|${dateOf(173)}|`), "(A6) reserva con evento iCal VINCULADO (aunque su source sea manual): imported_channel, sin escribir (comprobación protegida recuperada)");
    const ext = mkRes(U("A6e"), hA, 190, 192, { ful: "EXTERNAL" }); q(`update hostal_reservations set room_id = null where id = ${ext}`);
    check(j((await session("M", mv(ext, hB))).out).error === "external", "(A6) derivación EXTERNAL: external");
    check(j((await session("M", mv(999999, hB))).out).error === "not_found", "(A6) reserva inexistente: not_found");

    // A7 fechas inválidas
    const dv = mkRes(U("A7"), hA, 200, 203);
    check(j((await session("M", mv(dv, hB, [205, 206]))).out).error === "duration_changed", "(A7) duración distinta (3 → 1 noche): duration_changed");
    const eq = await session("M", mv(dv, hB, [205, 205])); check(["invalid_dates", "duration_changed"].includes(j(eq.out).error) && row(dv).startsWith(`${hA}|`), "(A7) salida = entrada: rechazada, sin escribir");
    const rev = await session("M", mv(dv, hB, [208, 205])); check(j(rev.out).ok === false && row(dv).startsWith(`${hA}|`), "(A7) salida anterior a la entrada: rechazada, sin escribir");
    const half = await session("M", `select public.hostal_move_reservation(${dv}, ${hB}, null, null, null, 'x', ${D(205)}, null, null);`);
    check(j(half.out).error === "invalid_dates" && row(dv).startsWith(`${hA}|`), "(A7) una sola fecha destino: invalid_dates, sin escribir");

    // A8 detección de modificación concurrente (valores esperados)
    const ex = mkRes(U("A8"), hA, 210, 213);
    check(j((await session("M", mv(ex, hB, null, { room: hB }))).out).error === "reserva_modificada", "(A8) habitación esperada distinta: reserva_modificada");
    check(j((await session("M", mv(ex, hB, null, { in: 211, out: 213 }))).out).error === "reserva_modificada", "(A8) fechas esperadas distintas: reserva_modificada");
    check(j((await session("M", mv(ex, hB, null, { status: "pending" }))).out).error === "reserva_modificada", "(A8) estado esperado distinto: reserva_modificada");
    check(j((await session("M", mv(ex, hB, null, { room: hA, in: 210, out: 213, status: "confirmed" }))).out).ok === true, "(A8) con los valores esperados vigentes: ok");

    // A9 permisos
    const sig = "public.hostal_move_reservation(bigint,bigint,bigint,date,date,text,date,date,text)";
    check(q(`select has_function_privilege('anon','${sig}','execute') or has_function_privilege('authenticated','${sig}','execute')`) === "f" && q(`select has_function_privilege('service_role','${sig}','execute')`) === "t", "(A9) permisos del RPC: sin EXECUTE para anon/authenticated/public; con EXECUTE para service_role");
    const pub = await session("P", `set role anon; ${mv6(ex, hB)}`);
    check(pub.code !== 0 && /permission denied/i.test(pub.err), "(A9) anon NO puede ejecutar el traslado (permission denied)");
    const auth = await session("P", `set role authenticated; ${mv6(ex, hB)}`);
    check(auth.code !== 0 && /permission denied/i.test(auth.err), "(A9) authenticated NO puede ejecutar el traslado (permission denied)");
    const svc = await session("P", `set role service_role; ${mv(ex, hB, [220, 223])}`);
    check(svc.code === 0 && j(svc.out).ok === true, "(A9) service_role sí puede (y el trigger funciona sin EXECUTE propio)");

    // ── A10. Concurrencia ──
    console.log("  ── concurrencia del traslado ──");
    {   // archivo concurrente de la habitación destino: el traslado retiene FOR SHARE
        const D1 = mkRoom("C1d"), O1 = mkRoom("C1o"); const t = mkRes(U("C1"), O1, 300, 302);
        const X = session("MOVE", `begin; ${mv(t, D1, [305, 307])} select pg_sleep(1.5); commit;`, 0);
        const Y = session("ARCH", `update hostal_rooms set is_archived = true where id = ${D1};`, 400);
        const [x, y] = await Promise.all([X, Y]);
        check(j(x.out).ok === true && y.code === 0 && y.ms > 800 && q(`select is_archived from hostal_rooms where id = ${D1}`) === "t", `(A10a) archivo concurrente del destino: el archivo ESPERA al traslado (${y.ms} ms) y se aplica después; el traslado terminó ok (FOR SHARE recuperado)`);
        const D2 = mkRoom("C1e"), O2 = mkRoom("C1p"); const t2 = mkRes(U("C1b"), O2, 300, 302);
        const Y2 = session("ARCH", `begin; update hostal_rooms set is_archived = true where id = ${D2}; select pg_sleep(1.5); commit;`, 0);
        const X2 = session("MOVE", mv(t2, D2, [305, 307]), 400);
        const [y2, x2] = await Promise.all([Y2, X2]);
        check(y2.code === 0 && j(x2.out).error === "room_archived" && x2.ms > 800 && row(t2).startsWith(`${O2}|`), `(A10a') archivo primero: el traslado espera (${x2.ms} ms) y se rechaza con room_archived, sin escribir`);
    }
    {   // dos operadores, mismo destino y fechas
        let both = 0, none = 0, dl = 0, ov = 0; const N = 12;
        for (let i = 0; i < N; i++) {
            const T = mkRoom(`C2t${i}`), A = mkRoom(`C2a${i}`), B = mkRoom(`C2b${i}`);
            const a = mkRes(U("C2a"), A, 400, 403), b = mkRes(U("C2b"), B, 401, 404);
            const [x, y] = await Promise.all([session("M1", mv(a, T, [410, 413])), session("M2", mv(b, T, [411, 414]))]);
            const okc = [x, y].filter((s) => j(s.out).ok === true).length; if (okc === 2) both++; if (okc === 0) none++; if (deadlock(x, y)) dl++; ov += overlapsIn(T);
        }
        check(both === 0 && none === 0 && dl === 0 && ov === 0, `(A10b) dos operadores trasladan reservas a la misma habitación y fechas (${N} rondas): exactamente uno gana (ambos=${both}, ninguno=${none}), interbloqueos=${dl}, solapamientos=${ov}`);
    }
    {   // traslado vs edición concurrente de la MISMA reserva (orden de bloqueo fila → candado)
        let dl = 0, bad = 0; const N = 12;
        for (let i = 0; i < N; i++) {
            const A = mkRoom(`C3a${i}`), B = mkRoom(`C3b${i}`); const t = mkRes(U("C3"), A, 500, 503);
            const [x, y] = await Promise.all([
                session("MOVE", `begin; ${mv(t, B, [510, 513])} select pg_sleep(0.3); commit;`),
                session("EDIT", `update hostal_reservations set check_in = ${D(520)}, check_out = ${D(523)}, notes = 'edicion' where id = ${t};`, 100)]);
            if (deadlock(x, y)) dl++; if (x.code !== 0 || y.code !== 0) bad++; if (overlapsIn(A) + overlapsIn(B) !== 0) bad++;
        }
        check(dl === 0 && bad === 0, `(A10c) traslado y edición concurrente de la misma reserva (${N} rondas): interbloqueos=${dl}, operaciones fallidas/solapamientos=${bad}`);
    }
}

// ══════ B. LB-37C holds ══════
console.log("\n── B. LB-37C: integridad de holds ──");
{
    const r = mkRoom("B1"); const occ = mkRes(U("B1o"), r, 600, 604); const hold = mkHold(U("B1h"), r, 601, 603, true);
    const x = await session("S", `update hostal_reservations set hold_expires_at = now() + interval '48 hours' where id = ${hold};`);
    check(rejected(x) && overlapsIn(r) === 0 && q(`select hold_expires_at <= now() from hostal_reservations where id = ${hold}`) === "t", "(B1) reactivar un hold vencido modificando SOLO hold_expires_at con una reserva incompatible: RECHAZADO (23P01); el hold sigue vencido; sin solapamientos");
    const x2 = await session("S", `update hostal_reservations set hold_expires_at = null where id = ${hold};`);
    check(rejected(x2) && overlapsIn(r) === 0, "(B1) ídem poniendo hold_expires_at = NULL (un pending sin vencimiento ocupa): rechazado");
    q(`update hostal_reservations set status = 'cancelled' where id = ${occ}`);
    const free = await session("S", `update hostal_reservations set hold_expires_at = now() + interval '48 hours' where id = ${hold};`);
    check(free.code === 0 && q(`select hold_expires_at > now() from hostal_reservations where id = ${hold}`) === "t", "(B2) reactivación SIN conflicto (la otra reserva se canceló): permitida");
    const expire = await session("S", `update hostal_reservations set hold_expires_at = now() - interval '1 minute' where id = ${hold};`);
    check(expire.code === 0, "(B3) expiración legítima (vigente → vencido): permitida");
    const edit = await session("S", `update hostal_reservations set notes = 'x' where id = ${hold};`);
    check(edit.code === 0, "(B3) editar otras columnas de un hold vencido sigue permitido");

    // confirmación con y sin disponibilidad (LB-37B conservado)
    const r2 = mkRoom("B2"); const o2 = mkRes(U("B2o"), r2, 610, 614); const h2 = mkHold(U("B2h"), r2, 611, 613, true);
    const c1 = await session("S", `update hostal_reservations set status = 'confirmed', hold_expires_at = null where id = ${h2};`);
    check(rejected(c1) && overlapsIn(r2) === 0, "(B4) confirmar un hold vencido SIN disponibilidad: rechazado (LB-37B conservado)");
    q(`update hostal_reservations set status = 'cancelled' where id = ${o2}`);
    const c2 = await session("S", `update hostal_reservations set status = 'confirmed', hold_expires_at = null where id = ${h2};`);
    check(c2.code === 0, "(B4) confirmar un hold vencido CON disponibilidad: permitido");
    const r3 = mkRoom("B3"); const o3 = mkRes(U("B3o"), r3, 620, 624);
    const live = mkHold(U("B3h"), r3, 630, 632, false); const ext = await session("S", `update hostal_reservations set hold_expires_at = now() + interval '96 hours' where id = ${live};`);
    check(ext.code === 0, "(B5) hold VIGENTE (ya ocupaba): cambiar su vencimiento no se bloquea (no hay reservas incompatibles posibles)");

    // concurrencia: reactivar un hold vs alta de otra reserva
    let both = 0, none = 0, dl = 0, ov = 0; const N = 12;
    for (let i = 0; i < N; i++) {
        const rr = mkRoom(`B6r${i}`); const h = mkHold(U("B6h"), rr, 700, 703, true);
        const [x, y] = await Promise.all([
            session("HOLD", `update hostal_reservations set hold_expires_at = now() + interval '48 hours' where id = ${h};`),
            session("NEW", `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values ('${U("B6n")}','confirmed','manual',${D(701)},${D(704)},3,2,0,${rr},1,'INTERNAL');`)]);
        const okc = [x, y].filter((s) => s.code === 0).length; if (okc === 2) both++; if (okc === 0) none++; if (deadlock(x, y)) dl++; ov += overlapsIn(rr);
    }
    // si el alta gana primero, el hold ya no puede reactivarse; si el hold gana, el alta es rechazada: nunca ambos
    check(both === 0 && dl === 0 && ov === 0, `(B6) reactivación de hold vs alta concurrente (${N} rondas): nunca ambos (ambos=${both}, ninguno=${none}), interbloqueos=${dl}, solapamientos=${ov}`);

    // excepciones autorizadas (superadmin) siguen registrándose
    const r7 = mkRoom("B7"); mkRes(U("B7o"), r7, 800, 804); const h7 = mkHold(U("B7h"), r7, 801, 803, true);
    const auditN = Number(q("select count(*) from hostal_reservation_overlap_audit"));
    const au = await session("S", `select public.hostal_reservation_write_overlap_authorized(${h7}, jsonb_build_object('hold_expires_at', (now() + interval '48 hours')::text), 'Superadmin Ficticio');`);
    check(au.code === 0 && Number(q("select count(*) from hostal_reservation_overlap_audit")) === auditN + 1 && overlapsIn(r7) === 1, "(B7) excepción AUTORIZADA por superadmin (RPC): se acepta y queda auditada (hostal_reservation_overlap_audit +1)");

    // permisos de la función trigger
    const fn = "public.hostal_guard_reservation_overlap()";
    check(q(`select has_function_privilege('anon','${fn}','execute') or has_function_privilege('authenticated','${fn}','execute') or has_function_privilege('service_role','${fn}','execute') or has_function_privilege('public','${fn}','execute')`) === "f", "(B8) la función trigger ya NO es ejecutable por public/anon/authenticated/service_role");
    const direct = await session("P", `set role anon; select public.hostal_guard_reservation_overlap();`);
    check(direct.code !== 0 && /permission denied/i.test(direct.err), "(B8) anon no puede invocarla directamente (permission denied)");
    const r8 = mkRoom("B8"); mkRes(U("B8o"), r8, 900, 904);
    const asSvc = await session("P", `set role service_role; insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values ('${U("B8n")}','confirmed','manual',${D(901)},${D(903)},2,2,0,${r8},1,'INTERNAL');`);
    check(rejected(asSvc), "(B8) como service_role el trigger SIGUE disparándose y protegiendo, sin EXECUTE propio (el permiso no se exige al disparar)");
    const okSvc = await session("P", `set role service_role; select public.hostal_move_reservation(999999, 1);`);
    check(okSvc.code === 0, "(B8) los RPC autorizados siguen ejecutándose por service_role (hostal_move_reservation)");
}

// ══════ C. Versión de edición ══════
console.log("\n── C. Concurrencia optimista en la edición ──");
{
    const r = mkRoom("V1"); const id = mkRes(U("V1"), r, 1000, 1003);
    const v0 = ver(id); await new Promise((x) => setTimeout(x, 25));
    q(`update hostal_reservations set notes = 'editada' where id = ${id}`);
    const v1 = ver(id);
    check(v1 > v0, "(C1) una edición actualiza updated_at (trigger de versión)");
    await new Promise((x) => setTimeout(x, 25)); q(`update hostal_reservations set notes = 'editada' where id = ${id}`);
    check(ver(id) === v1, "(C1) una actualización que no cambia ningún valor NO cambia la versión");
    q(`update hostal_reservations set status = 'checked_in' where id = ${id}`); check(ver(id) > v1, "(C1) un cambio de estado también actualiza la versión");
    const v2 = ver(id); q(`select hostal_move_reservation(${id}, ${mkRoom("V1b")}, null, null, null, 'n', null, null, null)`); check(ver(id) > v2, "(C1) un traslado también actualiza la versión");

    // CAS atómico
    const id2 = mkRes(U("V2"), mkRoom("V2"), 1010, 1013); const base = ver(id2);
    const ok1 = q(`update hostal_reservations set notes = 'A' where id = ${id2} and updated_at = '${base}'::timestamptz returning id`);
    const ok2 = q(`update hostal_reservations set notes = 'B' where id = ${id2} and updated_at = '${base}'::timestamptz returning id`);
    check(ok1 === String(id2) && ok2 === "" && q(`select notes from hostal_reservations where id = ${id2}`) === "A", "(C2) edición con versión vigente: 1 fila; con versión desactualizada: 0 filas y NO se escribe (la nota 'A' no se pisó)");

    // dos operadores editando simultáneamente
    let both = 0, none = 0, lost = 0, dl = 0; const N = 15;
    for (let i = 0; i < N; i++) {
        const t = mkRes(U("V3"), mkRoom(`V3r${i}`), 1020, 1023); const b = ver(t);
        const [x, y] = await Promise.all([
            session("E1", `begin; update hostal_reservations set notes = 'op1', total_price = 111 where id = ${t} and updated_at = '${b}'::timestamptz returning id; select pg_sleep(0.2); commit;`),
            session("E2", `update hostal_reservations set notes = 'op2', total_price = 222 where id = ${t} and updated_at = '${b}'::timestamptz returning id;`, 60)]);
        const w1 = x.out.includes(String(t)), w2 = y.out.includes(String(t)); if (w1 && w2) both++; if (!w1 && !w2) none++;
        const fin = q(`select notes||'|'||total_price from hostal_reservations where id = ${t}`); if (!(fin === "op1|111" || fin === "op2|222")) lost++; if (deadlock(x, y)) dl++;
    }
    check(both === 0 && none === 0 && lost === 0 && dl === 0, `(C3) dos operadores editan a la vez con la misma versión (${N} rondas): solo UNO escribe (ambos=${both}, ninguno=${none}), sin mezcla de campos (=${lost}), interbloqueos=${dl}`);

    // traslado posterior a la apertura del formulario
    const A = mkRoom("V4a"), B = mkRoom("V4b"); const t = mkRes(U("V4"), A, 1030, 1033, { price: 150000, notes: "orig" }); const opened = ver(t);
    q(`select hostal_move_reservation(${t}, ${B}, null, null, null, 'Traslado por otro operador', ${D(1040)}, ${D(1043)}, null)`);
    const before = row(t);
    const stale = q(`update hostal_reservations set check_in = ${D(1030)}, check_out = ${D(1033)}, notes = 'edicion vieja' where id = ${t} and updated_at = '${opened}'::timestamptz returning id`);
    check(stale === "" && row(t) === before && !q(`select notes from hostal_reservations where id = ${t}`).includes("edicion vieja"), "(C4) formulario abierto ANTES del traslado de otro operador: la edición se rechaza (0 filas) y NO sobrescribe las fechas trasladadas ni las notas");

    // RPC de edición con solapamiento autorizado + versión
    const rr = mkRoom("V5"); const e = mkRes(U("V5"), rr, 1050, 1053); const vb = ver(e);
    q(`update hostal_reservations set notes = 'otro operador' where id = ${e}`);
    const stale2 = await session("S", `select public.hostal_reservation_write_overlap_authorized(${e}, jsonb_build_object('notes','mia'), 'Superadmin Ficticio', '${vb}'::timestamptz);`);
    check(stale2.code !== 0 && /reserva_modificada/.test(stale2.err) && q(`select notes from hostal_reservations where id = ${e}`) === "otro operador", "(C5) RPC autorizada con versión desactualizada: reserva_modificada, sin escribir");
    const okv = await session("S", `select public.hostal_reservation_write_overlap_authorized(${e}, jsonb_build_object('notes','mia'), 'Superadmin Ficticio', '${ver(e)}'::timestamptz);`);
    check(okv.code === 0 && q(`select notes from hostal_reservations where id = ${e}`) === "mia", "(C5) RPC autorizada con versión vigente: escribe");
    const nov = await session("S", `select public.hostal_reservation_write_overlap_authorized(${e}, jsonb_build_object('notes','sin version'), 'Superadmin Ficticio');`);
    check(nov.code === 0 && q(`select notes from hostal_reservations where id = ${e}`) === "sin version", "(C5) RPC autorizada sin versión (3 argumentos): sigue funcionando (compatibilidad)");
    const gone = await session("S", `select public.hostal_reservation_write_overlap_authorized(99999999, jsonb_build_object('notes','x'), 'Superadmin Ficticio', now());`);
    check(gone.code !== 0 && /reserva_inexistente/.test(gone.err), "(C5) reserva inexistente: reserva_inexistente (distinto de reserva_modificada)");
    // la versión no afecta la regla de solapamiento autorizada
    const r6 = mkRoom("V6"); mkRes(U("V6o"), r6, 1060, 1064); const w = mkRes(U("V6w"), mkRoom("V6w"), 1060, 1064); const au0 = Number(q("select count(*) from hostal_reservation_overlap_audit"));
    const exc = await session("S", `select public.hostal_reservation_write_overlap_authorized(${w}, jsonb_build_object('room_id', ${r6}), 'Superadmin Ficticio', '${ver(w)}'::timestamptz);`);
    check(exc.code === 0 && Number(q("select count(*) from hostal_reservation_overlap_audit")) === au0 + 1, "(C5) la excepción de solapamiento autorizada sigue funcionando y auditándose con versión");
    const sigC = "public.hostal_reservation_write_overlap_authorized(bigint,jsonb,text,timestamptz)";
    check(q(`select has_function_privilege('anon','${sigC}','execute') or has_function_privilege('authenticated','${sigC}','execute')`) === "f" && q(`select has_function_privilege('service_role','${sigC}','execute')`) === "t", "(C6) permisos de la RPC autorizada: solo service_role");
    check(q("select has_function_privilege('anon','public.hostal_touch_reservation_version()','execute') or has_function_privilege('service_role','public.hostal_touch_reservation_version()','execute')") === "f", "(C6) la función trigger de versión no es ejecutable por anon/service_role");
}

// ══════ Rollbacks en orden inverso y reinstalación ══════
console.log("\n── Rollbacks (orden inverso C → B → A) y reinstalación ──");
check(q("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()") === "0", "no quedan conexiones de prueba abiertas");
{
    const auditN = q("select count(*) from hostal_reservation_overlap_audit"); const resN = q("select count(*) from hostal_reservations");
    file(rb.C, "rollback C aplicado");
    check(q("select count(*) from pg_proc where proname = 'hostal_touch_reservation_version'") === "0" && q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized' and pronargs = 3") === "1" && q("select count(*) from pg_proc where proname = 'hostal_reservation_write_overlap_authorized' and pronargs = 4") === "0", "rollback C: sin trigger de versión; la RPC vuelve a 3 argumentos");
    file(rb.B, "rollback B aplicado");
    check(q("select count(*) from pg_trigger where tgname = 'hostal_guard_reservation_overlap' and pg_get_triggerdef(oid) like '%hold_expires_at%'") === "0" && q("select has_function_privilege('anon','public.hostal_guard_reservation_overlap()','execute')") === "t", "rollback B: el trigger vuelve a LB-37B (sin hold_expires_at) y los permisos por defecto");
    file(rb.A, "rollback A aplicado");
    check(q("select pronargs from pg_proc where proname = 'hostal_move_reservation'") === "6" && q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "1", "rollback A: hostal_move_reservation vuelve a 6 argumentos (LB-37A)");
    const legacy = await session("M", `select public.hostal_move_reservation(${first(q("select id from hostal_reservations where code like 'A1%' limit 1"))}, ${first(q("select id from hostal_rooms where code = 'A1a'"))}, null, null, null, 'rb');`);
    check(legacy.code === 0 && j(legacy.out).ok !== undefined, "rollback A: la función de 6 argumentos responde");
    check(q("select count(*) from hostal_reservation_overlap_audit") === auditN && q("select count(*) from hostal_reservations") === resN, `los rollbacks CONSERVAN los datos y la auditoría (${auditN} registros, ${resN} reservas)`);
    for (const k of ["C", "B", "A"]) file(rb[k], `el rollback ${k} es idempotente`);
    for (const k of ["A", "B", "C"]) file(mig[k], `reinstalación de la migración ${k} tras el rollback`);
    check(q("select pronargs from pg_proc where proname = 'hostal_move_reservation'") === "9" && q("select count(*) from pg_trigger where tgname = 'hostal_touch_reservation_version'") === "1", "reinstalación: A y C vuelven a estar activas");
}
check(q("select count(*) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()") === "0", "al final no quedan conexiones abiertas");
console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed > 0 || passed < 70 ? 1 : 0);

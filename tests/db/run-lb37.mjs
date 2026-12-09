// LB-37 — integración LB-35 (iCal) + LB-36 (traslados) contra PostgreSQL LOCAL REAL y aislado: traslado atómico, concurrencia real con
// varias sesiones, exportación iCal, bloqueos externos, alcance de la migración y rollback.
//
//   LB_TEST_DB_URL=postgresql://postgres:x@127.0.0.1:54337/lbtest_lb37_a  [LB_PSQL=/ruta/a/psql]  node tests/db/run-lb37.mjs
//
// Salida: 0 = TODO verificado · 1 = alguna comprobación falló · 2 = destino rechazado · 3 = NO EJECUTADO (falta LB_TEST_DB_URL).
// Seguridad: host local y base llamada exactamente lbtest_lb37_<[a-z0-9]{1,16}>; solo se descarta una base existente si lleva la marca de
// «descartable» que esta misma prueba le puso. Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig35 = join(root, "supabase/migrations/20261207120000_lb35_ical_sync.sql");
const mig36 = join(root, "supabase/migrations/20261208120000_lb36_move_reservation.sql");
const rb36 = join(root, "supabase/rollback/20261208120000_lb36_rollback.sql");
// LB_WITH_37A=1: repite TODA la regresión de LB-37 con la migración LB-37A (cierre de H4) instalada encima de LB-36.
const WITH37B = process.env.LB_WITH_37B === "1";   // LB_WITH_37B=1: además LB-37B (implica LB-37A)
const WITH37A = process.env.LB_WITH_37A === "1" || WITH37B;
const mig37b = join(root, "supabase/migrations/20261209130000_lb37b_integrity_residual.sql");
const rb37b = join(root, "supabase/rollback/20261209130000_lb37b_rollback.sql");
const mig37a = join(root, "supabase/migrations/20261209120000_lb37a_manual_reservation_lock.sql");
const rb37a = join(root, "supabase/rollback/20261209120000_lb37a_rollback.sql");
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

function psqlSync(db, args, input) { return spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input }); }
const admin = (sql) => { const r = psqlSync("postgres", ["-At", "-c", sql]); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const q = (sql) => { const r = psqlSync(dbName, ["-At"], sql); if (r.status !== 0) { fail(`consulta falló: ${sql.slice(0, 80)} → ${r.stderr.trim()}`); return ""; } return r.stdout.trim(); };
function file(f, label, { expectChecks = false } = {}) {
    const r = psqlSync(dbName, ["-f", f]);
    const oks = (r.stderr.match(/NOTICE:\s+ok\s+- /g) || []).length;
    const expected = expectChecks ? (readFileSync(f, "utf8").match(/^select pg_temp\.(ok|fails)\(/gm) || []).length : 0;
    passed += oks;
    const bad = r.status !== 0 || (expectChecks && oks !== expected);
    console.log(`${bad ? "✖" : "✔"} ${label}${expectChecks ? `: ${oks}/${expected} comprobaciones` : ""}`);
    if (bad) { failed++; console.error(`    exit=${r.status}\n` + r.stderr.split("\n").filter((l) => !/NOTICE:\s+ok/.test(l)).map((l) => "    " + l).join("\n")); }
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
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}`);

file(join(dir, "00_base.sql"), "base aislada (réplica de producción relevante)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");
file(mig35, "migración LB-35 (iCal) aplicada");

// Alcance de la migración LB-36: ni una tabla, columna, constraint, índice, trigger, política ni función existente cambia.
const NOT_MINE = "not like 'hostal\\_ical\\_%' and p.proname <> 'hostal_move_reservation' and p.proname not like 'lb\\_%'";
const inventory = () => q(`select md5(string_agg(x, '|' order by x)) from (
    select 'trg:'||c.relname||':'||t.tgname as x from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal
    union all select 'fn:'||n.nspname||'.'||p.proname||':'||md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','auth','storage') and p.proname ${NOT_MINE}
    union all select 'pol:'||schemaname||'.'||tablename||':'||policyname from pg_policies
    union all select 'tbl:'||schemaname||'.'||tablename from pg_tables where schemaname in ('public','auth','storage')
    union all select 'col:'||table_name||'.'||column_name||':'||data_type||':'||is_nullable from information_schema.columns where table_schema='public'
    union all select 'con:'||conrelid::regclass::text||':'||conname from pg_constraint where connamespace='public'::regnamespace
    union all select 'idx:'||indexname from pg_indexes where schemaname='public') s`);
const grants = () => q("select md5(string_agg(grantee||privilege_type||table_name, '|' order by grantee,privilege_type,table_name)) from information_schema.role_table_grants where table_schema in ('public','auth')");
const fnDefs = () => q("select md5(string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '|' order by p.proname)) from pg_proc p where p.pronamespace='public'::regnamespace and (p.proname like 'hostal\\_ical\\_%' or p.proname in ('hostal_free_rooms','hostal_public_create_request'))");
const before = { inv: inventory(), grants: grants(), fns: fnDefs() };
const ap = file(mig36, "migración LB-36 (traslado atómico) aplicada (solo en la base aislada)");
check(ap.status === 0, "migración LB-36 aplicada sin errores");
check(inventory() === before.inv, "alcance: NINGÚN trigger, función, política, tabla, columna, constraint ni índice existente cambió (sin restricciones nuevas)");
check(grants() === before.grants, "alcance: privilegios de las tablas existentes sin cambios");
check(fnDefs() === before.fns, "alcance: hostal_free_rooms, hostal_public_create_request y las 5 funciones de LB-35 quedan idénticas");
check(q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "1", "alcance: la única función nueva es hostal_move_reservation");
file(mig36, "la migración LB-36 es idempotente: segunda ejecución");
check(inventory() === before.inv, "idempotencia: el inventario global sigue idéntico");

if (WITH37A) file(mig37a, "migración LB-37A (cierre de H4) aplicada encima de LB-36");
if (WITH37B) file(mig37b, "migración LB-37B (integridad residual) aplicada encima de LB-37A");
file(join(dir, "80_lb37_move.sql"), "traslado atómico + compatibilidad con reservas manuales, solicitudes web, bloqueos iCal y exportación", { expectChecks: true });

// ── Concurrencia REAL (varias sesiones psql) ──
// Preparación: una sola habitación «cuadruple» disponible (T) para que la solicitud web pública caiga en ella; la 5 se archiva.
q("update hostal_rooms set is_archived = true where code = '301'");
const T = Number(q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('T1','Hab Destino','cuadruple','disponible',4,1,70) returning id;").split("\n")[0]);
const S1 = Number(q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('S1','Hab Origen 1','doble','disponible',2,1,71) returning id;").split("\n")[0]);
const S2 = Number(q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('S2','Hab Origen 2','doble','disponible',2,1,72) returning id;").split("\n")[0]);
const D = (k) => `(((now() at time zone 'America/Punta_Arenas')::date) + ${k})`;
const mkRes = (code, room, a, b) => Number(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name) values ('${code}','confirmed','manual',${D(a)},${D(b)},${b - a},2,0,${room},100000,'INTERNAL','Huesped ${code}') returning id;`).split("\n")[0]);
const move = (id, to, room) => `select public.hostal_move_reservation(${id}, ${to}, ${room}, null, null, 'Traslado de prueba');`;
const web = (a, b, tag) => `select * from public.hostal_public_create_request(${D(a)}, ${D(b)}, 'cuadruple', 2, 0, 'Ficticio ${tag}', '${tag}@example.invalid', '000', 'prueba concurrencia');`;
const occupantsOn = (room, a, b) => Number(q(`select count(*) from hostal_reservations where room_id = ${room} and status not in ('cancelled','cancelada','rechazada','checked_out','salida') and check_in < ${D(b)} and ${D(a)} < check_out`));
const overlapsIn = (room) => Number(q(`select count(*) from hostal_reservations a join hostal_reservations b on a.room_id = b.room_id and a.id < b.id where a.room_id = ${room} and a.status not in ('cancelled','cancelada','rechazada','checked_out','salida') and b.status not in ('cancelled','cancelada','rechazada','checked_out','salida') and a.check_in < b.check_out and b.check_in < a.check_out`));
const newRoom = (code) => Number(q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('${code}','Hab ${code}','doble','disponible',2,1,80) returning id;`).split("\n")[0]);
const j = (s) => { try { return JSON.parse(s.split("\n").filter(Boolean).pop() || "{}"); } catch { return {}; } };

{ // (a1) solicitud web en curso (candado tomado) → el traslado espera y ve la ocupación
    const r = mkRes("CA1", S1, 500, 503);
    const [w, m] = await Promise.all([
        session("WEB", `begin; ${web(500, 503, "a1")} select pg_sleep(2); commit;`, 0),
        session("MOVE", move(r, T, S1), 700),
    ]);
    const jr = j(m.out);
    check(w.code === 0 && m.code === 0 && m.ms >= 1000, `(a1) traslado vs solicitud web: el traslado esperó a la solicitud en curso (${m.ms} ms)`);
    check(jr.ok === false && jr.error === "habitacion_ocupada" && q(`select room_id from hostal_reservations where id = ${r}`) === String(S1), "(a1) tras esperar, ve la ocupación de la solicitud web: rechazado y la reserva sigue en su habitación");
    check(occupantsOn(T, 500, 503) === 1, "(a1) la habitación destino tiene exactamente 1 ocupante");
}
{ // (a2) traslado en curso → la solicitud web espera y NO obtiene la habitación
    const r = mkRes("CA2", S1, 510, 513);
    const [m, w] = await Promise.all([
        session("MOVE", `begin; ${move(r, T, S1)} select pg_sleep(2); commit;`, 0),
        session("WEB", web(510, 513, "a2"), 700),
    ]);
    check(m.code === 0 && j(m.out).ok === true, "(a2) el traslado se confirma");
    check(w.code !== 0 && /NO_DISPONIBLE/.test(w.err) && w.ms >= 1000, `(a2) solicitud web simultánea: esperó (${w.ms} ms) y recibe NO_DISPONIBLE, sin crear reserva`);
    check(occupantsOn(T, 510, 513) === 1 && overlapsIn(T) === 0, "(a2) sin doble ocupación: 1 ocupante y 0 solapamientos en la habitación destino");
}
{ // (b1) importación iCal en curso → el traslado espera y ve el bloqueo
    const cal = q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${T}, 'booking', true, 'https://ical.example.invalid/conc-t') returning id;`).split("\n")[0];
    const feed = (uid, a, b) => `jsonb_build_array(jsonb_build_object('uid','${uid}','start_date',${D(a)},'end_date',${D(b)}))`;
    const r = mkRes("CB1", S1, 520, 523);
    const [s, m] = await Promise.all([
        session("SYNC", `begin; select hostal_ical_apply_feed('${cal}', ${feed("c-b1", 520, 523)}, 'cron'); select pg_sleep(2); commit;`, 0),
        session("MOVE", move(r, T, S1), 700),
    ]);
    check(s.code === 0 && m.code === 0 && m.ms >= 1000 && j(m.out).error === "habitacion_ocupada", `(b1) traslado vs importación iCal: esperó (${m.ms} ms) y el bloqueo importado lo rechaza`);
    check(q(`select room_id from hostal_reservations where id = ${r}`) === String(S1), "(b1) la reserva sigue en su habitación");
    // (b2) traslado en curso → la importación iCal espera, entra el bloqueo (un canal externo no se puede rechazar) y el cruce queda REGISTRADO
    const r2 = mkRes("CB2", S2, 530, 533);
    const [m2, s2] = await Promise.all([
        session("MOVE", `begin; ${move(r2, T, S2)} select pg_sleep(2); commit;`, 0),
        session("SYNC", `select hostal_ical_apply_feed('${cal}', ${feed("c-b2", 530, 533)}, 'cron');`, 700),
    ]);
    check(m2.code === 0 && j(m2.out).ok === true && s2.code === 0 && s2.ms >= 1000, `(b2) importación iCal vs traslado: la importación esperó (${s2.ms} ms)`);
    check(Number(q(`select count(*) from hostal_ical_conflicts() where room_id = ${T} and other_reservation_id = ${r2}`)) === 1, "(b2) el cruce (el canal externo no se puede rechazar) queda detectado en hostal_ical_conflicts: visible al personal, no silencioso");
}
{ // (c) dos traslados de reservas distintas al mismo destino y fechas, a la vez
    const TC = newRoom("TC");
    const r1 = mkRes("CC1", S1, 540, 543), r2 = mkRes("CC2", S2, 541, 544);
    const [x, y] = await Promise.all([session("M1", `begin; ${move(r1, TC, S1)} select pg_sleep(1.5); commit;`, 0), session("M2", move(r2, TC, S2), 500)]);
    const ok1 = j(x.out).ok === true, e2 = j(y.out);
    check(ok1 && e2.ok === false && e2.error === "habitacion_ocupada" && y.ms >= 800, "(c) dos traslados simultáneos al mismo destino y fechas: gana uno, el otro recibe habitacion_ocupada");
    check(overlapsIn(TC) === 0 && occupantsOn(TC, 540, 544) === 1, "(c) sin solapamientos en el destino");
    // (d) la misma reserva hacia dos habitaciones
    const r3 = mkRes("CD1", S1, 550, 553);
    const T2 = newRoom("T2"), T1 = newRoom("T1d");
    const [p, p2] = await Promise.all([session("A", `begin; ${move(r3, T1, S1)} select pg_sleep(1.5); commit;`, 0), session("B", move(r3, T2, S1), 500)]);
    check(j(p.out).ok === true && j(p2.out).error === "reserva_modificada" && q(`select room_id from hostal_reservations where id = ${r3}`) === String(T1), "(d) la misma reserva hacia dos habitaciones a la vez: gana el primero; el segundo recibe reserva_modificada y no pisa");
}
{ // (f) tormenta real: 8 traslados + 4 solicitudes web simultáneos sobre la misma habitación y fechas, SIN esperas artificiales
    const T3 = Number(q("insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('T3','Hab Tormenta','cuadruple','disponible',4,1,60) returning id;").split("\n")[0]);
    q(`update hostal_rooms set is_archived = true where id = ${T}`);
    const srcRooms = []; for (let i = 0; i < 8; i++) srcRooms.push(newRoom(`CS${i}`));   // una habitación de origen por reserva (una misma habitación no puede tener 8 reservas simultáneas)
    const movers = []; for (let i = 0; i < 8; i++) movers.push(mkRes(`CF${i}`, srcRooms[i], 600, 603));
    const jobs = [...movers.map((id, i) => session(`M${i}`, move(id, T3, srcRooms[i]))), ...[0, 1, 2, 3].map((i) => session(`W${i}`, web(600, 603, `f${i}`)))];
    const res = await Promise.all(jobs);
    const won = res.filter((x) => x.name.startsWith("M") && j(x.out).ok === true).length;
    const webOk = res.filter((x) => x.name.startsWith("W") && x.code === 0).length;
    check(won + webOk === 1, `(f) 12 operaciones simultáneas sobre la misma habitación y fechas: exactamente 1 ocupa (traslados ok=${won}, solicitudes ok=${webOk})`);
    check(occupantsOn(T3, 600, 603) === 1 && overlapsIn(T3) === 0, "(f) la habitación queda con 1 ocupante y 0 solapamientos");
    check(res.filter((x) => x.name.startsWith("M") && j(x.out).ok === false).every((x) => j(x.out).error === "habitacion_ocupada"), "(f) todos los traslados perdedores recibieron habitacion_ocupada");
}
{ // (e) LÍMITE CONOCIDO: una alta/edición manual del personal escribe sin tomar el candado → no se serializa con el traslado.
    const E1 = newRoom("E1"), E2 = newRoom("E2");
    const r = mkRes("CE1", E1, 700, 703);
    const [m, s] = await Promise.all([
        session("MOVE", `begin; ${move(r, E2, E1)} select pg_sleep(1.5); commit;`, 0),
        session("STAFF", `insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values ('CE2','confirmed','manual',${D(700)},${D(703)},3,2,0,${E2},1,'INTERNAL');`, 500),
    ]);
    if (WITH37A) check(m.code === 0 && s.code !== 0 && /habitacion_ocupada/.test(s.err) && s.ms >= 800 && overlapsIn(E2) === 0, "(e) H4 CERRADA (LB-37A): el alta manual del personal espera el candado, se rechaza y no se cruza con el traslado");
    else check(m.code === 0 && s.code === 0 && s.ms < 1000 && overlapsIn(E2) === 1, "(e) RESIDUAL DOCUMENTADO: el alta manual del personal NO espera el candado y puede cruzarse con un traslado simultáneo (la aplicación valida antes; ver docs/lb-37)");
}

// ── Integración del código REAL del servidor (moveService + sync + parser) contra la base con ambas migraciones ──
const integ = join(dir, "lb37-integration.ts");
const ir = spawnSync(process.execPath, ["--import", "tsx", integ], { cwd: root, encoding: "utf8", env: { ...process.env, LB_TEST_DB_URL: raw, LB_PSQL: psql, LB_ICAL_SYNC: "1" } });
const iOks = (ir.stdout.match(/^\s+ok\s+- /gm) || []).length;
passed += iOks;
console.log(`${ir.status === 0 ? "✔" : "✖"} integración del servidor (moveService + sync.ts + parser): ${iOks} comprobaciones`);
if (ir.status !== 0) { failed++; console.error(ir.stdout.split("\n").filter((l) => !/^\s+ok\s+- /.test(l)).join("\n") + "\n" + ir.stderr); }

// ── Rollback de LB-36 ──
const nMoved = Number(q("select count(*) from hostal_reservations where notes like '%Traslado de habitación%'"));
if (WITH37B) file(rb37b, "rollback LB-37B aplicado (restaura LB-35 apply_feed y LB-37A)");
if (WITH37B) q("drop table if exists hostal_reservation_overlap_audit");   // el rollback conserva la auditoría a propósito; aquí está vacía y se quita para comparar el inventario
if (WITH37A) file(rb37a, "rollback LB-37A aplicado (restaura el traslado de LB-36 y quita el trigger)");
file(rb36, "rollback LB-36 aplicado");
check(q("select count(*) from pg_proc where proname = 'hostal_move_reservation'") === "0", "rollback LB-36: la función desaparece");
check(Number(q("select count(*) from hostal_reservations where notes like '%Traslado de habitación%'")) === nMoved && nMoved > 0, `rollback LB-36: no borra datos (las ${nMoved} notas de traslado se conservan)`);
check(inventory() === before.inv && grants() === before.grants && fnDefs() === before.fns, "rollback LB-36: inventario, privilegios y funciones de LB-35 idénticos al estado previo");
check(q("select count(*) from pg_proc where proname like 'hostal\\_ical\\_%'") === "5", "rollback LB-36: LB-35 queda intacto (5 funciones)");
file(rb36, "el rollback LB-36 es idempotente");
file(mig36, "LB-36 se puede reinstalar tras el rollback");

console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
if (failed > 0 || passed < 60) { if (!failed) console.error(`ESPERABA ≥ 60 comprobaciones y hubo ${passed}`); process.exit(1); }
process.exit(0);

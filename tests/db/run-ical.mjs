// LB-35 — pruebas en BASE AISLADA de la migración iCal (PROPUESTA, no aplicada a Supabase) y de la sincronización real del servidor.
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54335/lbtest_ical_a  [LB_PSQL=/ruta/a/psql]  node tests/db/run-ical.mjs
//
// Códigos de salida: 0 = TODO verificado · 1 = alguna comprobación falló · 2 = destino rechazado · 3 = NO EJECUTADO (falta LB_TEST_DB_URL).
// Una prueba omitida NUNCA cuenta como aprobada. Seguridad: host local y base llamada exactamente lbtest_ical_<[a-z0-9]{1,16}>;
// solo se descarta una base existente si lleva el comentario de «descartable» que esta misma prueba le puso. Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig = join(root, "supabase/migrations/20261207120000_lb35_ical_sync.sql");
const rb = join(root, "supabase/rollback/20261207120000_lb35_rollback.sql");
const psql = process.env.LB_PSQL || "psql";
const raw = process.env.LB_TEST_DB_URL;
if (!raw) { console.error("NO EJECUTADO: define LB_TEST_DB_URL (PostgreSQL local aislado). Una prueba omitida no es una prueba aprobada."); process.exit(3); }
const url = new URL(raw);
const dbName = url.pathname.replace(/^\//, "");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || !/^lbtest_ical_[a-z0-9]{1,16}$/.test(dbName)) {
    console.error(`ABORTADO: la URL debe ser local y la base debe llamarse lbtest_ical_<a-z0-9, 1-16>. Recibido host=${url.hostname} db=${dbName}`);
    process.exit(2);
}
const MARK = "LB_DISPOSABLE_ICAL_DO_NOT_USE_FOR_DATA";
process.env.PGOPTIONS = "-c lc_messages=C";
process.env.PGCLIENTENCODING = "UTF8";
const conn = (db) => { const u = new URL(raw); u.pathname = "/" + db; return u.toString(); };
let passed = 0, failed = 0;
const fail = (msg) => { failed++; console.error(`  ✖ FALLÓ - ${msg}`); };
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else fail(msg); };

function psqlSync(db, args, input) {
    return spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input });
}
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
        const t0 = Date.now(); const p = spawn(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn(dbName)]); let out = "", err = "";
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
admin(`create database "${dbName}"`); admin(`comment on database "${dbName}" is '${MARK}'`);
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}`);

file(join(dir, "00_base.sql"), "base aislada (réplica de producción relevante)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");

// Estado previo para comprobar el alcance exclusivo de la migración
const inventory = () => q(`select md5(string_agg(x, '|' order by x)) from (
    select 'trg:'||c.relname||':'||t.tgname as x from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal
    union all select 'fn:'||n.nspname||'.'||p.proname||':'||md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','auth','storage') and p.proname not like 'hostal\\_ical\\_%' and p.proname not like 'lb\\_%'
    union all select 'pol:'||schemaname||'.'||tablename||':'||policyname from pg_policies
    union all select 'tbl:'||schemaname||'.'||tablename from pg_tables where schemaname in ('public','auth','storage') and tablename not like 'hostal\\_ical\\_%'
    union all select 'col:'||table_name||'.'||column_name||':'||data_type||':'||is_nullable from information_schema.columns where table_schema='public' and table_name not like 'hostal\\_ical\\_%'
    union all select 'con:'||conrelid::regclass::text||':'||conname from pg_constraint where connamespace='public'::regnamespace and conrelid::regclass::text not like '%hostal\\_ical\\_%' and confrelid::regclass::text not like '%hostal\\_ical\\_%'
    union all select 'idx:'||indexname from pg_indexes where schemaname='public' and tablename not like 'hostal\\_ical\\_%') s`);
const grants = () => q("select md5(string_agg(grantee||privilege_type||table_name, '|' order by grantee,privilege_type,table_name)) from information_schema.role_table_grants where table_schema in ('public','auth') and table_name not like 'hostal\\_ical\\_%'");
const freeRoomsDef = () => q("select md5(pg_get_functiondef('public.hostal_free_rooms(date,date)'::regprocedure))");
const before = { inv: inventory(), grants: grants(), free: freeRoomsDef(), resCols: q("select count(*) from information_schema.columns where table_name='hostal_reservations'") };

const ap = file(mig, "migración LB-35 aplicada (solo en la base aislada)");
check(ap.status === 0, "migración aplicada sin errores");
check(inventory() === before.inv, "alcance: NINGÚN trigger, función, política, tabla, columna, constraint ni índice existente cambió");
check(grants() === before.grants, "alcance: privilegios de las tablas existentes sin cambios");
check(freeRoomsDef() === before.free, "alcance: hostal_free_rooms NO fue redefinida (la disponibilidad existente se integra sin tocarla)");
check(q("select count(*) from information_schema.columns where table_name='hostal_reservations'") === before.resCols, "alcance: hostal_reservations conserva exactamente sus columnas");
check(q("select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_schema='public' and table_name like 'hostal\\_ical\\_%'") === "hostal_ical_calendars,hostal_ical_events,hostal_ical_sync_log", "alcance: las únicas tablas nuevas son las 3 hostal_ical_*");
check(q("select count(*) from pg_proc where proname like 'hostal\\_ical\\_%' and pronamespace='public'::regnamespace") === "5", "alcance: solo 5 funciones nuevas (hostal_ical_*)");
check(q("select count(*) from pg_trigger where not tgisinternal and tgrelid::regclass::text like 'hostal\\_ical\\_%'") === "0", "alcance: sin triggers");
file(mig, "la migración es idempotente: segunda ejecución");
check(inventory() === before.inv, "idempotencia: el inventario global sigue idéntico");

file(join(dir, "70_ical.sql"), "sincronización: altas, cambios, cancelaciones, duplicados, conflictos, exportación, privilegios", { expectChecks: true });

// ── Concurrencia real (dos sesiones psql) ──
const calId = q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (4, 'booking', true, 'https://ical.booking.com/v1/export?t=conc') returning id;`).split("\n")[0];
const evJson = (uid, s, e) => `jsonb_build_array(jsonb_build_object('uid','${uid}','start_date',(current_date + ${s}),'end_date',(current_date + ${e})))`;
{
    // (a) la sincronización espera a una solicitud web en curso (mismo candado que hostal_public_create_request)
    const [web, sync] = await Promise.all([
        session("WEB", `begin; select pg_advisory_xact_lock(hashtext('hostal_public_booking')); select pg_sleep(2); commit;`, 0),
        session("SYNC", `select hostal_ical_apply_feed('${calId}', ${evJson("conc-1", 300, 302)}, 'cron');`, 600),
    ]);
    check(web.code === 0 && sync.code === 0 && sync.ms >= 1000, `concurrencia (a): la sincronización esperó a la solicitud web en curso (${sync.ms} ms) y terminó bien`);
    check(q(`select count(*) from hostal_ical_events where calendar_id='${calId}' and uid='conc-1'`) === "1", "concurrencia (a): el evento se importó una sola vez");
}
{
    // (b) dos sincronizaciones simultáneas del mismo calendario con el mismo evento nuevo: sin duplicados ni errores
    const feed = evJson("conc-2", 310, 312);
    const [s1, s2] = await Promise.all([
        session("S1", `begin; select hostal_ical_apply_feed('${calId}', ${feed}); select pg_sleep(2); commit;`, 0),
        session("S2", `select hostal_ical_apply_feed('${calId}', ${feed}, 'cron');`, 500),
    ]);
    const j2 = JSON.parse(s2.out.split("\n").pop() || "{}");
    check(s1.code === 0 && s2.code === 0 && !/ERROR/.test(s1.err + s2.err), "concurrencia (b): dos sincronizaciones simultáneas del mismo calendario terminan sin error");
    check(q(`select count(*) from hostal_ical_events where calendar_id='${calId}' and uid='conc-2'`) === "1" && q(`select count(*) from hostal_reservations r join hostal_ical_events e on e.reservation_id=r.id where e.calendar_id='${calId}' and e.uid='conc-2'`) === "1", "concurrencia (b): una sola reserva por evento (sin duplicados)");
    check(j2.inserted === 0 && j2.unchanged === 1, "concurrencia (b): la segunda sesión vio lo confirmado por la primera (0 altas, 1 sin cambios)");
    check(s2.ms >= 1000, `concurrencia (b): la segunda esperó el candado (${s2.ms} ms)`);
}
{
    // (c) una sincronización que falla a mitad (feed inválido) no deja residuos aunque otra sesión escriba a la vez
    const before2 = q("select count(*) from hostal_reservations");
    const bad = await session("BAD", `select hostal_ical_apply_feed('${calId}', jsonb_build_array(jsonb_build_object('uid','m-1','start_date',current_date+400,'end_date',current_date+402), jsonb_build_object('uid','m-2','start_date',current_date+405,'end_date',current_date+405)));`);
    check(bad.code !== 0 && /fechas inválidas/.test(bad.err) && q("select count(*) from hostal_reservations") === before2, "concurrencia (c): un feed inválido aborta sin dejar ninguna fila");
}

// ── Integración del servidor real (sync.ts, parser, repositorio) contra la base aislada ──
const integ = join(dir, "ical-integration.ts");
const ir = spawnSync(process.execPath, ["--import", "tsx", integ], { cwd: root, encoding: "utf8", env: { ...process.env, LB_TEST_DB_URL: raw, LB_PSQL: psql, LB_ICAL_SYNC: "1" } });
const iOks = (ir.stdout.match(/^\s+ok\s+- /gm) || []).length;
passed += iOks;
console.log(`${ir.status === 0 ? "✔" : "✖"} integración del servidor (sync.ts + parser + repositorio): ${iOks} comprobaciones`);
if (ir.status !== 0) { failed++; console.error(ir.stdout.split("\n").filter((l) => !/^\s+ok\s+- /.test(l)).join("\n") + "\n" + ir.stderr); }

// ── Rollback ──
const nImported = Number(q("select count(*) from hostal_reservations where source like 'ical:%'"));
const rr = file(rb, "rollback aplicado");
check(/bloqueo\(s\) importado\(s\) quedan vigentes/.test(rr.stderr), "rollback: avisa de los bloqueos importados que quedan vigentes");
check(q("select count(*) from pg_proc where proname like 'hostal\\_ical\\_%'") === "0" && q("select count(*) from information_schema.tables where table_name like 'hostal\\_ical\\_%'") === "0", "rollback limpio: sin funciones ni tablas hostal_ical_*");
check(Number(q("select count(*) from hostal_reservations where source like 'ical:%'")) === nImported && nImported > 0, `rollback: las ${nImported} reservas importadas NO se borran (no destructivo)`);
check(inventory() === before.inv && grants() === before.grants && freeRoomsDef() === before.free, "rollback: el inventario global, los privilegios y hostal_free_rooms quedan idénticos al inicial");
file(rb, "el rollback es idempotente: segunda ejecución");
file(mig, "la migración se puede reinstalar tras el rollback");
check(q("select count(*) from hostal_ical_calendars") === "0", "reinstalación: tablas nuevas y vacías");

console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
if (failed > 0 || passed < 100) { if (!failed) console.error(`ESPERABA ≥ 100 comprobaciones y hubo ${passed}`); process.exit(1); }
process.exit(0);

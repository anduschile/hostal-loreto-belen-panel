// SEG-05 / H-06 — pruebas en BASE AISLADA del trigger «último superadministrador» (migración PROPUESTA, no aplicada a Supabase).
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54331/lbtest_seg05_a  [LB_PSQL=/ruta/a/psql]  node tests/db/run-seg05.mjs
//
// Códigos de salida: 0 = TODO verificado · 1 = alguna comprobación falló / error inesperado · 2 = destino rechazado
// · 3 = NO EJECUTADO (falta LB_TEST_DB_URL): una prueba omitida NUNCA cuenta como aprobada.
// Seguridad: host local y base llamada exactamente lbtest_seg05_<[a-z0-9]{1,16}>. Solo se descarta una base existente si
// lleva el comentario de «descartable» que esta misma prueba le puso al crearla. Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig = join(root, "supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql");
const rb = join(root, "supabase/rollback/20261205120000_seg05_h06_rollback.sql");
const psql = process.env.LB_PSQL || "psql";
const raw = process.env.LB_TEST_DB_URL;
if (!raw) { console.error("NO EJECUTADO: define LB_TEST_DB_URL (PostgreSQL local aislado). Una prueba omitida no es una prueba aprobada."); process.exit(3); }
const url = new URL(raw);
const dbName = url.pathname.replace(/^\//, "");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || !/^lbtest_seg05_[a-z0-9]{1,16}$/.test(dbName)) {
    console.error(`ABORTADO: la URL debe ser local y la base debe llamarse lbtest_seg05_<a-z0-9, 1-16>. Recibido host=${url.hostname} db=${dbName}`);
    process.exit(2);
}
const MARK = "LB_DISPOSABLE_SEG05_DO_NOT_USE_FOR_DATA";
process.env.PGOPTIONS = "-c lc_messages=C"; // mensajes en inglés: el recuento de NOTICE no depende de la configuración regional
const conn = (db) => { const u = new URL(raw); u.pathname = "/" + db; return u.toString(); };
let passed = 0, failed = 0;
const fail = (msg) => { failed++; console.error(`  ✖ FALLÓ - ${msg}`); };
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else fail(msg); };

function psqlSync(db, args, input) {
    return spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input });
}
const admin = (sql) => { const r = psqlSync("postgres", ["-At", "-c", sql]); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const q = (sql) => { const r = psqlSync(dbName, ["-At", "-c", sql]); if (r.status !== 0) { fail(`consulta falló: ${sql.slice(0, 80)} → ${r.stderr.trim()}`); return ""; } return r.stdout.trim(); };
/** Ejecuta un .sql; CUALQUIER código de salida ≠ 0 es un fallo. Si es de pruebas, exige que se cumplan todas las comprobaciones esperadas. */
function file(f, label, { expectChecks = false } = {}) {
    const r = psqlSync(dbName, ["-f", f]);
    const oks = (r.stderr.match(/NOTICE:\s+ok\s+- /g) || []).length;
    const expected = expectChecks ? (readFileSync(f, "utf8").match(/^select pg_temp\.(ok|fails|run_as_auth)\(/gm) || []).length : 0;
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
const errorsOf = (s) => (s.err.match(/^ERROR:.*$/gm) || []);

// ── base descartable: se crea con marca; solo se descarta una base que ya lleve esa marca ──
const exists = admin(`select count(*) from pg_database where datname = '${dbName}'`) === "1";
if (exists) {
    const mark = admin(`select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname = '${dbName}'`);
    if (mark !== MARK) { console.error(`ABORTADO: la base ${dbName} existe y no lleva la marca de base descartable de esta prueba; no se toca.`); process.exit(2); }
    admin(`drop database "${dbName}" with (force)`);
}
admin(`create database "${dbName}"`); admin(`comment on database "${dbName}" is '${MARK}'`);
console.log(`PostgreSQL: ${q("select split_part(version(),' ',2)")}`);

const supers = () => Number(q("select count(*) from hostal_users where role='superadmin' and is_active"));
const TRG = "hostal_users_guard_last_superadmin";
const reset = (n = 2) => q(`alter table hostal_users disable trigger user; delete from hostal_users; insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id)
  select g,'Ficticio '||g,'s'||g||'@prueba.invalid','superadmin',true,('00000000-0000-4000-8000-0000000000'||lpad(g::text,2,'0'))::uuid from generate_series(1,${n}) g; alter table hostal_users enable trigger user;`);

file(join(dir, "00_base.sql"), "base aislada (hostal_users como en producción)");
file(join(dir, "01_privilegios_supabase.sql"), "default grants de Supabase replicados");
// Identidades de Auth ficticias (otras aplicaciones): la migración no debe tocarlas
q(`create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, banned_until timestamptz);
   insert into auth.users values ('90000000-0000-4000-8000-000000000001','hostal.solo@prueba.invalid','{"app":"hostal"}',null),('90000000-0000-4000-8000-000000000002','otra.solo@prueba.invalid','{"app":"otra"}',null),('90000000-0000-4000-8000-000000000003','compartido@prueba.invalid','{"app":"ambas"}',null),('90000000-0000-4000-8000-000000000004','sin.hostal@prueba.invalid','{}',null)`);
const authHash = () => q("select md5(string_agg(t::text, '|' order by id)) from auth.users t");
const inventory = () => q(`select md5(string_agg(x, '|' order by x)) from (
    select 'trg:'||c.relname||':'||t.tgname as x from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and t.tgname not like 'hostal\\_users\\_guard%'
    union all select 'fn:'||n.nspname||'.'||p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','auth','storage') and p.proname not like 'hostal\\_guard\\_%'
    union all select 'pol:'||schemaname||'.'||tablename||':'||policyname from pg_policies
    union all select 'tbl:'||schemaname||'.'||tablename from pg_tables where schemaname in ('public','auth','storage')) s`);
const before = { auth: authHash(), inv: inventory(), users: q("select count(*) from hostal_users"), grants: q("select md5(string_agg(grantee||privilege_type||table_name, '|' order by grantee,privilege_type,table_name)) from information_schema.role_table_grants where table_schema in ('public','auth')") };

// Precondición: sin superadmin activo la migración se niega y no cambia nada
q(`delete from hostal_users; insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values (1,'Solo Rec','r@prueba.invalid','recepcion',true,'00000000-0000-4000-8000-000000000001')`);
const pre = psqlSync(dbName, ["-f", mig]);
check(pre.status !== 0 && /precondición no cumplida/.test(pre.stderr), "precondición: sin superadmin activo la migración se niega");
check(q("select count(*) from pg_trigger where tgname like 'hostal_users_guard%'") === "0", "precondición: no quedó ningún trigger instalado");
reset(2);
const ap = file(mig, "migración SEG-05 aplicada (solo en la base aislada)");
check(ap.status === 0, "migración aplicada sin errores");
// Alcance exclusivo
check(authHash() === before.auth, "alcance: auth.users (4 identidades ficticias de otras apps) idéntico byte a byte");
check(inventory() === before.inv, "alcance: ningún otro trigger, función, política ni tabla cambió (public/auth/storage)");
check(q("select string_agg(c.relname||'.'||t.tgname, ',' order by t.tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid where t.tgname like 'hostal_users_guard%'") === "hostal_users.hostal_users_guard_last_superadmin,hostal_users.hostal_users_guard_truncate", "alcance: los únicos triggers nuevos son 2, ambos sobre hostal_users");
check(q("select count(*) from pg_proc where proname like 'hostal_guard_%'") === "2", "alcance: solo 2 funciones nuevas (hostal_guard_*)");
check(q("select md5(string_agg(grantee||privilege_type||table_name, '|' order by grantee,privilege_type,table_name)) from information_schema.role_table_grants where table_schema in ('public','auth')") === before.grants, "alcance: privilegios de tablas sin cambios");
check(q("select count(*) from hostal_users") === "2", "alcance: datos de hostal_users sin cambios");
check(q("select count(*) from pg_proc p where p.proname like 'hostal_guard_%' and p.prosecdef and p.proconfig::text like '%search_path=pg_catalog, public%'") === "2", "las 2 funciones son SECURITY DEFINER con search_path fijo");
check(q("select (not has_function_privilege('anon',p.oid,'execute') and not has_function_privilege('authenticated',p.oid,'execute'))::text from pg_proc p where p.proname='hostal_guard_last_superadmin'") === "true", "privilegios efectivos (default grants de Supabase): anon/authenticated sin EXECUTE");
file(join(dir, "62_seg05_ultimo_superadmin.sql"), "trigger: casos secuenciales, masivos, RLS y privilegios", { expectChecks: true });
file(mig, "la migración es idempotente: segunda ejecución");

// ── INSTALACIÓN CONCURRENTE (dos sesiones): la migración bloquea las escrituras antes de comprobar la precondición ──
const migSql = readFileSync(mig, "utf8");
const trgCount = () => q("select count(*) from pg_trigger where tgname like 'hostal_users_guard%'");
const uninstall = () => { const r = psqlSync(dbName, ["-f", rb]); if (r.status !== 0) fail("rollback previo a la prueba de instalación falló: " + r.stderr); };
// (a) un escritor retira al ÚNICO superadmin y aún no confirma; la migración debe ESPERAR y, al confirmar, ver 0 → abortar sin cambios
uninstall(); reset(1);
{
    const [w, m] = await Promise.all([session("W", `begin; update hostal_users set role='recepcion' where id=1; select pg_sleep(2); commit;`, 0), session("M", migSql, 600)]);
    check(m.code !== 0 && /precondición no cumplida/.test(m.err), "instalación concurrente (a): el escritor ya confirmado deja 0 superadmins → la migración aborta por la precondición (no se cuela entre comprobación e instalación)");
    check(trgCount() === "0" && supers() === 0 && w.code === 0, "instalación concurrente (a): no quedó ningún trigger y el escritor se confirmó sin errores");
    check(m.ms >= 1000, `instalación concurrente (a): la migración esperó al escritor (${m.ms} ms)`);
}
// (b) contención más larga que lock_timeout (5 s): aborta sin cambios
uninstall(); reset(2);
{
    const [w, m] = await Promise.all([session("W", `begin; update hostal_users set full_name='Contención' where id=2; select pg_sleep(7); commit;`, 0), session("M", migSql, 500)]);
    check(m.code !== 0 && /lock timeout|canceling statement due to lock timeout/i.test(m.err), "instalación concurrente (b): con contención > lock_timeout la migración aborta (lock timeout)");
    check(trgCount() === "0" && q("select count(*) from pg_proc where proname like 'hostal_guard_%'") === "0", "instalación concurrente (b): abortó sin dejar triggers ni funciones");
    check(m.ms < 6500 && w.code === 0, `instalación concurrente (b): abortó a los ~5 s (${m.ms} ms) y el escritor no se vio afectado`);
}
// (c) un escritor llega MIENTRAS la migración retiene el bloqueo: espera y, al instalarse el trigger, queda sujeto a él
uninstall(); reset(1);
{
    const slowMig = migSql.replace(/commit;\s*$/i, "select pg_sleep(2);\ncommit;");
    check(slowMig !== migSql, "instalación concurrente (c): la migración se pudo alargar para la prueba");
    const [m, w] = await Promise.all([session("M", slowMig, 0), session("W", `update hostal_users set role='recepcion' where id=1;`, 800)]);
    check(m.code === 0 && trgCount() === "2", "instalación concurrente (c): la migración se instaló correctamente");
    check(w.code !== 0 && /ultimo_superadmin/.test(w.err) && supers() === 1, "instalación concurrente (c): el escritor que esperó el bloqueo queda sujeto al trigger recién instalado (sigue 1 superadmin)");
    check(w.ms >= 800, `instalación concurrente (c): el escritor esperó el bloqueo de la migración (${w.ms} ms)`);
}
// dejar la protección instalada para las pruebas siguientes
uninstall(); reset(2); file(mig, "migración reinstalada tras las pruebas de instalación concurrente");

// ── CONCURRENCIA REAL (dos sesiones psql) en READ COMMITTED: la primera retiene su transacción 2 s antes de confirmar ──
const begin = (lvl) => lvl === "rc" ? "begin;" : `begin isolation level ${lvl === "rr" ? "repeatable read" : "serializable"};`;
const scenarios = [
    ["degradar / degradar", `update hostal_users set role='recepcion' where id=1;`, `update hostal_users set role='recepcion' where id=2;`],
    ["eliminar / eliminar", `delete from hostal_users where id=1;`, `delete from hostal_users where id=2;`],
    ["desactivar / eliminar", `update hostal_users set is_active=false where id=1;`, `delete from hostal_users where id=2;`],
    ["degradar / desactivar", `update hostal_users set role='housekeeping' where id=1;`, `update hostal_users set is_active=false where id=2;`],
    ["masiva / puntual", `update hostal_users set role='recepcion' where role='superadmin';`, `update hostal_users set is_active=false where id=2;`],
];
for (const [name, a, b2] of scenarios) {
    reset(2);
    const [r1, r2] = await Promise.all([session("S1", `${begin("rc")} ${a} select pg_sleep(2); commit;`, 0), session("S2", `${begin("rc")} ${b2} commit;`, 700)]);
    const e1 = errorsOf(r1), e2 = errorsOf(r2);
    // «masiva» puede ser rechazada ella misma (degradaría a ambos); en los demás exactamente una sesión es rechazada
    const rejected = [e1, e2].filter((e) => e.length).length;
    check(supers() >= 1, `READ COMMITTED · ${name}: nunca quedan 0 superadmins (quedan ${supers()})`);
    check([...e1, ...e2].every((e) => /ultimo_superadmin/.test(e)), `READ COMMITTED · ${name}: los únicos errores son «ultimo_superadmin» (sin errores inesperados)`);
    check(name.startsWith("masiva") ? rejected >= 1 : rejected === 1, `READ COMMITTED · ${name}: ${rejected} sesión(es) rechazada(s) con código de salida ${r1.code}/${r2.code}`);
    check(r1.code === (e1.length ? 3 : 0) && r2.code === (e2.length ? 3 : 0), `READ COMMITTED · ${name}: códigos de salida coherentes con los errores (psql ON_ERROR_STOP)`);
    if (!name.startsWith("masiva")) check(r2.ms >= 1000, `READ COMMITTED · ${name}: la segunda sesión esperó el candado (${r2.ms} ms)`);
}
// Con un tercer superadmin activo ambas degradaciones proceden
reset(3);
const [t1, t2] = await Promise.all([session("S1", `begin; update hostal_users set role='recepcion' where id=1; select pg_sleep(1); commit;`, 0), session("S2", `begin; update hostal_users set role='recepcion' where id=2; commit;`, 300)]);
check(supers() === 1 && t1.code === 0 && t2.code === 0 && !errorsOf(t1).length && !errorsOf(t2).length, "READ COMMITTED · con un tercer superadmin activo, dos degradaciones paralelas proceden (queda 1)");

// ── REPEATABLE READ y SERIALIZABLE: fallo seguro (se rechaza retirar a un superadmin) ──
for (const lvl of ["rr", "ser"]) {
    const L = lvl === "rr" ? "REPEATABLE READ" : "SERIALIZABLE";
    reset(2);
    const [r1, r2] = await Promise.all([session("S1", `${begin(lvl)} update hostal_users set role='recepcion' where id=1; select pg_sleep(2); commit;`, 0), session("S2", `${begin(lvl)} update hostal_users set role='recepcion' where id=2; commit;`, 700)]);
    check(supers() === 2, `${L}: dos degradaciones simultáneas → ambas rechazadas, siguen los 2 superadmins`);
    check(errorsOf(r1).concat(errorsOf(r2)).length === 2 && errorsOf(r1).concat(errorsOf(r2)).every((e) => /ultimo_superadmin_aislamiento_no_soportado/.test(e)) && r1.code === 3 && r2.code === 3, `${L}: ambas sesiones fallan con «aislamiento_no_soportado» (salida 3/3)`);
    reset(2);
    const d = await session("S1", `${begin(lvl)} delete from hostal_users where id=1; commit;`);
    check(supers() === 2 && /aislamiento_no_soportado/.test(d.err), `${L}: eliminar un superadmin también se rechaza (aunque haya otro)`);
    reset(2);
    const ok = await session("S1", `${begin(lvl)} update hostal_users set full_name='Solo Nombre' where id=1; update hostal_users set role='superadmin' where id=1; commit;`);
    check(ok.code === 0 && !errorsOf(ok).length, `${L}: operaciones que NO retiran superadmins siguen permitidas`);
}

// ── Rollback ──
file(rb, "rollback aplicado");
check(q("select count(*) from pg_trigger where tgname like 'hostal_users_guard%'") === "0" && q("select count(*) from pg_proc where proname like 'hostal_guard_%'") === "0", "rollback limpio: sin triggers ni funciones propios");
check(authHash() === before.auth && inventory() === before.inv, "rollback: auth.users y el inventario global idénticos al inicial");
reset(1); q(`update hostal_users set role='recepcion' where id=1`);
check(supers() === 0, "tras el rollback ya no hay protección de base (la API conserva su comprobación previa)");

console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
if (failed > 0 || passed < 60) { if (!failed) console.error(`ESPERABA ≥ 60 comprobaciones y hubo ${passed}`); process.exit(1); }
process.exit(0);

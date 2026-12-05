// SEG-05 / H-06 — pruebas en BASE AISLADA del trigger «último superadministrador» (migración PROPUESTA, no aplicada a Supabase).
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54329/lbcot_test  [LB_PSQL=/ruta/a/psql]  node tests/db/run-seg05.mjs
//
// Seguridad: se niega a correr si el host no es local o si la base no se llama «lbcot_test…». Recrea esa base desde cero.
// NO forma parte de `npm test`. Nunca debe apuntar a Supabase. Incluye CONCURRENCIA REAL con dos sesiones psql.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig = join(root, "supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql");
const rb = join(root, "supabase/rollback/20261205120000_seg05_h06_rollback.sql");
const psql = process.env.LB_PSQL || "psql";
const raw = process.env.LB_TEST_DB_URL;
if (!raw) { console.log("SKIP: define LB_TEST_DB_URL (PostgreSQL local aislado) para correr las pruebas de base de datos."); process.exit(0); }
const url = new URL(raw);
const dbName = url.pathname.replace(/^\//, "");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || !/^lbcot_test/.test(dbName)) {
    console.error(`ABORTADO: la URL debe ser local y la base debe llamarse lbcot_test*. Recibido host=${url.hostname} db=${dbName}`);
    process.exit(2);
}
const conn = (db) => { const u = new URL(raw); u.pathname = "/" + db; return u.toString(); };
process.env.PGOPTIONS = "-c lc_messages=C"; // mensajes en inglés: el recuento de NOTICE no depende de la configuración regional
let passed = 0, failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else { failed++; console.error(`  ✖ FALLÓ - ${msg}`); } };
function file(f, label) {
    const r = spawnSync(psql, ["-X", "-q", conn(dbName), "-f", f], { cwd: root, encoding: "utf8" });
    const oks = (r.stderr.match(/NOTICE:\s+ok\s+- /g) || []).length; const bad = (r.stderr.match(/FALLO - /g) || []).length;
    passed += oks; failed += bad;
    console.log(`${bad || r.status ? "✖" : "✔"} ${label}: ${oks} comprobaciones${bad ? `, ${bad} FALLIDAS` : ""}`);
    if (bad || (r.status !== 0 && !oks)) console.error(r.stderr.split("\n").filter((l) => !/NOTICE:\s+ok/.test(l)).join("\n"));
}
const admin = (sql) => { const r = spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn("postgres"), "-c", sql], { encoding: "utf8" }); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } };
const q = (sql) => { const r = spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn(dbName), "-c", sql], { encoding: "utf8" }); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const session = (name, sql, delayMs = 0) => new Promise((resolve) => setTimeout(() => {
    const t0 = Date.now(); const p = spawn(psql, ["-X", "-q", "-At", conn(dbName)]); let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", () => resolve({ name, out: out.trim(), err, ms: Date.now() - t0 })); p.stdin.end(sql);
}, delayMs));
const TRG = "hostal_users_guard_last_superadmin";
const reset = () => q(`alter table hostal_users disable trigger ${TRG}; delete from hostal_users; insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values
  (1,'Ficticio Uno','s1@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000001'),
  (2,'Ficticio Dos','s2@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000002'); alter table hostal_users enable trigger ${TRG};`);
const supers = () => Number(q("select count(*) from hostal_users where role='superadmin' and is_active"));

admin(`drop database if exists ${dbName} with (force)`); admin(`create database ${dbName}`);
file(join(dir, "00_base.sql"), "base aislada (esquema de hostal_users como en producción)");
file(mig, "migración SEG-05 aplicada (solo en la base aislada)");
file(join(dir, "62_seg05_ultimo_superadmin.sql"), "trigger: casos secuenciales");
file(mig, "la migración es idempotente: segunda ejecución");

// ── CONCURRENCIA REAL: dos sesiones; la primera retiene su transacción 2 s antes de confirmar ──
const scenarios = [
    ["degradar / degradar", `begin; update hostal_users set role='recepcion' where id=1; select pg_sleep(2); commit;`, `begin; update hostal_users set role='recepcion' where id=2; commit;`],
    ["eliminar / eliminar", `begin; delete from hostal_users where id=1; select pg_sleep(2); commit;`, `begin; delete from hostal_users where id=2; commit;`],
    ["desactivar / eliminar", `begin; update hostal_users set is_active=false where id=1; select pg_sleep(2); commit;`, `begin; delete from hostal_users where id=2; commit;`],
    ["degradar / desactivar", `begin; update hostal_users set role='housekeeping' where id=1; select pg_sleep(2); commit;`, `begin; update hostal_users set is_active=false where id=2; commit;`],
];
for (const [name, s1, s2] of scenarios) {
    reset();
    const [r1, r2] = await Promise.all([session("S1", s1, 0), session("S2", s2, 700)]);
    const rejected = /ultimo_superadmin/.test(r1.err) + /ultimo_superadmin/.test(r2.err);
    check(supers() === 1, `${name} simultáneos: queda exactamente 1 superadmin activo (no 0)`);
    check(rejected === 1, `${name}: exactamente una de las dos sesiones fue rechazada con «ultimo_superadmin»`);
    check(r2.ms >= 1000, `${name}: la segunda sesión esperó el candado de la primera (${r2.ms} ms)`);
}
// Sin conflicto: dos superadmins retirados en sesiones paralelas habiendo un tercero activo → ambos proceden
q(`alter table hostal_users disable trigger ${TRG}; delete from hostal_users; insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values
  (1,'F1','s1@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000001'),(2,'F2','s2@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000002'),(3,'F3','s3@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000003'); alter table hostal_users enable trigger ${TRG}`);
const [t1, t2] = await Promise.all([session("S1", `begin; update hostal_users set role='recepcion' where id=1; select pg_sleep(1); commit;`, 0), session("S2", `begin; update hostal_users set role='recepcion' where id=2; commit;`, 300)]);
check(supers() === 1 && !/ultimo_superadmin/.test(t1.err + t2.err), "con un tercer superadmin activo, dos degradaciones paralelas proceden (queda 1)");

// Reversión
file(rb, "rollback aplicado");
q(`delete from hostal_users; insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values (1,'F1','s1@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000001')`);
q(`update hostal_users set role='recepcion' where id=1`);
check(supers() === 0, "tras el rollback el trigger ya no existe (se puede degradar al último; la API conserva su guardia)");
check(q("select count(*) from pg_trigger where tgname='hostal_users_guard_last_superadmin'") === "0" && q("select count(*) from pg_proc where proname='hostal_guard_last_superadmin'") === "0", "rollback limpio: sin trigger ni función");

console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

// SEG-03B — pruebas en BASE AISLADA de la migración 01 (protección de acceso directo a cotizaciones). Independiente de LB-COT-02.
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54329/lbcot_test  [LB_PSQL=/ruta/a/psql]  node tests/db/run-seg03b.mjs
//
// Seguridad: se niega a correr si el host no es local o si la base no se llama «lbcot_test…». Recrea esa base desde cero.
// NO forma parte de `npm test` (requiere un servidor PostgreSQL aislado). Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const seg = join(root, "docs/seg-03b"); // la 01 es la intervención independiente SEG-03B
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
let passed = 0, failed = 0;

function run(file, label) {
    const r = spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(dbName), "-f", file], { cwd: root, encoding: "utf8" });
    const oks = (r.stderr.match(/NOTICE:\s+ok\s+- /g) || []).length;
    passed += oks;
    if (r.status !== 0) { failed++; console.error(`✖ ${label}\n${r.stderr.split("\n").filter((l) => !/NOTICE:\s+ok/.test(l)).join("\n")}`); process.exit(1); }
    console.log(`✔ ${label}: ${oks} comprobaciones`);
}
function admin(sql) {
    const r = spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn("postgres"), "-c", sql], { encoding: "utf8" });
    if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
}
function q(sql) {
    const r = spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn(dbName), "-c", sql], { encoding: "utf8", cwd: root });
    if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
    return r.stdout.trim();
}
/** Abre UNA sesión psql real que ejecuta `sql` tras `delayMs`. */
function session(name, sql, delayMs = 0) {
    return new Promise((resolve) => {
        setTimeout(() => {
            const t0 = Date.now();
            const p = spawn(psql, ["-X", "-q", "-At", "-v", "VERBOSITY=verbose", conn(dbName)], { cwd: root });
            let out = "", err = "";
            p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
            p.on("close", () => resolve({ name, out: out.trim(), err, ms: Date.now() - t0 }));
            p.stdin.end(sql);
        }, delayMs);
    });
}
function check(ok, msg) { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else { failed++; console.error(`  ✖ FALLÓ - ${msg}`); } }

admin(`drop database if exists ${dbName} with (force)`);
admin(`create database ${dbName}`);
run(join(dir, "00_base.sql"), "base aislada + datos ficticios (réplica del esquema actual de producción)");
run(join(dir, "05_legacy_seed.sql"), "datos históricos ficticios");
run(join(dir, "06_compat_flags_off.sql"), "ANTES de la 01: el código publicado funciona (consultas y escrituras del servidor)");
run(join(dir, "10_rls_before.sql"), "RLS ANTES (réplica de producción): el hueco existe");
run(join(seg, "01_rls_cotizaciones.sql"), "migración 01 aplicada (solo en la base aislada)");
run(join(dir, "06_compat_flags_off.sql"), "DESPUÉS de la 01: el código publicado sigue funcionando igual (service_role)");
run(join(dir, "21_rls_after.sql"), "RLS DESPUÉS: recepción/superadmin/housekeeping/inactivo/anon/service_role");
run(join(seg, "01_rls_cotizaciones.sql"), "la 01 es idempotente: segunda ejecución sin errores");
run(join(dir, "21_rls_after.sql"), "RLS DESPUÉS (tras la reejecución)");
console.log(`
Resultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

// LB-EMP-01A/02A — pruebas en BASE AISLADA de la migración E01 (condiciones por empresa y control documental de salidas).
// Independiente de LB-COT-02: NO aplica las migraciones 02/03. Compatibilidad: A (producción actual sin E01), B (con E01), C (con E01 + código con la bandera encendida).
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54329/lbcot_test  [LB_PSQL=/ruta/a/psql]  node tests/db/run-emp.mjs
//
// Seguridad: se niega a correr si el host no es local o si la base no se llama «lbcot_test…». Recrea esa base desde cero.
// NO forma parte de `npm test` (requiere un servidor PostgreSQL aislado). Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeFileSync } from "node:fs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const seg = join(root, "docs/seg-03b"); // la 01 ya está aplicada en producción (SEG-03B)
const emp = join(root, "docs/lb-emp/migraciones");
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


// Ejecuta el código REAL del servidor (repositorio, guarda de check-out, tablero) contra la base aislada, con la bandera encendida
// SOLO en este proceso. La base se adapta a la interfaz `Db` con psql como service_role.
function integration(label) {
    const r = spawnSync(process.execPath, ["--import", "tsx", join(dir, "emp-integration.ts")], {
        cwd: root, encoding: "utf8", env: { ...process.env, LB_EMP_DOC_CONTROL: "1", LB_PSQL: psql, LB_TEST_DB_URL: conn(dbName) },
    });
    const oks = (r.stdout.match(/^  ok  - /gm) || []).length;
    passed += oks;
    if (r.status !== 0) { failed++; console.error(`✖ ${label}
${r.stdout}
${r.stderr}`); process.exit(1); }
    console.log(`✔ ${label}: ${oks} comprobaciones`);
}

admin(`drop database if exists ${dbName} with (force)`);
admin(`create database ${dbName}`);
run(join(dir, "00_base.sql"), "base aislada + datos ficticios (réplica del esquema actual de producción)");
run(join(dir, "01_privilegios_supabase.sql"), "privilegios por defecto de Supabase replicados (service_role ejecuta toda función nueva salvo revocación expresa)");
run(join(dir, "05_legacy_seed.sql"), "datos históricos ficticios");
run(join(seg, "01_rls_cotizaciones.sql"), "migración 01 (SEG-03B) ya aplicada en producción: se replica");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD A: esquema actual de producción SIN E01, código con la bandera apagada");
run(join(emp, "E01_empresas_control_documental.sql"), "migración E01 aplicada (sin 02 ni 03)");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD B: esquema + E01, bandera apagada: el código publicado funciona igual");
run(join(dir, "51_emp_documental.sql"), "LB-EMP-01A/02A: condiciones por empresa, referencias, tablero, check-out, verificación pendiente, históricas y privilegios");
run(join(emp, "E01_empresas_control_documental.sql"), "E01 reaplicada: idempotente");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD B (tras reaplicar E01)");

// Concurrencia REAL: dos sesiones psql simultáneas registran la MISMA referencia en la MISMA reserva: un solo registro.
{
    const rid = q(`select lb_get('rD2')`);
    const call = `select hostal_emp_add_doc_ref(${rid}, 'hes', 'HES-CONC-1', null, null, null, null, 'sesion')->>'result';`;
    const [a, b] = await Promise.all([
        session("ref-A", `begin; set role service_role; ${call} select pg_sleep(1.5); commit;`),
        session("ref-B", `set role service_role; ${call}`, 400),
    ]);
    check(a.out.split("\n")[0] === "creada" && b.out === "duplicada" && b.ms > 1000, `S16 la segunda sesión esperó (${b.ms} ms) y recibió «duplicada»`);
    check(q(`select count(*) from hostal_doc_refs where reservation_id=${rid} and reference='HES-CONC-1' and status='vigente'`) === "1", "S16 exactamente UN registro vigente");
}
// Concurrencia: dos sesiones marcan «verificación pendiente» a la vez: un solo evento.
{
    const rid = q(`select lb_get('rD2')`);
    const call = `select hostal_emp_mark_verification_pending(${rid}, 'fallo simulado', 'sesion')->>'result';`;
    const [a, b] = await Promise.all([
        session("ver-A", `begin; set role service_role; ${call} select pg_sleep(1.5); commit;`),
        session("ver-B", `set role service_role; ${call}`, 400),
    ]);
    check([a.out.split("\n")[0], b.out].sort().join() === "registrada,ya_pendiente", `S17 una sesión registró y la otra vio «ya_pendiente» (${a.out.split("\n")[0]}, ${b.out})`);
    check(q(`select count(*) from hostal_emp_events where reservation_id=${rid} and event='verificacion_pendiente'`) === "1", "S17 exactamente UN evento de verificación pendiente");
}

// COMPATIBILIDAD C: el código real contra E01 con la bandera encendida (solo en este proceso aislado)
integration("COMPATIBILIDAD C: código real con la bandera encendida contra E01 (aislado)");

// Rollback y reaplicación: E01 se puede retirar sin dejar rastros que rompan el código publicado
{
    // El rollback se NIEGA con datos presentes y deja todo intacto (transaccional); solo corre con la confirmación explícita.
    const r = spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(dbName), "-f", join(emp, "E01_rollback.sql")], { cwd: root, encoding: "utf8" });
    check(r.status !== 0 && /ROLLBACK_BLOQUEADO/.test(r.stderr), "el rollback se niega a ejecutarse cuando hay datos (sin confirmación explícita)");
    check(q(`select count(*) from pg_proc where proname like 'hostal_emp_%'`) !== "0" && q(`select to_regclass('public.hostal_doc_refs') is not null`) === "t", "tras la negativa no se perdió nada (transaccional)");
    const tmp = join(tmpdir(), "lb_rollback_confirmado.sql");
    const rb = join(emp, "E01_rollback.sql").split(String.fromCharCode(92)).join("/");
    writeFileSync(tmp, "set lb.emp_rollback_confirmar = 'ELIMINAR DATOS';" + String.fromCharCode(10) + "\\i '" + rb + "'" + String.fromCharCode(10));
    run(tmp, "rollback de E01 con confirmación explícita (solo base aislada)");
}
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD A (tras el rollback): el código publicado sigue funcionando");
run(join(emp, "E01_empresas_control_documental.sql"), "E01 vuelve a aplicarse tras el rollback");
console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

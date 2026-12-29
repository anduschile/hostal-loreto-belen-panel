// LB-COORD-32 — migración del Supervisor (tarifa oficial con versión, tarifas del cotizador con historial, auditoría de precio)
// contra un PostgreSQL local descartable. Incluye dos sesiones concurrentes reales.
//   LB_TEST_DB_URL=postgresql://postgres:x@127.0.0.1:54339/lbtest_lb32_a  [LB_PSQL=/ruta/psql]  node tests/db/run-lb32.mjs
// Salida: 0 = verificado · 1 = falló · 2 = destino rechazado · 3 = no ejecutado. Solo base local llamada lbtest_lb32_<a-z0-9>. Datos ficticios.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mg = (n) => join(root, "supabase/migrations", n);
const psql = process.env.LB_PSQL || "psql";
const raw = process.env.LB_TEST_DB_URL;
if (!raw) { console.error("NO EJECUTADO: define LB_TEST_DB_URL."); process.exit(3); }
const url = new URL(raw); const dbName = url.pathname.replace(/^\//, "");
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) || !/^lbtest_lb32_[a-z0-9]{1,16}$/.test(dbName)) { console.error("ABORTADO: destino no permitido."); process.exit(2); }
const MARK = "LB_DISPOSABLE_LB32_DO_NOT_USE_FOR_DATA";
process.env.PGOPTIONS = "-c lc_messages=C"; process.env.PGCLIENTENCODING = "UTF8";
if (url.password) process.env.PGPASSWORD = decodeURIComponent(url.password);
const conn = (db) => { const u = new URL(raw); u.pathname = "/" + db; u.password = ""; return u.toString(); };
let passed = 0, failed = 0;
const check = (ok, msg) => { if (ok) { passed++; console.log(`  ok  - ${msg}`); } else { failed++; console.error(`  ✖ FALLÓ - ${msg}`); } };
const run = (db, args, input) => spawnSync(psql, ["-X", "-q", "-v", "ON_ERROR_STOP=1", conn(db), ...args], { cwd: root, encoding: "utf8", input });
const admin = (sql) => { const r = run("postgres", ["-At", "-c", sql]); if (r.status !== 0) { console.error(r.stderr); process.exit(1); } return r.stdout.trim(); };
const q = (sql) => { const r = run(dbName, ["-At"], sql); return r.status === 0 ? r.stdout.trim() : "ERR:" + r.stderr.trim(); };
const file = (f, label) => { const r = run(dbName, ["-f", f]); console.log(`${r.status ? "✖" : "✔"} ${label}`); if (r.status) { failed++; console.error(r.stderr); } };
const as = (role, sql) => q(`set role ${role}; ${sql}`);
const session = (sql) => new Promise((res) => { const t0 = Date.now(); const p = spawn(psql, ["-X", "-q", "-At", conn(dbName)], { env: process.env }); let o = "", e = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (e += d)); p.on("close", () => res({ o: o.trim(), e, ms: Date.now() - t0 })); p.stdin.end(sql); });

if (admin(`select count(*) from pg_database where datname='${dbName}'`) === "1") {
    if (admin(`select coalesce(shobj_description(oid,'pg_database'),'') from pg_database where datname='${dbName}'`) !== MARK) { console.error("ABORTADO: base existente sin marca."); process.exit(2); }
    admin(`drop database "${dbName}" with (force)`);
}
admin(`create database "${dbName}" template template0 encoding 'UTF8' lc_collate 'C' lc_ctype 'C'`); admin(`comment on database "${dbName}" is '${MARK}'`);
file(join(dir, "00_base.sql"), "base aislada"); file(join(dir, "01_privilegios_supabase.sql"), "default privileges de Supabase");
file(mg("20261216120000_lb_tar_01_tarifas_publicas.sql"), "LB-TAR-01 (tarifa pública)");
file(mg("20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql"), "WEB-67A 5F (candado por tipo)");
// La tabla hostal_quote_rates la crea LB-TAR-01 (en 0): se fijan valores ficticios.
const seed = q(`update public.hostal_quote_rates set net_rate = case occupancy when 'single' then 70000 when 'doble' then 80000 when 'triple' then 100000 else 120000 end; select count(*) from public.hostal_quote_rates where net_rate>0`);
if (!seed.endsWith("4")) { console.error("siembra falló: " + seed); process.exit(1); }
const before = q("select string_agg(occupancy||'='||net_rate, ',' order by occupancy) from hostal_quote_rates");
const prRates = q("select string_agg(room_type||'='||nightly_rate_clp, ',' order by room_type) from hostal_public_rates");
file(mg("20261229120000_lb32_tarifas_supervisor.sql"), "LB-32 aplicada");

console.log("— permisos —");
const fnAcl = (f) => q(`select string_agg(r||':'||has_function_privilege(r, '${f}', 'execute'), ' ' order by r) from unnest(array['anon','authenticated','service_role']) r`);
for (const f of ["public.hostal_admin_save_quote_rates(jsonb,jsonb,text)", "public.hostal_admin_set_public_rate_checked(text,integer,text,text,integer)"]) {
    check(fnAcl(f) === "anon:false authenticated:false service_role:true", `${f.split("(")[0]}: solo service_role ejecuta (${fnAcl(f)})`);
}
const tAcl = (t) => q(`select string_agg(r||':'||coalesce((select string_agg(p,'/' order by p) from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p where has_table_privilege(r,'${t}',p)),''),' ' order by r) from unnest(array['anon','authenticated','service_role']) r`);
check(tAcl("public.hostal_quote_rates_history") === "anon: authenticated: service_role:SELECT", `historial del cotizador: service_role solo lee (${tAcl("public.hostal_quote_rates_history")})`);
check(tAcl("public.hostal_reservation_price_audit") === "anon: authenticated: service_role:INSERT/SELECT", `auditoría de precio: service_role inserta y lee, nadie edita ni borra (${tAcl("public.hostal_reservation_price_audit")})`);
check(q("select relrowsecurity from pg_class where oid='public.hostal_quote_rates_history'::regclass") === "t" && q("select relrowsecurity from pg_class where oid='public.hostal_reservation_price_audit'::regclass") === "t", "RLS activa en ambas tablas nuevas");
check(as("anon", "select public.hostal_admin_save_quote_rates('{}'::jsonb,'{}'::jsonb,'x')").includes("permission denied"), "anon no puede ejecutar la RPC del cotizador");
check(as("authenticated", "select public.hostal_admin_set_public_rate_checked('doble',1,'x','y',1)").includes("permission denied"), "authenticated no puede ejecutar la RPC de tarifa oficial");
check(as("authenticated", "select * from public.hostal_quote_rates_history").includes("permission denied"), "authenticated no lee el historial");
check(as("service_role", "delete from public.hostal_reservation_price_audit").includes("permission denied"), "service_role no puede borrar la auditoría de precio");
check(as("service_role", "update public.hostal_quote_rates_history set actor='x'").includes("permission denied"), "service_role no puede editar el historial del cotizador");

console.log("— tarifas del cotizador —");
check(q("select count(*) from hostal_quote_rates_history") === "0", "la migración no escribe historial ni toca tarifas");
check(q("select string_agg(occupancy||'='||net_rate, ',' order by occupancy) from hostal_quote_rates") === before, "tarifas del cotizador intactas tras aplicar la migración");
const save = (rates, exp, actor = "u1") => as("service_role", `select public.hostal_admin_save_quote_rates('${rates}','${exp}','${actor}')`);
check(save('{"doble":90000}', '{"doble":80000}').includes("ERR:") === false && q("select net_rate from hostal_quote_rates where occupancy='doble'") === "90000", "guarda con la tarifa vista correcta");
check(q("select old_net_rate||'>'||new_net_rate||' '||actor from hostal_quote_rates_history") === "80000>90000 u1", "historial registra anterior, nueva y responsable");
check(save('{"doble":95000}', '{"doble":80000}').includes("RATE_CHANGED") && q("select net_rate from hostal_quote_rates where occupancy='doble'") === "90000", "tarifa vista desactualizada: RATE_CHANGED y no escribe");
check(save('{"doble":95000}', '{}').includes("RATE_CHANGED"), "sin tarifa vista: RATE_CHANGED");
check(save('{"doble":95000}', '{"doble":90000}', "  ").includes("ACTOR_REQUERIDO"), "sin responsable: ACTOR_REQUERIDO");
check(save('{"suite":1}', '{"suite":1}').includes("OCUPACION_INVALIDA"), "ocupación desconocida rechazada");
check(save('{"doble":-1}', '{"doble":90000}').includes("TARIFA_INVALIDA"), "tarifa negativa rechazada");
// todo o nada: la segunda ocupación falla y la primera no debe quedar escrita
const r1 = save('{"single":71000,"triple":1}', '{"single":70000,"triple":99999}');
check(r1.includes("RATE_CHANGED") && q("select net_rate from hostal_quote_rates where occupancy='single'") === "70000", "todo o nada: un fallo posterior revierte la ocupación ya procesada");
check(save('{"doble":90000}', '{"doble":90000}').includes("ERR:") === false && q("select count(*) from hostal_quote_rates_history") === "1", "guardar el mismo valor no genera historial");
console.log("— tarifa oficial —");
const rateKeys = q("select room_type from hostal_public_rates order by room_type limit 1");
if (rateKeys) {
    const cur = q(`select nightly_rate_clp from hostal_public_rates where room_type='${rateKeys}'`);
    const set = (type, v, exp) => as("service_role", `select (public.hostal_admin_set_public_rate_checked('${type}',${v},'u1','motivo de prueba',${exp})).nightly_rate_clp`);
    check(set(rateKeys, Number(cur) + 1000, Number(cur) + 1).includes("RATE_CHANGED") && q(`select nightly_rate_clp from hostal_public_rates where room_type='${rateKeys}'`) === cur, "tarifa oficial: versión vista distinta => RATE_CHANGED sin escribir");
    check(set(rateKeys, Number(cur) + 1000, Number(cur)) === String(Number(cur) + 1000), "tarifa oficial: con la versión vista correcta escribe");
    check(Number(q(`select count(*) from hostal_public_rates_history where room_type='${rateKeys}'`)) >= 1, "tarifa oficial: queda historial");
} else {
    console.log("  (tabla de tarifa pública sin filas en la base de prueba: se siembra una)");
    q("insert into hostal_public_rates(room_type,nightly_rate_clp) values ('doble',100000) on conflict do nothing");
    const set = (v, exp) => as("service_role", `select (public.hostal_admin_set_public_rate_checked('doble',${v},'u1','motivo de prueba',${exp})).nightly_rate_clp`);
    check(set(101000, 5).includes("RATE_CHANGED"), "tarifa oficial: versión vista distinta => RATE_CHANGED");
    check(set(101000, 100000) === "101000", "tarifa oficial: con la versión vista correcta escribe");
    check(Number(q("select count(*) from hostal_public_rates_history")) >= 1, "tarifa oficial: queda historial");
}
console.log("— concurrencia real (dos sesiones, misma tarifa vista) —");
q("update hostal_quote_rates set net_rate=50000 where occupancy='triple'");
const call = (v) => `set role service_role; select pg_sleep(0.2); select public.hostal_admin_save_quote_rates('{"triple":${v}}','{"triple":50000}','sesion');`;
const [a, b] = await Promise.all([session(call(51000)), session(call(52000))]);
const winners = [a, b].filter((s) => !s.e.includes("RATE_CHANGED")).length, losers = [a, b].filter((s) => s.e.includes("RATE_CHANGED")).length;
check(winners === 1 && losers === 1, `exactamente una sesión gana y la otra recibe RATE_CHANGED (ganó ${winners}, perdió ${losers})`);
check(["51000", "52000"].includes(q("select net_rate from hostal_quote_rates where occupancy='triple'")) && q("select count(*) from hostal_quote_rates_history where occupancy='triple'") === "1", "queda una sola escritura y un solo registro de historial");
console.log("— rollback —");
file(join(root, "supabase/rollback/20261229120000_lb32_rollback.sql"), "rollback aplicado");
check(q("select count(*) from pg_proc where proname in ('hostal_admin_save_quote_rates','hostal_admin_set_public_rate_checked')") === "0", "rollback: las dos funciones desaparecen");
check(q("select count(*) from information_schema.tables where table_name in ('hostal_quote_rates_history','hostal_reservation_price_audit')") === "2", "rollback: las tablas de auditoría se conservan");
check(q("select count(*) from pg_proc where proname='hostal_admin_upsert_public_rate'") === "1", "rollback: la función previa de tarifa oficial sigue");
check(q("select count(*) from hostal_quote_rates") === "4", "rollback: tarifas del cotizador intactas");
file(mg("20261229120000_lb32_tarifas_supervisor.sql"), "reaplicación idempotente tras el rollback");
console.log(`\n${failed ? "FALLÓ" : "OK"} · ${passed} comprobaciones ok, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

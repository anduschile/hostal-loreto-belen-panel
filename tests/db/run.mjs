// Pruebas en BASE AISLADA (LB-COT-02): RLS, máquina de estados, aceptación, conversión y concurrencia REAL (sesiones simultáneas).
//
//   LB_TEST_DB_URL=postgresql://postgres@127.0.0.1:54329/lbcot_test  [LB_PSQL=/ruta/a/psql]  node tests/db/run.mjs
//
// Seguridad: se niega a correr si el host no es local o si la base no se llama «lbcot_test…». Recrea esa base desde cero.
// NO forma parte de `npm test` (requiere un servidor PostgreSQL aislado). Nunca debe apuntar a Supabase.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, "tests/db");
const mig = join(root, "docs/lb-cot-02/migraciones");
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
run(join(dir, "00_base.sql"), "base aislada + datos ficticios");
run(join(dir, "05_legacy_seed.sql"), "datos históricos ficticios (esquema actual)");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD A: esquema actual (sin migraciones) con las consultas del código");
run(join(dir, "07_compat_envio.sql"), "COMPATIBILIDAD A: envío con reserva por versión");
run(join(dir, "10_rls_before.sql"), "RLS ANTES (réplica de producción): el hueco existe");
run(join(seg, "01_rls_cotizaciones.sql"), "migración 01 aplicada (solo en la base aislada)");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD B: esquema + 01");
run(join(dir, "07_compat_envio.sql"), "COMPATIBILIDAD B: envío con reserva por versión");
run(join(dir, "21_rls_after.sql"), "RLS DESPUÉS: recepción/superadmin/housekeeping/inactivo/anon/service_role");
run(join(mig, "02_aceptacion_electronica.sql"), "migración 02 aplicada");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD C: esquema + 01 + 02 (datos históricos intactos)");
run(join(dir, "07_compat_envio.sql"), "COMPATIBILIDAD C: envío con reserva por versión");
run(join(dir, "31_acceptance.sql"), "máquina de estados, historial y decisión del cliente");
run(join(mig, "03_conversion_y_concurrencia.sql"), "migración 03 aplicada");
run(join(dir, "06_compat_flags_off.sql"), "COMPATIBILIDAD D: esquema completo 01+02+03, conversión apagada");
run(join(dir, "07_compat_envio.sql"), "COMPATIBILIDAD D: envío con reserva por versión");
run(join(dir, "41_conversion.sql"), "conversión transaccional e inventario");
run(join(dir, "42_privileges.sql"), "privilegios finales de funciones y tablas");

// ---------------------------------------------------------------------------------------------------------------------------
// Concurrencia REAL: sesiones psql simultáneas (procesos y conexiones distintos). Nada de llamadas secuenciales ni mocks.
// ---------------------------------------------------------------------------------------------------------------------------
console.log("\nConcurrencia real (dos conexiones PostgreSQL simultáneas por escenario)");
q(`insert into hostal_rooms (code,name,room_type,status,capacity_adults,capacity_children,sort_order) values ('C1','C1','doble','disponible',2,1,90),('C2','C2','doble','disponible',2,1,91),('C3','C3','doble','disponible',2,1,92),('C4','C4','doble','disponible',2,1,93),('C5','C5','matrimonial','disponible',2,1,94)`);
q(`insert into hostal_rooms (code,name,room_type,status,capacity_adults,capacity_children,sort_order) values ('C6','C6','doble','disponible',2,1,95),('C7','C7','doble','disponible',2,1,96),('C8','C8','doble','disponible',2,1,97)`);
const room = (c) => `(select id from hostal_rooms where code='${c}')`;
const items = (qid, r, d0) => `jsonb_build_array(lb_item('L0-R0-S0', ${room(r)}, lb_guest('FICT-001'), lb_d(${d0}), lb_d(${d0 + 2}), 2, 100000, 119000))`;
const accepted = (d0, lines) => q(`select lb_accepted(lb_d(${d0}), lb_d(${d0 + 2}), '${lines}', 100000, 119000)`);
const one = '[{"occupancy":"doble","rooms":1,"nights":2}]';
const manual = (code, r, d0, extra = "") => `set role service_role; insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type${extra ? ",overlap_authorized_by" : ""}) values ('${code}','pending',current_date+${d0},current_date+${d0 + 2},1,0,${room(r)},'INTERNAL'${extra ? `,'${extra}'` : ""});`;
const holders = (r, d0) => `select count(*) from hostal_reservations where room_id=${room(r)} and check_in < current_date+${d0 + 2} and current_date+${d0} < check_out and status not in ('cancelled','cancelada','rechazada')`;

// S1: la conversión toma el candado y se demora; una reserva MANUAL en la misma habitación llega durante la conversión
{
    const qid = accepted(500, one);
    const [a, b] = await Promise.all([
        session("conversion", `begin; set role service_role; select lb_gen(${qid}, ${items(qid, "C1", 500)})->>'result'; select pg_sleep(2); commit;`),
        session("manual", manual("S1-MANUAL", "C1", 500), 600),
    ]);
    check(a.out.includes("generadas"), "S1 conversión terminó («generadas»)");
    check(/23P01/.test(b.err) && b.ms > 1200, `S1 la reserva manual ESPERÓ el candado (${b.ms} ms) y fue rechazada por solape (23P01)`);
    check(q(holders("C1", 500)) === "1", "S1 exactamente UNA reserva ocupa la habitación C1 esas noches");
}
// S1b: orden inverso: la manual toma el candado primero; la conversión llega durante la inserción manual
{
    const qid = accepted(510, one);
    const [a, b] = await Promise.all([
        session("manual", `begin; ${manual("S1B-MANUAL", "C2", 510)} select pg_sleep(2); commit;`),
        session("conversion", `set role service_role; select lb_gen(${qid}, ${items(qid, "C2", 510)})->>'result';`, 600),
    ]);
    check(b.out === "conflicto" && b.ms > 1200, `S1b la conversión esperó y devolvió «conflicto» sin lanzar error (${b.ms} ms)`);
    check(q(`select count(*) from hostal_reservations where quote_id=${qid}`) === "0", "S1b la conversión no creó ninguna reserva");
    check(q(holders("C2", 510)) === "1" && /conflicto_disponibilidad/.test(q(`select conversion_status from hostal_quotes where id=${qid}`)), "S1b una sola reserva en C2 y la cotización quedó en conflicto_disponibilidad");
}
// S7: EDICIÓN de fechas de una reserva manual (UPDATE) mientras una conversión toma la misma habitación y noches
{
    q(`set role service_role; insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('S7-R','pending',current_date+700,current_date+702,1,0,${room("C6")},'INTERNAL')`);
    const qid = accepted(560, one);
    const [a, b] = await Promise.all([
        session("conversion", `begin; set role service_role; select lb_gen(${qid}, ${items(qid, "C6", 560)})->>'result'; select pg_sleep(2); commit;`),
        session("edicion", `set role service_role; update hostal_reservations set check_in=current_date+560, check_out=current_date+562 where code='S7-R';`, 600),
    ]);
    check(a.out.includes("generadas") && /23P01/.test(b.err) && b.ms > 1200, `S7 la edición de fechas esperó el candado (${b.ms} ms) y fue rechazada (23P01)`);
    check(q(holders("C6", 560)) === "1", "S7 exactamente una reserva ocupa C6 esas noches");
}
// S8: REACTIVAR (cancelada → pendiente) una reserva mientras una conversión toma la habitación
{
    q(`set role service_role; insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('S8-R','cancelled',current_date+570,current_date+572,1,0,${room("C7")},'INTERNAL')`);
    const qid = accepted(570, one);
    const [a, b] = await Promise.all([
        session("conversion", `begin; set role service_role; select lb_gen(${qid}, ${items(qid, "C7", 570)})->>'result'; select pg_sleep(2); commit;`),
        session("reactivar", `set role service_role; update hostal_reservations set status='pending' where code='S8-R';`, 600),
    ]);
    check(a.out.includes("generadas") && /23P01/.test(b.err) && b.ms > 1200, `S8 el cambio de estado que re-ocupa esperó el candado (${b.ms} ms) y fue rechazado (23P01)`);
    check(q(holders("C7", 570)) === "1", "S8 exactamente una reserva ocupa C7 esas noches");
}
// S9: reserva manual CON autorización de superadmin vs conversión simultánea: la autorización no obliga a la conversión a solapar
{
    const qid = accepted(580, one);
    const [a, b] = await Promise.all([
        session("manual-autorizada", `begin; ${manual("S9-AUT", "C8", 580, "super@example.invalid")} select pg_sleep(2); commit;`),
        session("conversion", `set role service_role; select lb_gen(${qid}, ${items(qid, "C8", 580)})->>'result';`, 600),
    ]);
    check(b.out === "conflicto" && b.ms > 1200, `S9 la conversión esperó y devolvió «conflicto» aunque la manual tenga autorización (${b.ms} ms)`);
    check(q(`select count(*) from hostal_reservations where quote_id=${qid}`) === "0", "S9 la conversión no creó reservas");
}
// S10: conversión en curso vs BLOQUEO de la habitación (mantenimiento): el bloqueo espera; la reserva existente se conserva
{
    q(`insert into hostal_rooms (code,name,room_type,status,capacity_adults,capacity_children,sort_order) values ('C9','C9','doble','disponible',2,1,98)`);
    const qid = accepted(590, one);
    const [a, b] = await Promise.all([
        session("conversion", `begin; set role service_role; select lb_gen(${qid}, ${items(qid, "C9", 590)})->>'result'; select pg_sleep(2); commit;`),
        session("bloqueo", `set role service_role; update hostal_rooms set status='mantenimiento' where code='C9';`, 600),
    ]);
    check(a.out === "generadas" && b.ms > 1200, `S10 el bloqueo de la habitación esperó a la conversión en curso (${b.ms} ms)`);
    check(q(`select status from hostal_rooms where code='C9'`) === "mantenimiento" && q(holders("C9", 590)) === "1", "S10 el bloqueo se aplicó después y la reserva generada se conservó (regla actual: bloquear no cancela reservas)");
}
// S11: BLOQUEO en curso (transacción abierta) vs conversión: la conversión espera, relee el estado y NO asigna la habitación bloqueada
{
    q(`insert into hostal_rooms (code,name,room_type,status,capacity_adults,capacity_children,sort_order) values ('C10','C10','doble','disponible',2,1,99)`);
    const qid = accepted(600, one);
    const [a, b] = await Promise.all([
        session("bloqueo", `set role service_role; begin; update hostal_rooms set status='fuera_servicio' where code='C10'; select pg_sleep(2); commit;`),
        session("conversion", `set role service_role; select lb_gen(${qid}, ${items(qid, "C10", 600)})->>'result';`, 600),
    ]);
    check(/HABITACION_INVALIDA/.test(b.err) && b.ms > 1200, `S11 la conversión esperó al bloqueo (${b.ms} ms) y rechazó la habitación fuera de servicio`);
    check(q(`select count(*) from hostal_reservations where quote_id=${qid}`) === "0", "S11 la conversión no creó reservas");
    q(`update hostal_rooms set status='disponible' where code='C10'`);
}
// S12: BLOQUEO en curso vs solicitud pública sobre la única habitación de ese tipo
{
    q(`insert into hostal_rooms (code,name,room_type,status,capacity_adults,capacity_children,sort_order) values ('CF','CF','familiar','disponible',4,2,99)`);
    const [a, b] = await Promise.all([
        session("bloqueo", `set role service_role; begin; update hostal_rooms set status='mantenimiento' where code='CF'; select pg_sleep(2); commit;`),
        session("publica", `set role service_role; select * from hostal_public_create_request(current_date+610, current_date+612, 'familiar', 2, 0, 'Cliente Web Ficticio', 'web@example.invalid', null, null);`, 600),
    ]);
    check(/NO_DISPONIBLE/.test(b.err) && b.ms > 1200, `S12 la solicitud pública esperó al bloqueo (${b.ms} ms) y vio la habitación bloqueada (NO_DISPONIBLE)`);
    check(q(`select count(*) from hostal_reservations where room_id=${room("CF")}`) === "0", "S12 no se creó ninguna reserva en la habitación bloqueada");
}
// ---- ENVÍO de cotizaciones (migración 02): reserva por versión, un solo envío y edición bloqueada ------------------------------
const claimSql = (qid, v, status) => `with u as (update hostal_quotes set updated_at = now() where id = ${qid} and status = '${status}' and updated_at = '${v}'::timestamptz returning 1) select count(*) from u;`;
const quoteVersion = (qid) => q(`select updated_at::text from hostal_quotes where id = ${qid}`);
// S13: DOS PRIMEROS ENVÍOS simultáneos sobre la misma versión leída: solo uno obtiene la reserva (el otro se detiene antes de enviar)
{
    const qid = q(`select lb_quote('borrador')`); const v0 = quoteVersion(qid);
    const [a, b] = await Promise.all([
        session("envio-A", `begin; set role service_role; ${claimSql(qid, v0, "borrador")} select pg_sleep(1.5); commit;`),
        session("envio-B", `set role service_role; ${claimSql(qid, v0, "borrador")}`, 400),
    ]);
    check(a.out.split("\n")[0] === "1" && b.out === "0" && b.ms > 1000, `S13 de dos primeros envíos simultáneos solo UNO obtuvo la reserva; el otro esperó (${b.ms} ms) y recibió 0 filas (no habría enviado)`);
}
// S14: EDICIÓN vs primer envío en curso (la reserva ya está hecha y el enlace emitido; el correo «tarda» 2 s)
{
    const qid = q(`select lb_quote('borrador')`); const v0 = quoteVersion(qid);
    const envio = `set role service_role;
with u as (update hostal_quotes set updated_at = now() where id = ${qid} and status = 'borrador' and updated_at = '${v0}'::timestamptz returning updated_at::text as v) select v as v1 from u \\gset
select hostal_quote_issue_link(${qid}, lb_h('s14'), lb_h('v14'), lb_h('x'), now() + interval '30 days', null, :'v1'::timestamptz) is not null;
select pg_sleep(2);
with u as (update hostal_quotes set status = 'enviada', valid_until = current_date + 7, sent_at = now() where id = ${qid} and status = 'borrador' and updated_at = :'v1'::timestamptz returning 1) select count(*) from u;`;
    const [a, nueva, vieja] = await Promise.all([
        session("envio", envio),
        session("edicion-que-leyo-despues-de-la-reserva", `set role service_role;
select updated_at::text as vr from hostal_quotes where id = ${qid} \\gset
update hostal_quotes set total = 5, net = 4, iva = 1 where id = ${qid} and status = 'borrador' and updated_at = :'vr'::timestamptz;`, 900),
        session("edicion-que-leyo-antes", `set role service_role; update hostal_quotes set total = 6, net = 5, iva = 1 where id = ${qid} and status = 'borrador' and updated_at = '${v0}'::timestamptz;`, 900),
    ]);
    check(/ENVIO_EN_CURSO/.test(nueva.err) && nueva.ms < 1700, `S14 la edición que leyó la versión vigente fue RECHAZADA de inmediato por el envío en curso (ENVIO_EN_CURSO, ${nueva.ms} ms)`);
    check(!/ERROR/.test(vieja.err) && vieja.out === "", "S14 la edición que leyó la versión anterior no escribió nada (0 filas)");
    check(a.out.trim().split("\n").pop() === "1", "S14 la confirmación del envío (misma versión y estado) se aplicó");
    check(q(`select status || '/' || total from hostal_quotes where id = ${qid}`) === "enviada/119000", "S14 lo enviado coincide con lo registrado: estado «enviada» y condiciones intactas (total 119000)");
}
// S15: REENVÍO vs ACEPTACIÓN del cliente: la respuesta llega mientras el reenvío espera al proveedor de correo
{
    const qid = q(`select lb_quote('enviada')`);
    q(`select hostal_quote_issue_link(${qid}, lb_h('s15old'), lb_h('v15'), lb_h('x'), now() + interval '30 days')`);
    q(`select hostal_quote_replace_links(${qid}, (select id from hostal_quote_access_tokens where token_hash = lb_h('s15old')))`);
    const reenvio = `set role service_role;
with u as (update hostal_quotes set updated_at = now() where id = ${qid} and status = 'enviada' returning updated_at::text as v) select v as v1 from u \\gset
select hostal_quote_issue_link(${qid}, lb_h('s15new'), lb_h('v15'), lb_h('y'), now() + interval '30 days', null, :'v1'::timestamptz) is not null;
select pg_sleep(2);
with u as (update hostal_quotes set sent_at = now(), contact_email = 'otro@example.invalid' where id = ${qid} and status = 'enviada' and updated_at = :'v1'::timestamptz returning 1) select count(*) from u;`;
    const [a, b] = await Promise.all([
        session("reenvio", reenvio),
        session("cliente", `set role service_role; select hostal_quote_record_decision(lb_h('s15old'), lb_h('v15'), 'aceptar')->>'result';`, 900),
    ]);
    check(b.out === "registrada", "S15 el cliente acepta con el enlace anterior durante el reenvío (la aceptación no se bloquea)");
    check(a.out.trim().split("\n").pop() === "0", "S15 la confirmación del reenvío NO se aplicó (el estado cambió): no pisa la respuesta del cliente");
    check(q(`select status || '/' || coalesce(contact_email,'') from hostal_quotes where id = ${qid}`) === "aceptada/ana@example.invalid", "S15 la cotización quedó aceptada y con el destinatario original");
}
// S2 CONTROL: sin el trigger, el patrón actual «consultar y luego insertar» SÍ doble-reserva (demuestra que el riesgo es real)
{
    q(`alter table hostal_reservations disable trigger hostal_reservations_inventory_guard_trg`);
    const pattern = (code) => `set role service_role; begin; select count(*) from hostal_reservations where room_id=${room("C3")} and check_in<current_date+522 and current_date+520<check_out; select pg_sleep(1.2); insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('${code}','pending',current_date+520,current_date+522,1,0,${room("C3")},'INTERNAL'); commit;`;
    await Promise.all([session("A", pattern("S2-A")), session("B", pattern("S2-B"), 150)]);
    check(q(holders("C3", 520)) === "2", "S2 CONTROL (sin trigger): el patrón actual deja DOS reservas en la misma habitación y noches (la carrera existe hoy)");
    q(`alter table hostal_reservations enable trigger hostal_reservations_inventory_guard_trg`);
    // misma carrera CON el trigger (habitación C4)
    const pattern2 = (code) => pattern(code).replaceAll(room("C3"), room("C4"));
    const [x, y] = await Promise.all([session("A", pattern2("S2-C")), session("B", pattern2("S2-D"), 150)]);
    check(q(holders("C4", 520)) === "1" && (/23P01/.test(x.err) || /23P01/.test(y.err)), "S2 CON trigger: el mismo patrón deja UNA sola reserva; la otra falla con 23P01");
}
// S3: aceptar y rechazar SIMULTÁNEOS con el mismo enlace
{
    const qid = q(`select lb_quote('enviada')`);
    q(`select hostal_quote_issue_link(${qid}, lb_h('s3'), lb_h('v-s3'), lb_h('x'), now()+interval '30 days')`);
    const dec = (d, hold) => `set role service_role; begin; select hostal_quote_record_decision(lb_h('s3'), lb_h('v-s3'), '${d}')::text; ${hold ? "select pg_sleep(1.5);" : ""} commit;`;
    const [a, b] = await Promise.all([session("aceptar", dec("aceptar", true)), session("rechazar", dec("rechazar", false), 400)]);
    check(a.out.includes('"registrada"') && b.out.includes('"ya_respondida"') && b.out.includes('"aceptar"'), "S3 gana quien llegó primero («registrada»); el otro recibe «ya respondida: aceptar»");
    check(q(`select count(*) from hostal_quote_events where quote_id=${qid} and type like 'aceptada%' or quote_id=${qid} and type like 'rechazada%'`) === "1", "S3 un solo evento de decisión");
    check(q(`select status from hostal_quotes where id=${qid}`) === "aceptada", "S3 estado final coherente: aceptada");
}
// S4: dos conversiones simultáneas de la MISMA cotización
{
    const qid = accepted(530, one);
    const call = (hold) => `set role service_role; begin; select lb_gen(${qid}, ${items(qid, "C1", 530)})->>'result'; ${hold ? "select pg_sleep(1.5);" : ""} commit;`;
    const [a, b] = await Promise.all([session("A", call(true)), session("B", call(false), 400)]);
    check(a.out === "generadas" && b.out === "ya_generadas", "S4 una genera y la otra recibe «ya_generadas»");
    check(q(`select count(*) from hostal_reservations where quote_id=${qid}`) === "1", "S4 exactamente una reserva vinculada (sin duplicados)");
}
// S5: conversión vs solicitud PÚBLICA por la única habitación matrimonial
{
    const qid = accepted(540, '[{"occupancy":"doble","rooms":1,"nights":2}]');
    // la 401 (otra matrimonial) queda ocupada: la única libre es C5, la que toma la conversión
    q(`insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('S5-BLOQUEO','confirmed',current_date+540,current_date+542,1,0,(select id from hostal_rooms where code='401'),'INTERNAL')`);
    const [a, b] = await Promise.all([
        session("conversion", `begin; set role service_role; select lb_gen(${qid}, ${items(qid, "C5", 540)})->>'result'; select pg_sleep(1.5); commit;`),
        session("publica", `set role service_role; select * from hostal_public_create_request(current_date+540, current_date+542, 'matrimonial', 2, 0, 'Cliente Web Ficticio', 'web@example.invalid', null, null);`, 400),
    ]);
    check(a.out === "generadas" && /NO_DISPONIBLE/.test(b.err), "S5 la solicitud pública vio la habitación ya tomada por la conversión (NO_DISPONIBLE)");
    check(q(holders("C5", 540)) === "1", "S5 una sola reserva en la habitación matrimonial");
}
// S6: conversión que FALLA a mitad mientras otra sesión espera: el candado se libera y no quedan reservas parciales
{
    const qid = accepted(550, '[{"occupancy":"doble","rooms":2,"nights":2}]');
    const num = q(`select lpad(number::text,4,'0') from hostal_quotes where id=${qid}`);
    q(`insert into hostal_reservations (code,status,check_in,check_out,adults,children,room_id,fulfillment_type) values ('COT${num}-02','pending',current_date+900,current_date+901,1,0,${room("C5")},'INTERNAL')`);
    const two = `jsonb_build_array(lb_item('L0-R0-S0', ${room("C1")}, lb_guest('FICT-001'), lb_d(550), lb_d(552), 2, 50000, 59500), lb_item('L0-R1-S0', ${room("C2")}, lb_guest('FICT-002'), lb_d(550), lb_d(552), 2, 50000, 59500))`;
    const [a, b] = await Promise.all([
        session("falla", `begin; set role service_role; select lb_gen(${qid}, ${two}); select pg_sleep(1.5); commit;`),
        session("manual", manual("S6-MANUAL", "C1", 550), 500),
    ]);
    check(/23505/.test(a.err), "S6 la conversión falló a mitad (código duplicado)");
    check(q(`select count(*) from hostal_reservations where quote_id=${qid}`) === "0", "S6 ninguna reserva parcial de la conversión fallida");
    check(b.err === "" || !/ERROR/.test(b.err), "S6 la reserva manual posterior SÍ pudo registrarse (la transacción fallida liberó el candado y la habitación)");
}

console.log(`\nResultado: ${passed} comprobaciones correctas, ${failed} fallidas`);
process.exit(failed ? 1 : 0);

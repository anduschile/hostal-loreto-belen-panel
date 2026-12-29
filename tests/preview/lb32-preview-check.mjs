// LB-COORD-36 — verificador AUTOMÁTICO de LB-32 contra un Preview protegido conectado al proyecto de PRUEBAS (usuarios sintéticos).
//   PREVIEW_URL=https://<preview>.vercel.app  SUPABASE_URL=https://fswcpfscdanufxqlubut.supabase.co  SUPABASE_ANON_KEY=...
//   CREDS_FILE=/ruta/lb32_testing_creds.json  [VERCEL_COOKIE="_vercel_jwt=..."]   node tests/preview/lb32-preview-check.mjs
// Seguridad: se niega a correr si SUPABASE_URL no es el proyecto de pruebas. No crea reservas ni envía correos. Escribe SOLO en
// tarifas sintéticas del proyecto de pruebas (y las restaura). Salida 0 = todo verificado.
import { createServerClient } from "@supabase/ssr";
import { readFileSync } from "node:fs";

const TESTING_REF = "fswcpfscdanufxqlubut";
const { PREVIEW_URL, SUPABASE_URL, SUPABASE_ANON_KEY, CREDS_FILE, VERCEL_COOKIE = "" } = process.env;
if (!PREVIEW_URL || !SUPABASE_URL || !SUPABASE_ANON_KEY || !CREDS_FILE) { console.error("NO EJECUTADO: faltan variables."); process.exit(3); }
if (!SUPABASE_URL.includes(TESTING_REF)) { console.error("ABORTADO: SUPABASE_URL no es el proyecto de pruebas."); process.exit(2); }
const creds = JSON.parse(readFileSync(CREDS_FILE, "utf8"));
let ok = 0, bad = 0;
const check = (c, m) => { if (c) { ok++; console.log(`  ok  - ${m}`); } else { bad++; console.error(`  ✖ FALLÓ - ${m}`); } };

async function sessionCookie(c) {
    const jar = new Map();
    const sb = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (l) => l.forEach(({ name, value }) => jar.set(name, value)) } });
    const { error } = await sb.auth.signInWithPassword({ email: c.email, password: c.password });
    if (error) throw new Error(`login ${c.role}: ${error.message}`);
    return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}
const req = (cookie) => (method, path, body) => fetch(PREVIEW_URL + path, {
    method, redirect: "manual", headers: { cookie: [cookie, VERCEL_COOKIE].filter(Boolean).join("; "), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const denied = (r) => r.status === 403 || r.status === 401 || (r.status >= 300 && r.status < 400);

const who = {};
for (const c of creds) who[c.role] = req(await sessionCookie(c));

console.log("— identidad del entorno: las sesiones sintéticas solo existen en el proyecto de pruebas —");
{ const r = await who.superadmin("GET", "/api/me"); const j = await r.json().catch(() => ({})); check(r.status === 200 && JSON.stringify(j).includes("superadmin"), "el Preview reconoce al superadmin sintético (por lo tanto usa la base de pruebas)"); }

console.log("— navegación y páginas —");
for (const [role, path, expectOk] of [["recepcion", "/panel/cotizaciones/tarifas", false], ["recepcion", "/panel/cotizaciones/tarifas-publicas", false], ["recepcion", "/panel/usuarios", false], ["recepcion", "/panel/mi-cuenta", true],
    ["supervisor", "/panel/cotizaciones/tarifas", true], ["supervisor", "/panel/cotizaciones/tarifas-publicas", true], ["supervisor", "/panel/usuarios", false], ["supervisor", "/panel/auditoria", false], ["supervisor", "/panel/mi-cuenta", true],
    ["superadmin", "/panel/usuarios", true], ["superadmin", "/panel/cotizaciones/tarifas", true], ["superadmin", "/panel/mi-cuenta", true]]) {
    const r = await who[role]("GET", path); const body = r.status === 200 ? await r.text() : ""; const redirected = denied(r) || /NEXT_REDIRECT;[a-z]+;\/(panel|login)/.test(body); /* Next transmite el redirect() de servidor dentro de un 200 */
    check(expectOk ? r.status === 200 && !redirected : redirected || r.status === 404, `${role} ${expectOk ? "accede a" : "NO accede a"} ${path} (HTTP ${r.status}${redirected ? ", redirigido" : ""})`);
}

console.log("— usuarios y credenciales (servidor) —");
for (const role of ["recepcion", "supervisor"]) {
    check(denied(await who[role]("GET", "/api/users")), `${role}: GET /api/users rechazado`);
    check(denied(await who[role]("POST", "/api/users", { email: "x@prueba.invalid", password: "x".repeat(14), full_name: "X", role: "superadmin" })), `${role}: crear usuario rechazado`);
}
check((await who.superadmin("GET", "/api/users")).status === 200, "superadmin: GET /api/users permitido");

console.log("— OTA: configuración y sincronización manual (servidor) —");
for (const role of ["supervisor", "recepcion"]) {
    check(denied(await who[role]("POST", "/api/ical/sync")), `${role}: sincronización manual total rechazada`);
    check(denied(await who[role]("POST", "/api/ical/calendars/1/sync")), `${role}: sincronización manual de un calendario rechazada`);
}
for (const role of ["supervisor", "recepcion"]) check(denied(await who[role]("POST", "/api/ical/calendars", { room_id: 1, channel: "booking" })), `${role}: configuración de calendarios (ical:admin) rechazada`);
for (const role of ["superadmin"]) { const r = await who[role]("POST", "/api/ical/sync"); check(r.status !== 403 && r.status !== 401, `${role}: pasa la guarda de permisos (HTTP ${r.status}; en el Preview la sincronización está apagada)`); }

console.log("— tarifas del cotizador: acceso, versión concurrente e historial —");
check(denied(await who.recepcion("GET", "/api/quote-rates")), "recepción: tarifas del cotizador rechazadas");
check(denied(await who.recepcion("PUT", "/api/quote-rates", { doble: 1, expected: {} })), "recepción: no modifica tarifas del cotizador");
const r0 = await who.supervisor("GET", "/api/quote-rates?history=1"); const j0 = await r0.json(); check(r0.status === 200 && j0.ok, "supervisor: lee tarifas del cotizador e historial");
const cur = j0.data; const orig = { single: cur.single, doble: cur.doble, triple: cur.triple, cuadruple: cur.cuadruple };
const noExp = await who.supervisor("PUT", "/api/quote-rates", { doble: orig.doble + 1000 }); check(noExp.status === 428, "sin versión vista: 428");
const stale = await who.supervisor("PUT", "/api/quote-rates", { doble: orig.doble + 1000, expected: { ...orig, doble: orig.doble + 7 } }); check(stale.status === 409, "versión vista desactualizada: 409 (otra persona cambió)");
const a = who.supervisor("PUT", "/api/quote-rates", { doble: orig.doble + 1000, expected: orig }), b = who.superadmin("PUT", "/api/quote-rates", { doble: orig.doble + 2000, expected: orig });
const [ra, rb] = await Promise.all([a, b]); const codes = [ra.status, rb.status].sort();
check(codes[0] === 200 && codes[1] === 409, `dos personas guardan a la vez con la misma versión: una gana y la otra recibe conflicto (${codes.join("/")})`);
const h = await (await who.supervisor("GET", "/api/quote-rates?history=1")).json(); check(Array.isArray(h.history) && h.history.length >= 1 && h.history[0].actor, "el historial registra al responsable");
const now = await (await who.supervisor("GET", "/api/quote-rates")).json();
const back = await who.supervisor("PUT", "/api/quote-rates", { ...orig, expected: { single: now.data.single, doble: now.data.doble, triple: now.data.triple, cuadruple: now.data.cuadruple } });
check(back.status === 200, "tarifas sintéticas restauradas a su valor original");

console.log("— tarifa oficial —");
check(denied(await who.recepcion("PUT", "/api/public-rates", { room_type: "doble", rate_clp: 1, expected_rate_clp: 1 })), "recepción: no modifica la tarifa oficial");
check(denied(await who.supervisor("DELETE", "/api/public-rates?room_type=doble")) || denied(await who.supervisor("PUT", "/api/public-rates", { room_type: "doble", rate_clp: null, expected_rate_clp: 1 })), "supervisor: no puede retirar una tarifa oficial (publicrates:clear)");

console.log(`\n${bad ? "FALLÓ" : "OK"} · ${ok} comprobaciones ok, ${bad} fallidas`);
process.exit(bad ? 1 : 0);

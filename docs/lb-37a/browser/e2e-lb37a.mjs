// LB-37A / PANEL-48A — recorrido de navegador (Playwright + Chromium) contra la app real, el puente ficticio y PostgreSQL local descartable
// con las migraciones LB-35, LB-36 y LB-37A. Datos 100 % ficticios. Sin correos, sin iCal real, sin Supabase.
//
//   LB_BASE=http://127.0.0.1:3037 LB_BRIDGE=http://127.0.0.1:54399 LB_CHROME=<ruta/chrome.exe> [LB_PLAYWRIGHT_CORE=<ruta/playwright-core/index.mjs>] node e2e-lb37a.mjs
// Corrige PANEL-48: (8e) usaba como destino la habitación 109, que el paso 4 ya había ocupado con R101 en las mismas fechas (rechazo CORRECTO de la base,
// dato de prueba mal elegido). Ahora 8e traslada R102 a la hab. 110, libre en la semilla. Y la comprobación de Booking usa un nombre de huésped único.
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import path from "node:path";
const pw = process.env.LB_PLAYWRIGHT_CORE ? await import(pathToFileURL(process.env.LB_PLAYWRIGHT_CORE).href) : await import("playwright-core");
const { chromium } = pw;
const BASE = process.env.LB_BASE || "http://127.0.0.1:3037", BRIDGE = process.env.LB_BRIDGE || "http://127.0.0.1:54399";
const SHOTS = process.env.LB_SHOTS || path.join(import.meta.dirname, "..", "capturas"); fs.mkdirSync(SHOTS, { recursive: true });
const ctl = (b) => fetch(BRIDGE + "/__control", { method: "POST", body: JSON.stringify(b) }).then((r) => r.json());
const pg = async (q) => (await (await fetch(BRIDGE + "/__sql", { method: "POST", body: JSON.stringify({ q }) })).json()).out;
const row = async (id) => JSON.parse(await pg(`select row_to_json(r) from hostal_reservations r where id=${id}`));
const overlaps = async () => Number(await pg(`select count(*) from hostal_reservations a join hostal_reservations b on a.room_id=b.room_id and a.id<b.id where a.status not in ('cancelled','cancelada','rechazada','checked_out','salida') and b.status not in ('cancelled','cancelada','rechazada','checked_out','salida') and a.check_in<b.check_out and b.check_in<a.check_out`));
let pass = 0, fail = 0; const check = (n, ok, x = "") => { ok ? pass++ : fail++; console.log((ok ? "PASS " : "FAIL ") + n, x); };
const browser = await chromium.launch({ executablePath: process.env.LB_CHROME });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "es-CL" }); const page = await ctx.newPage(); page.setDefaultTimeout(120000);
await ctl({ role: "recepcion", staleReads: false });
if ((await row(107)).status !== "pending" || (await row(101)).room_id !== 1) { console.error("La base no está en el estado de la semilla (docs/lb-37a/browser/seed-demo.sql): reinícela antes de correr este guion."); process.exit(2); }

// 1 login real por formulario
await page.goto(BASE + "/login", { waitUntil: "load" });
await page.fill('input[name="email"]', "recepcion@ficticio.test"); await page.fill('input[type="password"]', "demo-lb37"); await page.click('button[type="submit"]');
await page.waitForURL(/\/panel/, { waitUntil: "commit", timeout: 120000 }); check("1 login con usuario ficticio -> /panel", true, page.url());
// 2 calendario
await page.waitForLoadState("load").catch(() => {}); await page.waitForTimeout(8000);
const openCal = async () => { for (let i = 0; i < 4; i++) { try { await page.goto(BASE + "/panel/calendario", { waitUntil: "load" }); break; } catch { await page.waitForTimeout(5000); } } await page.waitForSelector('[data-room-id="1"]'); await page.waitForFunction(() => document.querySelectorAll("div[draggable]").length > 0); await page.waitForTimeout(500); };
await openCal();
check("2 calendario: 10 filas de habitación", (await page.locator("[data-room-id]").count()) === 10);
const block = (n) => page.locator("div[draggable]").filter({ hasText: n }).first();
async function dnd(name, roomId) { const dt = await page.evaluateHandle(() => new DataTransfer()); await block(name).dispatchEvent("dragstart", { dataTransfer: dt }); await page.waitForFunction(() => document.querySelector('[data-drop-state="ok"],[data-drop-state="blocked"]')); const r = page.locator(`[data-room-id="${roomId}"]`); await r.dispatchEvent("dragover", { dataTransfer: dt }); await r.dispatchEvent("drop", { dataTransfer: dt }); await block(name).dispatchEvent("dragend", { dataTransfer: dt }); }
check("3 reserva R101 (Pedro Ficticio) visible y arrastrable", (await block("Pedro Ficticio").count()) === 1);
await page.screenshot({ path: path.join(SHOTS, "01-calendario.png") });

// 5 destino ocupado (hab 103 con R103 del 7 al 10)
await dnd("Pedro Ficticio", 3); await page.waitForSelector('[data-testid="move-blocked"]');
check("5 destino ocupado: bloqueo y Confirmar deshabilitado", await page.locator('[data-testid="move-confirm"]').isDisabled());
await page.screenshot({ path: path.join(SHOTS, "02-destino-ocupado.png") });
await page.click('[data-testid="move-cancel"]'); check("5b cancelar: BD sin cambios", (await row(101)).room_id === 1);
// 4 traslado válido R101 -> 109
const before = await row(101);
await dnd("Pedro Ficticio", 9); await page.waitForSelector('[data-testid="move-summary"]'); await page.waitForFunction(() => !document.querySelector('[data-testid="move-confirm"]').disabled);
await page.screenshot({ path: path.join(SHOTS, "03-confirmacion-valida.png") });
await page.click('[data-testid="move-confirm"]'); await page.waitForSelector('[data-testid="move-dialog"]', { state: "detached" }); await page.waitForTimeout(800);
const a = await row(101); check("4 traslado confirmado: room_id 1 -> 9 (RPC atómico en PostgreSQL)", a.room_id === 9);
check("7 fechas/huésped/empresa/estado/adultos/tarifa conservados", ["check_in", "check_out", "guest_id", "company_id", "status", "adults", "total_price", "code"].every((k) => a[k] === before[k]));
check("7b nota original conservada + auditoría", a.notes.startsWith("Nota original 101") && /Traslado de habitaci/.test(a.notes), a.notes.replace(/\n/g, " | "));
await page.reload({ waitUntil: "load" }); await page.waitForSelector('[data-room-id="9"]'); await page.waitForFunction(() => document.querySelectorAll("div[draggable]").length > 0); await page.waitForTimeout(500);
check("6 tras recargar: la reserva aparece en Hab 109", (await page.locator('[data-room-id="9"]').innerText()).includes("Pedro Ficticio") && !(await page.locator('[data-room-id="1"]').innerText()).includes("Pedro Ficticio"));
await page.screenshot({ path: path.join(SHOTS, "04-despues-del-traslado.png") });

// 8 atomicidad: API directa, estado esperado obsoleto y destinos inválidos
const api = async (m, u, b) => { const r = await page.request.fetch(BASE + u, { method: m, data: b ? JSON.stringify(b) : undefined, headers: { "content-type": "application/json" } }); let j = null; try { j = await r.json(); } catch {} return { s: r.status(), j }; };
const occ = await api("POST", "/api/reservations/102/move", { room_id: 3 }); check("8a API: destino ocupado rechazado (409) y sin escribir", occ.s === 409 && (await row(102)).room_id === 2, JSON.stringify(occ));
const arch = await api("POST", "/api/reservations/102/move", { room_id: 8 }); check("8b API: habitación archivada rechazada y sin escribir", arch.s >= 400 && (await row(102)).room_id === 2, JSON.stringify(arch));
const ext = await api("POST", "/api/reservations/105/move", { room_id: 10 }); check("8c API: reserva importada de Booking (R105) no se traslada (a una habitación LIBRE)", ext.s >= 400 && (await row(105)).room_id === 5, JSON.stringify(ext));
const sql1 = await pg(`select public.hostal_move_reservation(102,10,1,'2026-12-09','2026-12-12','x')::text`); check("8d RPC con estado esperado obsoleto (hab 1 en vez de 2) falla cerrado", /"ok": ?false/.test(sql1) && (await row(102)).room_id === 2, sql1);
const sql2 = await pg(`select public.hostal_move_reservation(102,10,2,'2026-12-09','2026-12-12','x')::text`); check("8e RPC válido (R102 -> hab 110, libre): ok y una sola transacción", /"ok": ?true/.test(sql2) && (await row(102)).room_id === 10, sql2);
check("8f tras 8e no quedan solapamientos en toda la base", (await overlaps()) === 0);

// 9 Reservas importadas de Booking: comprobación VISUAL con identificadores inequívocos
await openCal();
const imported = page.locator("div.group.rounded-r-md").filter({ hasText: "Bloqueo Booking Importado" });
const web = page.locator("div.group.rounded-r-md").filter({ hasText: "Solicitud Web Pendiente" });
check("9a el bloque de la reserva importada (R105, «Bloqueo Booking Importado») SÍ aparece en el calendario (exactamente 1)", (await imported.count()) === 1, `n=${await imported.count()}`);
check("9b ese bloque NO es arrastrable (sin atributo draggable)", (await imported.first().getAttribute("draggable")) === null);
check("9c ese bloque NO ofrece el botón «Trasladar»", (await imported.first().locator('[data-testid="move-reservation-btn"]').count()) === 0);
await imported.first().dispatchEvent("dragstart", { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) }); await page.waitForTimeout(600);
check("9d intentar arrastrarlo no inicia ningún traslado (ninguna fila queda ok/blocked)", (await page.locator('[data-drop-state="ok"],[data-drop-state="blocked"]').count()) === 0 && (await page.locator('[data-testid="move-dialog"]').count()) === 0);
check("9e CONTROL positivo: la reserva web «Solicitud Web Pendiente» (R107) SÍ es arrastrable y tiene botón", (await web.count()) === 1 && (await web.first().getAttribute("draggable")) === "true" && (await web.first().locator('[data-testid="move-reservation-btn"]').count()) === 1);
check("9f la reserva importada sigue en la hab. 105 de la base", (await row(105)).room_id === 5 && (await row(105)).source === "ical:booking");
await imported.first().scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, "05-booking-no-trasladable.png") });

// 10 H4 de extremo a extremo: la base decide aunque la validación previa de la aplicación se quede vieja
const nowRes = async () => Number(await pg("select count(*) from hostal_reservations"));
const man = { guest_id: 1, check_in: "2026-12-08", check_out: "2026-12-09", status: "confirmed", adults: 1, children: 0, total_price: 1, fulfillment_type: "INTERNAL", source: "manual" };
let n0 = await nowRes();
const m1 = await api("POST", "/api/reservations", { ...man, room_id: 3 }); check("10a alta manual sobre hab. ocupada: la validación de la aplicación responde 409 y no escribe", m1.s === 409 && m1.j?.error === "habitacion_ocupada" && (await nowRes()) === n0, JSON.stringify(m1.j).slice(0, 120));
await ctl({ staleReads: true });
const m2 = await api("POST", "/api/reservations", { ...man, room_id: 3 }); check("10b CARRERA: la validación previa llega vieja (no ve el cruce) -> el trigger de la BASE rechaza: 409 habitacion_ocupada y no escribe", m2.s === 409 && m2.j?.error === "habitacion_ocupada" && (await nowRes()) === n0 && (await overlaps()) === 0, JSON.stringify(m2.j).slice(0, 160));
const m3 = await api("PUT", "/api/reservations", { ...man, id: 106, room_id: 3, check_in: "2026-12-08", check_out: "2026-12-09" }); check("10c CARRERA en edición manual (cambio de habitación/fechas): rechazada por la base, la reserva no se mueve", m3.s === 409 && (await row(106)).room_id === 6, JSON.stringify(m3.j).slice(0, 120));
const m4 = await api("PATCH", "/api/reservations/107/status", { status: "cancelled" }); check("10d cancelar (estado que no ocupa) no se valida ni se bloquea", m4.s === 200 && (await row(107)).status === "cancelled", `HTTP ${m4.s}`);
const m5 = await api("PATCH", "/api/reservations/107/status", { status: "confirmed" }); check("10e reactivar sobre hab. libre se permite", m5.s === 200 && (await row(107)).status === "confirmed", `HTTP ${m5.s}`);
await pg("update hostal_reservations set status='cancelled' where id=107"); await pg("insert into hostal_reservations (id, code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type) values (900,'R900','confirmed','manual','2026-12-12','2026-12-13',1,1,0,7,1,'INTERNAL')");
const m6 = await api("PATCH", "/api/reservations/107/status", { status: "confirmed" }); check("10f CARRERA al reactivar: ya hay otra reserva en esa habitación y fechas -> la base lo rechaza (409), sigue cancelada", m6.s === 409 && (await row(107)).status === "cancelled", JSON.stringify(m6.j).slice(0, 120));
await ctl({ staleReads: false });
// autorización de solapamiento
n0 = await nowRes();
const m7 = await api("POST", "/api/reservations", { ...man, room_id: 3, allow_overlap: true }); check("10g recepción NO puede forzar el solapamiento con allow_overlap (409)", m7.s === 409 && (await nowRes()) === n0, `HTTP ${m7.s}`);
await ctl({ role: "superadmin" });
const m8 = await api("POST", "/api/reservations", { ...man, room_id: 3, allow_overlap: true }); check("10h superadmin con solapamiento autorizado: se guarda por la función autorizada y queda la nota", m8.s === 200 && /Solapamiento autorizado por/.test(m8.j?.data?.notes ?? ""), `HTTP ${m8.s} ${m8.j?.data?.notes ?? JSON.stringify(m8.j)}`);
await ctl({ role: "recepcion" });
check("10i el solapamiento autorizado es el único cruce de la base (1) — los rechazados no escribieron", (await overlaps()) === 1, `solapamientos=${await overlaps()}`);

await openCal(); await page.locator('[data-room-id="3"]').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, "06-solapamiento-autorizado-marcado.png") });
check("10j el calendario marca como «Solapada» las dos reservas del cruce autorizado", (await page.locator('[data-room-id="3"]').innerText()).includes("Solapada"));

// 11 LB-37B (PANEL-48B): origen manipulado, hold vencido y auditoría de excepciones, de extremo a extremo
console.log("\n-- LB-37B --");
n0 = await nowRes();
const o1 = await api("POST", "/api/reservations", { ...man, room_id: 10, source: "ical:booking" });
check("11a alta manual con source='ical:booking' (hab. libre): 403 origen_reservado y no escribe", o1.s === 403 && o1.j?.error === "origen_reservado" && (await nowRes()) === n0, JSON.stringify(o1.j).slice(0, 100));
await ctl({ staleReads: true });
const o2 = await api("POST", "/api/reservations", { ...man, room_id: 3, source: "ICAL:booking", allow_overlap: true });
check("11b mismo intento sobre una habitación OCUPADA, con allow_overlap y la validación previa vieja: sigue rechazado, no eludió el solapamiento", o2.s === 403 && (await nowRes()) === n0 && (await overlaps()) === 1, `HTTP ${o2.s} solapamientos=${await overlaps()}`);
await ctl({ staleReads: false });
const bridgeDirect = await fetch(BRIDGE + "/rest/v1/hostal_reservations", { method: "POST", headers: { "content-type": "application/json", accept: "application/vnd.pgrst.object+json" }, body: JSON.stringify({ code: "TAMPER1", status: "confirmed", source: "ical:booking", check_in: "2026-12-08", check_out: "2026-12-09", nights: 1, adults: 1, children: 0, room_id: 10, total_price: 1, fulfillment_type: "INTERNAL" }) });
check("11c ESCRITURA DIRECTA a la base saltándose la ruta de la aplicación con source='ical:booking': la BASE la rechaza (403, origen_reservado)", bridgeDirect.status === 403 && /origen_reservado/.test(await bridgeDirect.text()) && (await nowRes()) === n0, `HTTP ${bridgeDirect.status}`);
const o3 = await api("PUT", "/api/reservations", { ...man, guest_id: 5, id: 105, room_id: 5, status: "blocked", source: "manual", check_in: "2026-12-09", check_out: "2026-12-11" });
check("11d editar la reserva importada R105 poniéndole source='manual' (para volverla trasladable): 403 y el origen sigue 'ical:booking'", o3.s === 403 && (await row(105)).source === "ical:booking", `HTTP ${o3.s}`);
const o4 = await api("PUT", "/api/reservations", { ...man, guest_id: 5, id: 105, room_id: 5, status: "blocked", source: null, check_in: "2026-12-09", check_out: "2026-12-11" });
check("11e un PUT que omite el origen de la reserva importada NO lo borra: se conserva 'ical:booking'", o4.s === 200 && (await row(105)).source === "ical:booking", `HTTP ${o4.s}`);
await openCal();
const imported2 = page.locator("div.group.rounded-r-md").filter({ hasText: "Bloqueo Booking Importado" });
check("11f tras los intentos, el bloque de Booking sigue sin ser arrastrable ni ofrecer «Trasladar»", (await imported2.count()) === 1 && (await imported2.first().getAttribute("draggable")) === null && (await imported2.first().locator('[data-testid="move-reservation-btn"]').count()) === 0);
const mvB = await api("POST", "/api/reservations/105/move", { room_id: 10 });
check("11g la API de traslado sigue rechazando la reserva importada aunque el destino esté libre", mvB.s >= 400 && (await row(105)).room_id === 5, `HTTP ${mvB.s} ${JSON.stringify(mvB.j).slice(0, 80)}`);
// hold vencido
await pg("update hostal_reservations set status='pending', hold_expires_at = now() - interval '3 hours', source='web' where id=107");
check("11h preparación: R107 es una solicitud web con hold VENCIDO y la hab. 107 fue vendida después (R900 confirmada, mismas fechas)", (await row(107)).status === "pending" && (await row(900)).status === "confirmed");
const h1 = await api("PATCH", "/api/reservations/107/status", { status: "confirmed" });
check("11i confirmar el hold vencido con la habitación ocupada después: 409 habitacion_ocupada y sigue 'pending'", h1.s === 409 && h1.j?.error === "habitacion_ocupada" && (await row(107)).status === "pending", `HTTP ${h1.s}`);
await ctl({ staleReads: true });
const h2 = await api("PATCH", "/api/reservations/107/status", { status: "confirmed" });
check("11j CARRERA: aunque la validación previa llegue vieja, la BASE rechaza la confirmación (409) y sigue 'pending'", h2.s === 409 && (await row(107)).status === "pending", `HTTP ${h2.s}`);
await ctl({ staleReads: false });
await pg("update hostal_reservations set status='cancelled' where id=900");
const h3 = await api("PATCH", "/api/reservations/107/status", { status: "confirmed" });
check("11k hold vencido con la habitación todavía libre: la confirmación prospera y limpia el hold", h3.s === 200 && (await row(107)).status === "confirmed" && (await row(107)).hold_expires_at === null, `HTTP ${h3.s}`);
// auditoría de la excepción autorizada (10h)
const aud = JSON.parse(await pg("select json_build_object('n', count(*), 'actor', min(actor), 'op', min(op)) from hostal_reservation_overlap_audit"));
check("11l la excepción autorizada de 10h dejó UN registro de auditoría en la base (actor de la sesión, operación)", aud.n === 1 && /ficticio\.test/.test(aud.actor ?? "") && aud.op === "INSERT", JSON.stringify(aud));
check("11m los rechazos no dejaron registros de auditoría ni filas (solo la excepción autorizada)", (await overlaps()) === 1);

console.log(`\nRESULTADO: ${pass} correctas, ${fail} fallidas`); await browser.close(); process.exit(fail ? 1 : 0);

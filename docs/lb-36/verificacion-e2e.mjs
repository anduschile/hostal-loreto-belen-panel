import { chromium } from "playwright-core";
import fs from "node:fs";
const S = "C:/Users/joseu/AppData/Local/Temp/claude/s/583370433996/scratchpad";
const OUT = "d:/2026/Paginas Webs 2026/Loreto Belen/App-Hostal/hostal-app-lb36/docs/lb-36/capturas";
fs.mkdirSync(OUT, { recursive: true });
const BASE = "http://localhost:3036", FAKE = "http://127.0.0.1:54399";
const results = []; const check = (name, ok, extra="") => { results.push({name, ok}); console.log((ok?"PASS":"FAIL"), name, extra); };
const ctl = (b) => fetch(FAKE+"/__control",{method:"POST",body:JSON.stringify(b)}).then(r=>r.json());
const st = () => fetch(FAKE+"/__state").then(r=>r.json());
const resRow = async (id) => (await st()).res.find(r=>r.id===id);
const session = { access_token:"fake.access.token", refresh_token:"r", expires_at: Math.floor(Date.now()/1000)+86400, expires_in:86400, token_type:"bearer", user:{id:"11111111-aaaa-bbbb-cccc-222222222222",aud:"authenticated",email:"recepcion@ficticio.test"} };
const cookie = { name:"sb-127-auth-token", value:"base64-"+Buffer.from(JSON.stringify(session)).toString("base64url"), domain:"localhost", path:"/" };
const browser = await chromium.launch({ executablePath:"C:/Users/joseu/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe" });

async function open(viewport, touch=false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, locale:"es-CL" });
  await ctx.addCookies([cookie]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(120000); await page.goto(BASE+"/panel/calendario", { waitUntil:"load", timeout:240000 });
  await page.waitForSelector('[data-room-id="1"]', { timeout: 60000 }); await page.waitForFunction(() => document.querySelectorAll("div[draggable]").length > 0, null, { timeout: 60000 }); await page.waitForTimeout(500);
  return { ctx, page };
}
const block = (page, name) => page.locator("div[draggable]").filter({ hasText: name }).first();
async function dnd(page, name, roomId, { drop = true, shot } = {}) {
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await block(page, name).dispatchEvent("dragstart", { dataTransfer: dt });
  await page.waitForFunction(() => document.querySelector('[data-drop-state="ok"], [data-drop-state="blocked"]'), null, { timeout: 15000 });
  if (shot) await page.screenshot({ path: `${OUT}/${shot}` });
  const row = page.locator(`[data-room-id="${roomId}"]`);
  await row.dispatchEvent("dragover", { dataTransfer: dt });
  if (drop) { await row.dispatchEvent("drop", { dataTransfer: dt }); await block(page, name).dispatchEvent("dragend", { dataTransfer: dt }); }
  return dt;
}

// ---------- ESCRITORIO ----------
let { ctx, page } = await open({ width: 1440, height: 900 });
await page.screenshot({ path: `${OUT}/01-calendario-escritorio.png` });
const states = async () => page.$$eval("[data-room-id]", els => Object.fromEntries(els.map(e => [e.getAttribute("data-room-id"), e.getAttribute("data-drop-state")])));

// Reserva importada y bloqueada: no arrastrable
check("reserva importada de canal (Booking) NO es arrastrable", (await page.locator("div[draggable]").filter({ hasText: "Canal Booking" }).count()) === 0);
// Derivaciones: no es destino
// Arrastre de R101 (Pedro, hab 101, 8-11 dic, 2 pax)
await dnd(page, "Pedro Ficticio", 3, { drop: false, shot: "02-arrastre-disponibles-y-conflictos.png" });
let s = await states();
check("durante el arrastre: origen marcado", s["1"] === "source", JSON.stringify(s));
check("habitación libre = verde (109)", s["9"] === "ok");
check("habitación ocupada = rojo (103, 102, 104)", s["3"] === "blocked" && s["2"] === "blocked" && s["4"] === "blocked");
check("mantenimiento / fuera de servicio / archivada / capacidad = rojo (106,107,108,105)", ["6","7","8","5"].every(k => s[k] === "blocked"));
const title3 = await page.locator('[data-room-id="3"]').getAttribute("title");
check("tooltip de motivo en fila ocupada", /ocupada/i.test(title3 ?? ""), title3);
await page.dispatchEvent("body", "dragend");
await page.locator("div[draggable]").first().dispatchEvent("dragend");

// Soltar sobre habitación ocupada -> diálogo con bloqueo, sin confirmar
await dnd(page, "Pedro Ficticio", 3);
await page.waitForSelector('[data-testid="move-blocked"]');
await page.screenshot({ path: `${OUT}/03-confirmacion-conflicto.png` });
check("diálogo: habitación ocupada bloquea y 'Confirmar' deshabilitado", await page.locator('[data-testid="move-confirm"]').isDisabled());
check("diálogo muestra la reserva en conflicto (R106)", (await page.locator('[data-testid="move-blocked"]').innerText()).includes("R106"));
await page.click('[data-testid="move-cancel"]');
let r101 = await resRow(101);
check("cancelar la confirmación: nada cambia en el servidor", r101.room_id === 1 && r101.notes === "Nota original 101");

// Traslado válido por arrastre: R102 (Ana, 1 pax, hab 102) -> hab 109 (cap 3)
const before102 = { ...(await resRow(102)) };
await dnd(page, "Ana Prueba", 9);
await page.waitForSelector('[data-testid="move-summary"]');
await page.waitForFunction(() => !document.querySelector('[data-testid="move-confirm"]').disabled);
await page.screenshot({ path: `${OUT}/04-confirmacion-valida.png` });
const summary = await page.locator('[data-testid="move-summary"]').innerText();
check("diálogo muestra habitación anterior y nueva", summary.includes("Hab 102") && summary.includes("Hab 109"), summary.replace(/\n/g," | "));
const dlg = await page.locator('[data-testid="move-dialog"]').innerText();
check("diálogo muestra fechas y capacidad/ocupación; ocupación menor aceptada", dlg.includes("2026-12-09") && dlg.includes("2026-12-12") && /1 persona/.test(dlg) && /menor que la capacidad/.test(dlg));
await page.click('[data-testid="move-confirm"]');
await page.waitForSelector('[data-testid="move-dialog"]', { state: "detached" });
await page.waitForTimeout(800);
let a = await resRow(102);
check("traslado guardado: room_id 2 -> 9", a.room_id === 9);
check("fechas, tarifa, huésped, empresa, estado, adultos conservados", a.check_in === before102.check_in && a.check_out === before102.check_out && a.total_price === before102.total_price && a.guest_id === before102.guest_id && a.company_id === before102.company_id && a.status === before102.status && a.adults === before102.adults);
check("notas conservadas + nota de auditoría del traslado", a.notes.startsWith("Nota original 102\nTraslado de habitación: Hab 102 → Hab 109 por Recepción Ficticia"), a.notes.replace(/\n/g," | "));
const lg = (await st()).log.at(-1);
check("PATCH conditional: solo room_id y notes, con filtros de estado leído", Object.keys(lg.patch).sort().join() === "notes,room_id" && lg.filters.room_id && lg.filters.check_in && lg.filters.status, JSON.stringify(lg.filters));
await page.screenshot({ path: `${OUT}/05-despues-del-traslado.png` });
const row9 = await page.locator('[data-room-id="9"]').innerText();
check("el calendario muestra la reserva en la habitación nueva", row9.includes("Ana Prueba"));

// Falla del servidor -> posición original restaurada
await ctl({ failNextPatch: true });
await dnd(page, "Ana Prueba", 2);
await page.waitForFunction(() => !document.querySelector('[data-testid="move-confirm"]').disabled);
await page.click('[data-testid="move-confirm"]');
await page.waitForSelector('[data-testid="move-error"]');
await page.screenshot({ path: `${OUT}/06-fallo-restaura-posicion.png` });
check("fallo: mensaje de error y la reserva sigue en su habitación (visual restaurada)", (await page.locator('[data-room-id="9"]').innerText()).includes("Ana Prueba") && !(await page.locator('[data-room-id="2"]').innerText()).includes("Ana Prueba"));
check("fallo: servidor sin cambios", (await resRow(102)).room_id === 9);
await page.click('[data-testid="move-cancel"]');

// Concurrencia: otra persona toma la hab 102 justo durante el traslado -> se revierte
await ctl({ hook: "beforePatchInsertConflict", hookRoom: 2 });
await dnd(page, "Ana Prueba", 2);
await page.waitForFunction(() => !document.querySelector('[data-testid="move-confirm"]').disabled);
await page.click('[data-testid="move-confirm"]');
await page.waitForSelector('[data-testid="move-error"]');
const msg = await page.locator('[data-testid="move-error"]').innerText();
await page.screenshot({ path: `${OUT}/07-concurrencia-revertida.png` });
const a2 = await resRow(102);
check("concurrencia: error 'ya fue ocupada' y la reserva vuelve a Hab 109 sin nota de traslado extra", /ya fue ocupada/.test(msg) && a2.room_id === 9 && (a2.notes.match(/Traslado de habitación/g) || []).length === 1, msg);
await page.click('[data-testid="move-cancel"]');
await ctx.close();

// ---------- MÓVIL: selector sin arrastre ----------
({ ctx, page } = await open({ width: 390, height: 844 }, true));
await page.screenshot({ path: `${OUT}/08-movil-calendario.png` });
const btn = block(page, "Luis Demo").locator('[data-testid="move-reservation-btn"]');
const op = await btn.evaluate(e => getComputedStyle(e).opacity);
check("móvil: botón de traslado visible sin pasar el ratón (opacity 1, táctil)", (await btn.isVisible()) && op === "1", "opacity=" + op);
// reserva R103 (Luis Demo, hab 103, 7-10 dic, 2 pax): botón de ESA reserva
const luis = block(page, "Luis Demo");
await luis.locator('[data-testid="move-reservation-btn"]').tap();
await page.waitForSelector('[data-testid="move-target-select"]');
await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="move-target-select"] option')].some(o => /disponible/.test(o.textContent)));
await page.screenshot({ path: `${OUT}/09-movil-selector.png` });
const opts = await page.$$eval('[data-testid="move-target-select"] option', os => os.map(o => ({ t: o.textContent, d: o.disabled })));
check("móvil: selector lista habitaciones, deshabilita las no válidas con motivo", opts.some(o => /disponible/.test(o.t) && !o.d) && opts.some(o => /mantenimiento|fuera de servicio/i.test(o.t) && o.d) && opts.some(o => /Capacidad insuficiente/.test(o.t) && o.d), JSON.stringify(opts.map(o=>o.t)));
// elegir hab 101? R101 8-11 conflicto con 7-10 -> deshabilitada. elegir 102 (libre ahora, 2 cap)
await page.selectOption('[data-testid="move-target-select"]', "2");
await page.screenshot({ path: `${OUT}/10-movil-confirmar.png` });
await page.locator('[data-testid="move-confirm"]').tap();
await page.waitForSelector('[data-testid="move-dialog"]', { state: "detached" });
await page.waitForTimeout(600);
const l = await resRow(103);
check("móvil: traslado por selector guardado (103 -> 102), fechas intactas", l.room_id === 2 && l.check_in === "2026-12-07" && l.check_out === "2026-12-10");
await ctx.close();

// ---------- PERMISOS ----------
({ ctx, page } = await open({ width: 1200, height: 800 }));
const api = (m, p, body) => page.request.fetch(BASE + p, { method: m, data: body, headers: { "content-type": "application/json" } });
for (const role of ["housekeeping"]) {
  await ctl({ role });
  const g = await api("GET", "/api/reservations/107/move"); const p = await api("POST", "/api/reservations/107/move", { room_id: 1 });
  check(`permisos: ${role} -> 403 en GET y POST`, g.status() === 403 && p.status() === 403, `${g.status()}/${p.status()}`);
  check(`permisos: ${role} no modificó nada`, (await resRow(107)).room_id === 5);
}
for (const role of ["recepcion", "superadmin"]) {
  await ctl({ role });
  const g = await api("GET", "/api/reservations/107/move");
  check(`permisos: ${role} puede consultar opciones`, g.status() === 200);
}
await ctl({ role: "recepcion" });
const bad = await api("POST", "/api/reservations/107/move", { room_id: "1; drop", extra: 1 });
check("validación: cuerpo inválido -> 400", bad.status() === 400);
const imp = await api("POST", "/api/reservations/105/move", { room_id: 9 });
check("servidor rechaza trasladar reserva importada aunque se llame directo (422)", imp.status() === 422 && (await resRow(105)).room_id === 5, String(imp.status()));
const occ = await api("POST", "/api/reservations/101/move", { room_id: 3 });
check("servidor rechaza habitación ocupada aunque la UI no lo impida (409)", occ.status() === 409 && (await resRow(101)).room_id === 1);
const cap = await api("POST", "/api/reservations/101/move", { room_id: 5 });
check("servidor rechaza capacidad insuficiente (422)", cap.status() === 422);
const man = await api("POST", "/api/reservations/101/move", { room_id: 6 });
check("servidor rechaza mantenimiento (422)", man.status() === 422);
await ctx.close();
await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} comprobaciones OK`);
fs.writeFileSync(`${S}/e2e-results.json`, JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);

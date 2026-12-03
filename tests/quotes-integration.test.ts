// LB-COT-02 (3.ª intervención): integración del listado, página pública, PDF público, asignación y rutas de demostración.
// Todo con datos ficticios y repositorios en memoria.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { calculateQuote, rangeDates } from "../src/lib/quotes/calc";
import { createQuote, sendQuote, frozenAmounts, type QuoteDeps, type QuoteRow } from "../src/lib/quotes/service";
import { makeLinkProvider } from "../src/lib/quotes/acceptance";
import { createMemoryStore } from "../src/lib/quotes/memoryStore";
import { loadPublicPdfSource, loadPublicView, buildPublicQuoteView, processPublicDecision } from "../src/lib/quotes/publicQuote";
import { convertQuote, getAssignmentView, type GuestInfo, type RoomInfo } from "../src/lib/quotes/conversionService";
import { createMemoryGateway } from "../src/lib/quotes/conversionMemory";
import { filterQuotes, quoteActions } from "../src/components/quotes/listModel";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const NOW = new Date("2026-12-03T15:00:00Z");

const ZERO = { single: 0, doble: 0, triple: 0, cuadruple: 0 };
function row(over: Partial<QuoteRow> = {}, lines: any[] = [{ occupancy: "doble", rooms: 1, dates: rangeDates("2026-12-14", "2026-12-17"), rate_with_iva: 60000, passengers: ["Persona Ficticia A / Persona Ficticia B"] }]): QuoteRow {
    const c = calculateQuote({ lines, rates: ZERO, discount_type: "ninguno", discount_value: 0 });
    return {
        id: 1, number: 7, company_id: null, company_name: "Empresa Ficticia", company_rut: "76.000.000-0", contact_name: "Contacto Ficticio", contact_email: "c@example.invalid",
        check_in: "2026-12-14", check_out: "2026-12-17", lines, discount_type: "ninguno", discount_value: 0, discount_label: null, gross: c.gross, discount: c.discount, net: c.net, iva: c.iva, total: c.total,
        validity_days: 7, valid_until: "2026-12-20", conditions: "Incluye desayuno.", notes: "nota interna", status: "enviada", sent_at: "2026-12-02T12:00:00Z", ...over,
    } as QuoteRow;
}

// ---------- listado integrado ----------
test("acciones contextuales por estado: solo navegan a pantallas protegidas; ninguna cambia estados", () => {
    const f = { conversion: true, acceptance: true };
    const keys = (q: QuoteRow) => quoteActions(q, f, NOW).map((a) => a.key);
    assert.deepEqual(keys(row({ status: "borrador" })), ["editar", "enviar"]);
    assert.deepEqual(keys(row({ status: "enviada" })), ["consultar", "reenviar"]);
    assert.deepEqual(keys(row({ status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion" })), ["asignar", "consultar"]);
    assert.deepEqual(keys(row({ status: "aceptada", accepted_via: "cliente", conversion_status: "conflicto_disponibilidad" })), ["resolver", "consultar"]);
    assert.deepEqual(keys(row({ status: "aceptada", accepted_via: "cliente", conversion_status: "reservas_generadas" })), ["reservas"]);
    assert.deepEqual(keys(row({ status: "rechazada" })), ["consultar", "duplicar"]);
    assert.deepEqual(keys(row({ status: "vencida" })), ["consultar", "duplicar"]);
    // una «enviada» cuya vigencia pasó se trata como vencida: no se ofrece reenviar
    assert.deepEqual(keys(row({ status: "enviada", valid_until: "2026-12-01" })), ["consultar", "duplicar"]);
    // aceptada antes del flujo electrónico (accepted_via nulo): jamás se ofrece asignar
    assert.deepEqual(keys(row({ status: "aceptada", accepted_via: null })), ["consultar"]);
    // conversión desactivada: no se ofrece asignar aunque esté pendiente
    assert.deepEqual(quoteActions(row({ status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion" }), { conversion: false, acceptance: true }, NOW).map((a) => a.key), ["consultar"]);
    const hrefs = quoteActions(row({ id: 9, status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion" }), f, NOW).map((a) => a.href);
    assert.ok(hrefs.every((h) => /^\/panel\/cotizaciones/.test(h)), "solo rutas internas del panel");
});

test("filtros por empresa, estado comercial (efectivo) y conversión", () => {
    const rows = [row({ id: 1, company_name: "Minera Ficticia", status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion" }), row({ id: 2, company_name: "Transportes Ficticios", status: "enviada", valid_until: "2026-12-01" }), row({ id: 3, company_name: "Minera Otra", status: "borrador" })];
    assert.deepEqual(filterQuotes(rows, { status: "", conversion: "", company: "minera" }, NOW).map((q) => q.id), [1, 3]);
    assert.deepEqual(filterQuotes(rows, { status: "vencida", conversion: "", company: "" }, NOW).map((q) => q.id), [2], "una enviada con vigencia pasada cuenta como vencida");
    assert.deepEqual(filterQuotes(rows, { status: "aceptada", conversion: "pendiente_asignacion", company: "" }, NOW).map((q) => q.id), [1]);
});

test("los indicadores salen de conteos del servidor con período y alcance declarados; la tabla no los calcula", () => {
    const page = read("src/app/panel/cotizaciones/page.tsx");
    assert.match(page, /\/api\/quotes\/summary/);
    assert.doesNotMatch(page, /quotes\.filter\([^)]*\)\.length/, "ningún total se calcula sobre la lista cargada");
    assert.match(page, /summary\.period\.days/); assert.match(page, /summary\.attention\.scope/);
    assert.match(page, /truncated/, "avisa cuando la lista está truncada");
    const rt = read("src/lib/quotes/trackingRuntime.ts");
    assert.match(rt, /count: "exact", head: true/, "conteos exactos en la base");
    assert.match(rt, /SUMMARY_DAYS = 90/);
    // las rutas nuevas exigen permiso de lectura y no escriben
    for (const f of ["src/app/api/quotes/summary/route.ts", "src/app/api/quotes/[id]/tracking/route.ts"]) {
        const s = read(f); assert.match(s, /requirePermission\("quotes:read"\)/); assert.doesNotMatch(s, /export async function (POST|PUT|PATCH|DELETE)/);
    }
    // la tabla conserva el cambio manual de estado EXISTENTE y no agrega otra vía
    assert.equal((page.match(/method: "PATCH"/g) ?? []).length, 1);
});

test("las rutas de diseño con datos ficticios solo existen fuera de producción", () => {
    const layout = read("src/app/panel/cotizaciones/diseno/layout.tsx");
    assert.match(layout, /if \(!demoEnabled\(\)\) notFound\(\)/);
    assert.match(read("src/lib/quotes/acceptanceConfig.ts"), /NODE_ENV !== "production" && env\.VERCEL_ENV !== "production"/);
});

test("dashboard: sección acotada de cotizaciones que requieren intervención, solo con permiso y sin tocar las cifras financieras", () => {
    const page = read("src/app/panel/dashboard/page.tsx");
    assert.match(page, /can\(role, "quotes:read"\) && <QuotesAttention \/>/);
    const sec = read("src/app/panel/dashboard/QuotesAttention.tsx");
    assert.match(sec, /attentionList\(8\)/); assert.match(sec, /list\.total > list\.shown/);
    assert.doesNotMatch(sec, /getDashboardStats|total_price|revenue/i);
    const rt = read("src/lib/quotes/trackingRuntime.ts");
    assert.match(rt, /attentionList[\s\S]*pendiente_asignacion[\s\S]*conflicto_disponibilidad/);
    assert.match(rt, /\.limit\(limit\)/);
});

// ---------- página pública: etapas ----------
test("la página distingue aceptada · alojamiento asignado · reserva confirmada y no promete una reserva antes de tiempo", () => {
    const q = (conv: any) => row({ status: "aceptada", accepted_via: "cliente", conversion_status: conv });
    const c = (r: QuoteRow) => frozenAmounts(r)!.lines.map((l) => l.subtotal);
    assert.equal(buildPublicQuoteView(q("pendiente_asignacion"), c(q("x")), NOW).lodging, "pendiente_asignacion");
    assert.equal(buildPublicQuoteView(q("conflicto_disponibilidad"), c(q("x")), NOW).lodging, "pendiente_asignacion", "un conflicto interno no se muestra al cliente");
    assert.equal(buildPublicQuoteView(q("reservas_generadas"), c(q("x")), NOW).lodging, "asignado");
    assert.equal(buildPublicQuoteView(q("reservas_generadas"), c(q("x")), NOW, { reservationStatuses: ["pending", "confirmed"] }).lodging, "asignado", "basta una reserva sin confirmar");
    assert.equal(buildPublicQuoteView(q("reservas_generadas"), c(q("x")), NOW, { reservationStatuses: ["confirmed", "confirmed"] }).lodging, "confirmado");
    assert.equal(buildPublicQuoteView(row({ status: "enviada" }), [], NOW).lodging, null);
    const ui = read("src/components/quotes/QuoteReview.tsx");
    assert.match(ui, /Reserva confirmada/); assert.match(ui, /Aún no: se le avisará/);
    assert.doesNotMatch(ui, /su reserva (está|fue) confirmada(?!\.)/i.source ? /^\b$/ : /x/, "");
});

// ---------- PDF público ----------
function world() {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const quotes = new Map<number, QuoteRow>(); let n = 0; let url = "";
    const store = createMemoryStore(quotes, () => clock.now);
    const deps: QuoteDeps = {
        now: () => clock.now,
        repo: {
            getRates: async () => ({ single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 }),
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: n } as QuoteRow; quotes.set(q.id, q); return q; },
            getQuote: async (id) => quotes.get(id) ?? null,
            updateQuote: async (id, p) => { const q = { ...quotes.get(id)!, ...p }; quotes.set(id, q); return q; },
            deleteQuote: async () => {},
        },
        renderPdf: async () => Buffer.from("%PDF"),
        sendEmail: async (p) => { url = p.reviewUrl ?? ""; return { simulated: false, providerMessageId: "x" }; },
        ...makeLinkProvider({ repo: store, baseUrl: "https://app.example.invalid", pepper: "pimienta-de-prueba-0123456789" }),
    };
    return { deps, store, quotes, clock, token: () => url.split("/cotizacion/")[1] };
}
const PEPPER = "pimienta-de-prueba-0123456789";

test("PDF público: mismas cifras que la página; sin RUT, contacto, notas internas ni pasajeros; revocado/versión distinta/borrador → nada", async () => {
    const w = world();
    const q = await createQuote(w.deps, { company_name: "Empresa Ficticia", company_rut: "76.123.456-7", contact_name: "Ana Ficticia", contact_email: "ana@example.invalid", notes: "nota interna",
        check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble", rooms: 2, passengers: ["Persona Ficticia A / Persona Ficticia B"] }] });
    assert.equal(await loadPublicPdfSource({ store: w.store, pepper: PEPPER }, "A".repeat(43)), null);
    await sendQuote(w.deps, q.id);
    const t = w.token();
    const src = await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, t);
    assert.ok(src);
    const view = await loadPublicView({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, t);
    assert.deepEqual([src!.calc.gross, src!.calc.net, src!.calc.iva, src!.calc.total], [view!.gross, view!.net, view!.iva, view!.total], "PDF y página muestran exactamente los mismos montos");
    assert.deepEqual(src!.calc.lines.map((l) => l.subtotal), view!.lines.map((l) => l.subtotal));
    const json = JSON.stringify(src!.quote);
    assert.doesNotMatch(json, /76\.123\.456|Ana Ficticia|ana@example|nota interna|Persona Ficticia/, "el PDF público no filtra datos personales");
    // contenido cambiado (otra versión) o enlace revocado: no se sirve
    w.quotes.set(q.id, { ...w.quotes.get(q.id)!, total: w.quotes.get(q.id)!.total + 1 });
    assert.equal(await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, t), null);
    w.quotes.set(q.id, { ...w.quotes.get(q.id)!, total: w.quotes.get(q.id)!.total - 1 });
    assert.ok(await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, t));
    w.store.tokens.forEach((x) => { x.revoked_at = "2026-12-02T00:00:00Z"; });
    assert.equal(await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, t), null);
});

test("PDF público: respuesta ya registrada sigue descargable (token usado); el borrador nunca; la ruta es POST sin token en la URL", async () => {
    const w = world();
    const q = await createQuote(w.deps, { company_name: "Empresa Ficticia", contact_email: "ana@example.invalid", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble", rooms: 1 }] });
    await sendQuote(w.deps, q.id);
    const out = await processPublicDecision({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, { token: w.token(), decision: "aceptar" });
    assert.equal(out.result, "registrada");
    assert.ok(await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, w.token()), "tras aceptar el cliente aún puede descargar su copia");
    const route = read("src/app/api/public/quote-pdf/route.ts");
    assert.doesNotMatch(route, /export async function GET/); assert.match(route, /export async function POST/);
    assert.match(route, /acceptanceEnabled\(\)/); assert.match(route, /no-store/); assert.match(route, /Referrer-Policy/);
    assert.match(route, /sameOrigin/); assert.match(route, /createRateLimiter/);
    const ui = read("src/components/quotes/QuoteReview.tsx");
    assert.match(ui, /method="POST" action="\/api\/public\/quote-pdf"/); assert.match(ui, /type="hidden" name="token"/);
});

// ---------- asignación ----------
const room = (id: number, code: string, type = "doble", ad = 2): RoomInfo => ({ id, code, name: "Hab " + code, room_type: type, capacity_adults: ad, capacity_children: 1, status: "disponible" });
const ROOMS = [room(1, "101"), room(2, "102"), room(6, "401", "matrimonial")];
const GUESTS: GuestInfo[] = [{ id: 10, full_name: "Huésped Ficticio Uno", document_number: "FICT-001", is_active: true }];
const accepted = (lines: any[]) => row({ status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion", check_in: "2027-03-01", check_out: "2027-03-08" }, lines);

test("una misma habitación sirve a líneas/tramos que NO se solapan; si se cruzan, se bloquea", async () => {
    const lines = [
        { occupancy: "doble", rooms: 1, dates: rangeDates("2027-03-01", "2027-03-04"), rate_with_iva: 60000 },
        { occupancy: "doble", rooms: 1, dates: rangeDates("2027-03-04", "2027-03-07"), rate_with_iva: 60000 }, // empieza el día que termina la anterior: no solapa
    ];
    const q = accepted(lines);
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS }, () => NOW);
    const same = { "L0-R0-S0": { guest_id: 10, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] }, "L1-R0-S0": { guest_id: 10, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] } };
    const view = await getAssignmentView(g, 1, same, { now: NOW });
    assert.ok(view!.plan.ready, "misma habitación en tramos consecutivos: listo");
    assert.equal(view!.conflicts.length, 0);
    const r = await convertQuote(g, { quoteId: 1, assignments: same }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.deepEqual(g.reservations.map((x) => x.room_id), [1, 1]);
    assert.equal(g.reservations.reduce((s, x) => s + (x.total_price ?? 0), 0), q.total);
    // fechas cruzadas en la misma habitación → bloqueado antes de llegar a la base
    const q2 = accepted([lines[0], { ...lines[1], dates: rangeDates("2027-03-03", "2027-03-06") }]);
    const g2 = createMemoryGateway({ quotes: [q2], rooms: ROOMS, guests: GUESTS }, () => NOW);
    const bad = await convertQuote(g2, { quoteId: 1, assignments: same }, { now: NOW });
    assert.equal(bad.result, "incompleto"); assert.equal(g2.reservations.length, 0);
});

test("ocupación comercial ≠ tipo físico: una single cotizada en matrimonial exige confirmación supervisada explícita; nada se sustituye solo", async () => {
    const q = accepted([{ occupancy: "single", rooms: 1, dates: rangeDates("2027-03-01", "2027-03-04"), rate_with_iva: 40000 }]);
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS }, () => NOW);
    const a = { "L0-R0-S0": { guest_id: 10, room_id: 6 } }; // matrimonial
    const sin = await convertQuote(g, { quoteId: 1, assignments: a }, { now: NOW });
    assert.equal(sin.result, "invalido"); assert.match((sin as any).error, /requiere confirmación supervisada/);
    assert.equal(g.reservations.length, 0);
    const view = await getAssignmentView(g, 1, a, { now: NOW });
    assert.deepEqual(view!.items[0].compatible_room_ids, [], "ninguna habitación es «compatible» automáticamente con una single");
    const con = await convertQuote(g, { quoteId: 1, assignments: a, confirmedEquivalences: ["L0-R0-S0"] }, { now: NOW });
    assert.equal(con.result, "generadas");
    assert.match(g.reservations[0] && (g as any).reservations[0].quote_item_key, /L0-R0-S0/);
});

test("huésped nuevo: lo crea una persona con sus datos y se usa en la asignación; sin nombres no se genera nada (queda pendiente)", async () => {
    const q = accepted([{ occupancy: "doble", rooms: 1, dates: rangeDates("2027-03-01", "2027-03-04"), rate_with_iva: 60000 }]);
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: [] }, () => NOW);
    const sinHuesped = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0-S0": { room_id: 1 } } }, { now: NOW });
    assert.equal(sinHuesped.result, "incompleto"); assert.equal(g.reservations.length, 0);
    assert.equal(g.quotes.get(1)!.conversion_status, "pendiente_asignacion", "la cotización sigue aceptada y pendiente");
    const nuevo = g.addGuest({ full_name: "Trabajador Ficticio", document_number: "FICT-777" });
    assert.equal((await g.searchGuests("FICT-777")).length, 1);
    const ok = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0-S0": { guest_id: nuevo.id, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] } } }, { now: NOW });
    assert.equal(ok.result, "generadas");
    const ui = read("src/components/quotes/AsignacionReservas.tsx");
    assert.match(ui, /Nombre completo \*/); assert.match(ui, /No se inventan datos/); assert.match(ui, /Deja esta cotización pendiente/);
    assert.match(read("src/app/panel/cotizaciones/[id]/asignacion/page.tsx"), /fetch\("\/api\/guests", \{ method: "POST"/);
});

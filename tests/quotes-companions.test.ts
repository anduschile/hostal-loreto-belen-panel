// LB-COT-02 (revisión independiente): pasajeros y acompañantes de la conversión (modelo existente companions_json), capacidad
// adultos/niños, noches contratadas exactas y estado de alojamiento ante reservas canceladas o eliminadas. Datos ficticios, en memoria.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReservationPlan, normalizeCompanions } from "../src/lib/quotes/conversion";
import { convertQuote, getAssignmentView, sanitizeAssignments, fitsCapacity, type RoomInfo, type GuestInfo } from "../src/lib/quotes/conversionService";
import { createMemoryGateway } from "../src/lib/quotes/conversionMemory";
import { buildPublicQuoteView } from "../src/lib/quotes/publicQuote";
import { conversionEnabled } from "../src/lib/quotes/acceptanceConfig";
import { calculateQuote, rangeDates } from "../src/lib/quotes/calc";
import type { QuoteRow } from "../src/lib/quotes/service";

const NOW = new Date("2027-02-15T12:00:00Z");
const room = (id: number, code: string, type: string, ad: number, ch = 1): RoomInfo => ({ id, code, name: "Hab " + code, room_type: type, capacity_adults: ad, capacity_children: ch, status: "disponible" });
const ROOMS = [room(1, "101", "single", 1), room(2, "102", "doble", 2), room(3, "103", "doble", 2), room(4, "201", "triple", 3), room(5, "301", "cuadruple", 4)];
const GUESTS: GuestInfo[] = [
    { id: 10, full_name: "Titular Ficticio Uno", document_number: "FICT-001", is_active: true },
    { id: 11, full_name: "Persona Ficticia Dos", document_number: "FICT-002", is_active: true },
    { id: 12, full_name: "Persona Inactiva", document_number: "FICT-009", is_active: false },
];
const ZERO = { single: 0, doble: 0, triple: 0, cuadruple: 0 };
function quote(lines: any[], over: Partial<QuoteRow> = {}): QuoteRow {
    const c = calculateQuote({ lines, rates: ZERO, discount_type: "ninguno", discount_value: 0 });
    return { id: 1, number: 7, company_id: 5, company_name: "Empresa Ficticia", company_rut: null, contact_name: null, contact_email: null, check_in: "2027-03-01", check_out: "2027-03-08", lines,
        discount_type: "ninguno", discount_value: 0, discount_label: null, gross: c.gross, discount: c.discount, net: c.net, iva: c.iva, total: c.total, validity_days: 7, valid_until: "2027-02-20",
        conditions: null, notes: null, status: "aceptada", sent_at: "2027-02-10T12:00:00Z", conversion_status: "pendiente_asignacion", accepted_via: "cliente", ...over } as QuoteRow;
}
const dates = (a: string, b: string) => rangeDates(a, b);
const line = (occupancy: string, rooms: number, d: string[], passengers?: string[]) => ({ occupancy, rooms, dates: d, rate_with_iva: 60000, ...(passengers ? { passengers } : {}) });
const gw = (q: QuoteRow, guests = GUESTS) => createMemoryGateway({ quotes: [q], rooms: ROOMS, guests }, () => NOW);

test("la conversión sigue DESACTIVADA por defecto", () => {
    assert.equal(conversionEnabled({}), false);
    assert.equal(conversionEnabled({ QUOTE_CONVERSION_ENABLED: "0" } as any), false);
});

test("single: un pasajero, sin acompañantes; companions_json queda vacío", async () => {
    const g = gw(quote([line("single", 1, dates("2027-03-01", "2027-03-03"), ["Titular Ficticio Uno"])]));
    const r = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1 } } }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.deepEqual(g.reservations[0].companions_json, []); assert.equal(g.reservations[0].adults, 1);
});

test("doble con dos pasajeros identificados: el segundo viaja en companions_json; nadie se vincula por nombre ni se crea un huésped", async () => {
    const g = gw(quote([line("doble", 1, dates("2027-03-01", "2027-03-03"), ["Titular Ficticio Uno / Persona Ficticia Dos"])]));
    const nGuests = (await g.listGuests([10, 11, 12])).length;
    // «Persona Ficticia Dos» EXISTE como huésped, pero recepción NO la vinculó: el acompañante queda solo por nombre (sin guest_id)
    const r = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 2, companions: [{ name: "Persona Ficticia Dos", document: "FICT-002" }] } } }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.deepEqual(g.reservations[0].companions_json, [{ name: "Persona Ficticia Dos", document: "FICT-002" }]);
    assert.equal(g.reservations[0].guest_id, 10); assert.equal(g.reservations[0].adults, 2);
    assert.equal((await g.listGuests([10, 11, 12])).length, nGuests, "no se crearon huéspedes");
});

test("vínculo EXPLÍCITO: si recepción elige un huésped existente, su nombre y documento salen del registro (no de lo tecleado)", async () => {
    const g = gw(quote([line("doble", 1, dates("2027-03-01", "2027-03-03"))]));
    const r = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 2, companions: [{ name: "texto cualquiera", document: "x", guest_id: 11 }] } } }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.deepEqual(g.reservations[0].companions_json, [{ name: "Persona Ficticia Dos", document: "FICT-002", guest_id: 11 }]);
});

test("triple: exige titular + 2 acompañantes; con uno solo queda incompleto y muestra cuántos faltan", async () => {
    const g = gw(quote([line("triple", 1, dates("2027-03-01", "2027-03-03"))]));
    const view = await getAssignmentView(g, 1, { "L0-R0": { guest_id: 10, room_id: 4, companions: [{ name: "B" }] } }, { now: NOW });
    assert.equal(view!.items[0].adults, 3); assert.equal(view!.items[0].companions_missing, 1);
    assert.ok(view!.items[0].issues.includes("falta_acompanante")); assert.equal(view!.plan.ready, false);
    const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 4, companions: [{ name: "B" }] } } }, { now: NOW });
    assert.equal(r.result, "incompleto"); assert.ok(r.blockers.includes("falta_acompanante")); assert.equal(g.reservations.length, 0);
    const ok = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 4, companions: [{ name: "B" }, { name: "C" }] } } }, { now: NOW });
    assert.equal(ok.result, "generadas"); assert.equal(g.reservations[0].companions_json!.length, 2);
});

test("fechas discontinuas: cada tramo conserva titular y acompañantes y sus noches exactas (sin las noches intermedias)", async () => {
    const d = ["2027-03-01", "2027-03-02", "2027-03-05", "2027-03-06"];
    const g = gw(quote([line("doble", 1, d, ["Ana Ficticia / Beto Ficticio"])]));
    const asg = { "L0-R0": { guest_id: 10, room_id: 2, companions: [{ name: "Beto Ficticio" }] } };
    const view = await getAssignmentView(g, 1, asg, { now: NOW });
    assert.deepEqual(view!.items.map((i) => [i.check_in, i.check_out, i.nights]), [["2027-03-01", "2027-03-03", 2], ["2027-03-05", "2027-03-07", 2]], "las noches 3 y 4 NO se ocupan");
    const r = await convertQuote(g, { quoteId: 1, assignments: asg }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.deepEqual(g.reservations.map((x) => [x.check_in, x.check_out]), [["2027-03-01", "2027-03-03"], ["2027-03-05", "2027-03-07"]]);
    assert.ok(g.reservations.every((x) => x.companions_json!.length === 1 && x.companions_json![0].name === "Beto Ficticio"));
});

test("acompañantes pendientes de identificar (incluye reservas corporativas sin nómina): la conversión queda impedida, sin crear nada y sin reglas nuevas", async () => {
    const g = gw(quote([line("doble", 2, dates("2027-03-01", "2027-03-03"))])); // sin nombres de pasajeros
    const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 2 }, "L0-R1": { guest_id: 10, room_id: 3 } } }, { now: NOW });
    assert.equal(r.result, "incompleto"); assert.deepEqual(r.items.map((i: any) => i.issues), [["falta_acompanante"], ["falta_acompanante"]]);
    assert.equal(g.reservations.length, 0); assert.equal(g.quotes.get(1)!.conversion_status, "pendiente_asignacion");
});

test("validaciones de acompañantes: titular repetido, mismo huésped dos veces, de más, inactivo/inexistente, sin nombre", async () => {
    const g = gw(quote([line("triple", 1, dates("2027-03-01", "2027-03-03"))]));
    const plan = (companions: any[]) => buildReservationPlan(quote([line("triple", 1, dates("2027-03-01", "2027-03-03"))]), { assignments: { "L0-R0": { guest_id: 10, room_id: 4, companions } } });
    assert.ok(plan([{ guest_id: 10 }, { name: "B" }]).blockers.includes("acompanante_repetido"), "el titular no es su acompañante");
    assert.ok(plan([{ guest_id: 11 }, { guest_id: 11 }]).blockers.includes("acompanante_repetido"));
    assert.ok(plan([{ name: "A" }, { name: "B" }, { name: "C" }]).blockers.includes("acompanantes_de_mas"));
    assert.equal(plan([{ name: "  " }, { name: "" }]).items[0].companions.length, 0, "filas vacías no cuentan como identificadas");
    for (const bad of [{ guest_id: 12 }, { guest_id: 999 }]) {
        const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 4, companions: [bad, { name: "B" }] } } }, { now: NOW });
        assert.equal(r.result, "invalido"); assert.match(r.error, /Acompañante vinculado inexistente o inactivo/);
    }
    assert.equal(g.reservations.length, 0);
});

test("el navegador solo aporta name, document y guest_id de cada acompañante (nada de importes, estados ni ids de reserva)", () => {
    assert.equal(sanitizeAssignments({ "L0-R0": { guest_id: 1, room_id: 1, companions: [{ name: "B", document: "1-9", guest_id: 2 }] } }).ok, true);
    for (const bad of [
        { "L0-R0": { companions: [{ name: "B", total: 5 }] } }, { "L0-R0": { companions: "B" } }, { "L0-R0": { companions: [null] } },
        { "L0-R0": { companions: Array.from({ length: 7 }, () => ({ name: "x" })) } }, { "L0-R0": { companions: [{ name: "x".repeat(121) }] } },
        { "L0-R0": { companions: [{ guest_id: "1" }] } }, { "L0-R0": { companions: [{ guest_id: -3 }] } }, { "L0-R0": { x: 1 } },
    ]) assert.equal(sanitizeAssignments(bad as any).ok, false, JSON.stringify(bad));
    assert.deepEqual(normalizeCompanions([{ name: "  Ana   Ficticia ", document: " 1-9 " }, {}, { guest_id: 4 }]), [{ name: "Ana Ficticia", document: "1-9", guest_id: null }, { name: "", document: "", guest_id: 4 }]);
});

test("capacidad con el modelo existente: adultos y niños por separado (2 adultos + 1 niño NO admite 3 adultos)", async () => {
    assert.equal(fitsCapacity(room(9, "x", "doble", 2, 1), 2, 1), true);
    assert.equal(fitsCapacity(room(9, "x", "doble", 2, 1), 3, 0), false, "antes se sumaban adultos y niños");
    assert.equal(fitsCapacity(room(9, "x", "doble", 2, 1), 2, 2), false);
    const g = gw(quote([line("triple", 1, dates("2027-03-01", "2027-03-03"))]));
    const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 2, companions: [{ name: "B" }, { name: "C" }] } } }, { now: NOW });
    assert.equal(r.result, "invalido"); assert.match(r.error, /capacidad/); assert.equal(g.reservations.length, 0);
    const view = await getAssignmentView(g, 1, {}, { now: NOW });
    assert.ok(!view!.items[0].compatible_room_ids.includes(2) && !view!.items[0].other_room_ids.includes(2), "la doble ni se ofrece para 3 adultos");
});

test("noches contratadas EXACTAS: las reservas cubren las mismas noches-habitación que la cotización, no solo la misma cantidad", () => {
    const d1 = ["2027-03-01", "2027-03-02", "2027-03-06"]; const d2 = ["2027-03-02", "2027-03-03"];
    const q = quote([line("doble", 2, d1), line("single", 1, d2)]);
    const p = buildReservationPlan(q, { assignments: {} });
    const cover = new Map<string, number>();
    for (const it of p.items) for (const day of it.dates) cover.set(day, (cover.get(day) ?? 0) + 1);
    const want = new Map<string, number>();
    for (const l of q.lines) for (const day of l.dates!) want.set(day, (want.get(day) ?? 0) + l.rooms);
    assert.deepEqual([...cover].sort(), [...want].sort());
    assert.equal(p.items.reduce((s, i) => s + i.nights, 0), 2 * 3 + 2);
});

// ───────── reservas vinculadas canceladas o eliminadas ─────────
test("el cliente nunca ve «confirmado» si alguna reserva vinculada fue cancelada o ELIMINADA; sin reservas vigentes vuelve a «pendiente de asignación»", () => {
    const q = quote([line("doble", 2, dates("2027-03-01", "2027-03-03"))], { conversion_status: "reservas_generadas" }); // 2 reservas esperadas
    const stage = (statuses?: string[]) => buildPublicQuoteView(q as any, [0], NOW, { reservationStatuses: statuses }).lodging;
    assert.equal(stage(["confirmed", "confirmed"]), "confirmado");
    assert.equal(stage(["confirmed", "checked_in"]), "confirmado");
    assert.equal(stage(["confirmed", "cancelled"]), "asignado", "una cancelada");
    assert.equal(stage(["confirmed"]), "asignado", "una ELIMINADA (ya no aparece): no se confirma con la mitad");
    assert.equal(stage(["confirmed", "pending"]), "asignado");
    assert.equal(stage(["cancelled", "cancelled"]), "pendiente_asignacion", "todas canceladas: no hay alojamiento asignado");
    assert.equal(stage([]), "pendiente_asignacion", "todas eliminadas");
    assert.equal(stage(undefined), "asignado");
});

// LB-COT-02: motor puro de conversión cotización → plan de reservas. Sin Supabase, datos ficticios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReservationPlan, groupNightsIntoSegments, allocateByWeight, detectPlanConflicts, type ConversionQuote } from "../src/lib/quotes/conversion";
import { calculateQuote, recurringDates, rangeDates, withTableIva, type RateTable } from "../src/lib/quotes/calc";
import { createQuote, type QuoteDeps, type QuoteRow } from "../src/lib/quotes/service";

const rates: RateTable = { single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 };
const sumOf = (p: ReturnType<typeof buildReservationPlan>, k: "price_net" | "price_total" | "price_iva") => p.items.reduce((s, i) => s + i[k], 0);

function mem() {
    const store = new Map<number, QuoteRow>(); let n = 0;
    const deps: QuoteDeps = {
        repo: {
            getRates: async () => rates,
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async (id) => (id === 1 ? { discount_type: "porcentaje", discount_value: 15 } : id === 2 ? { discount_type: "monto_fijo", discount_value: 33333 } : null),
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: n } as QuoteRow; store.set(q.id, q); return q; },
            getQuote: async (id) => store.get(id) ?? null,
            updateQuote: async (id, p) => { const q = { ...store.get(id)!, ...p }; store.set(id, q); return q; },
            deleteQuote: async () => {},
        },
        renderPdf: async () => Buffer.from("x"),
        sendEmail: async () => ({ simulated: true }),
    };
    return deps;
}
const accepted = async (input: Parameters<typeof createQuote>[1]): Promise<ConversionQuote> => ({ ...(await createQuote(mem(), input)), status: "aceptada" }) as ConversionQuote;
const base = { company_name: "Empresa Ficticia", contact_email: "a@example.com" };

test("tramos: fechas continuas → un tramo; salida = última noche + 1", () => {
    const s = groupNightsIntoSegments(["2026-12-01", "2026-12-02", "2026-12-03"]);
    assert.deepEqual(s.map((x) => [x.check_in, x.check_out, x.nights]), [["2026-12-01", "2026-12-04", 3]]);
});

test("tramos: discontinuos se separan; cruza mes y año; desordenadas y repetidas se normalizan", () => {
    const s = groupNightsIntoSegments(["2026-12-31", "2026-12-08", "2027-01-01", "2026-12-09", "2026-12-08"]);
    assert.deepEqual(s.map((x) => [x.check_in, x.check_out, x.nights]), [["2026-12-08", "2026-12-10", 2], ["2026-12-31", "2027-01-02", 2]]);
});

test("fechas recurrentes (lun y mar, 3 semanas) → un tramo de 2 noches por semana", async () => {
    const dates = recurringDates("2026-12-07", "2026-12-22", [1, 2]); // 7,8,14,15,21,22
    const q = await accepted({ ...base, check_in: "2026-12-07", check_out: "2026-12-23", lines: [{ occupancy: "doble", rooms: 1, dates }] });
    const p = buildReservationPlan(q);
    assert.equal(p.items.length, 3);
    assert.deepEqual(p.items.map((i) => [i.check_in, i.check_out, i.nights]), [["2026-12-07", "2026-12-09", 2], ["2026-12-14", "2026-12-16", 2], ["2026-12-21", "2026-12-23", 2]]);
    assert.equal(sumOf(p, "price_total"), q.total);
});

test("fechas libres (6, 9 y 13) → tres reservas de 1 noche", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-06", check_out: "2026-12-14", lines: [{ occupancy: "single", rooms: 1, dates: ["2026-12-13", "2026-12-06", "2026-12-09"] }] });
    const p = buildReservationPlan(q);
    assert.deepEqual(p.items.map((i) => [i.check_in, i.check_out]), [["2026-12-06", "2026-12-07"], ["2026-12-09", "2026-12-10"], ["2026-12-13", "2026-12-14"]]);
});

test("varias habitaciones × tramos: una reserva por habitación y tramo, claves determinísticas", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-12", lines: [
        { occupancy: "doble", rooms: 2, dates: ["2026-12-01", "2026-12-02", "2026-12-10", "2026-12-11"] },
        { occupancy: "triple", rooms: 1, dates: rangeDates("2026-12-01", "2026-12-04") },
    ] });
    const p = buildReservationPlan(q);
    assert.equal(p.items.length, 2 * 2 + 1);
    assert.deepEqual(p.items.map((i) => i.key), ["L0-R0-S0", "L0-R0-S1", "L0-R1-S0", "L0-R1-S1", "L1-R0-S0"]);
    assert.equal(sumOf(p, "price_net"), q.net);
    assert.equal(sumOf(p, "price_total"), q.total);
    assert.equal(sumOf(p, "price_iva"), q.iva);
});

test("pasajeros: compartir habitación define adultos; sin nombres se asume la ocupación; los nombres NO crean huéspedes", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-03", lines: [{ occupancy: "triple", rooms: 2, passengers: ["Ana Ficticia / Beto Ficticio", ""] }] });
    const p = buildReservationPlan(q);
    assert.equal(p.items[0].adults, 2);
    assert.equal(p.items[0].passenger_label, "Ana Ficticia / Beto Ficticio");
    assert.equal(p.items[1].adults, 3); // sin nombres: ocupación triple
    assert.ok(p.items.every((i) => i.guest_id === null && i.room_id === null));
    assert.equal(p.ready, false);
    assert.ok(p.blockers.includes("falta_huesped") && p.blockers.includes("falta_habitacion"));
});

test("sin huéspedes ni habitaciones explícitos nunca queda lista; con ids explícitos sí", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-03", lines: [{ occupancy: "doble", rooms: 1 }] });
    assert.equal(buildReservationPlan(q).ready, false);
    const ok = buildReservationPlan(q, { assignments: { "L0-R0": { guest_id: 10, room_id: 5, companions: [{ name: "Acompañante Ficticio" }] } } });
    assert.equal(ok.ready, true);
    assert.deepEqual(ok.blockers, []);
    // ids inválidos (0, negativos, decimales) se ignoran
    const bad = buildReservationPlan(q, { assignments: { "L0-R0": { guest_id: 0, room_id: 1.5 } } });
    assert.equal(bad.ready, false);
});

test("asignación por tramo pisa solo lo que declara de la de habitación; misma habitación en fechas que se cruzan se bloquea", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-12", lines: [
        { occupancy: "doble", rooms: 1, dates: ["2026-12-01", "2026-12-02", "2026-12-10", "2026-12-11"] },
        { occupancy: "doble", rooms: 1, dates: ["2026-12-02", "2026-12-03"] },
    ] });
    const p = buildReservationPlan(q, { assignments: { "L0-R0": { guest_id: 1, room_id: 7, companions: [{ name: "Acompañante Ficticio" }] }, "L0-R0-S1": { room_id: 8 }, "L1-R0": { guest_id: 2, room_id: 7, companions: [{ name: "Acompañante Ficticio" }] } } });
    assert.equal(p.items[1].room_id, 8);
    assert.equal(p.items[1].guest_id, 1); // el tramo solo pisa lo que declara; hereda el huésped de la habitación
    assert.ok(p.blockers.includes("solape_en_plan")); // L0-S0 (1–3 dic) y L1 (2–4 dic) en habitación 7
    assert.ok(p.items[0].issues.includes("solape_en_plan") && p.items[2].issues.includes("solape_en_plan"));
});

test("empresa con descuento porcentual: el total aceptado se conserva y el descuento se reparte", async () => {
    const q = await accepted({ ...base, company_id: 1, check_in: "2026-12-01", check_out: "2026-12-08", lines: [{ occupancy: "doble", rooms: 3, dates: ["2026-12-01", "2026-12-02", "2026-12-05", "2026-12-06", "2026-12-07"] }, { occupancy: "single", rooms: 1 }] });
    assert.equal(q.discount_type, "porcentaje");
    assert.ok(q.discount > 0);
    const p = buildReservationPlan(q);
    assert.equal(sumOf(p, "price_total"), q.total);
    assert.equal(sumOf(p, "price_net"), q.net);
    assert.ok(p.reconciles);
    assert.equal(p.commercial.discount_value, 15);
    assert.ok(p.items.every((i) => i.price_iva === i.price_total - i.price_net));
});

test("empresa con descuento de monto fijo que no divide parejo: la suma sigue exacta (mayor resto)", async () => {
    const q = await accepted({ ...base, company_id: 2, check_in: "2026-12-01", check_out: "2026-12-08", lines: [{ occupancy: "triple", rooms: 3, dates: rangeDates("2026-12-01", "2026-12-08") }] });
    const p = buildReservationPlan(q);
    assert.equal(p.items.length, 3);
    assert.equal(sumOf(p, "price_total"), q.total);
    const vals = p.items.map((i) => i.price_total);
    assert.ok(Math.max(...vals) - Math.min(...vals) <= 1); // reparto parejo, diferencia ≤ $1
});

test("tarifas ingresadas con IVA: neto/IVA/total aceptados exactos y reparto proporcional a la tarifa congelada", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-04", lines: [
        { occupancy: "doble", rooms: 1, rate_with_iva: 55555 },
        { occupancy: "single", rooms: 2, rate_with_iva: 33333 },
    ] });
    const p = buildReservationPlan(q);
    assert.equal(sumOf(p, "price_total"), q.total);
    assert.equal(sumOf(p, "price_net"), q.net);
    const doble = p.items.find((i) => i.occupancy === "doble")!;
    assert.equal(doble.price_total, 55555 * 3); // sin descuento: el total de la reserva es la tarifa con IVA × noches
    const singles = p.items.filter((i) => i.occupancy === "single");
    assert.ok(singles.every((s) => s.price_total === 33333 * 3));
});

test("diferencias de redondeo: 7 habitaciones con total no divisible → suma exacta y ninguna reserva negativa", () => {
    const parts = allocateByWeight(100000, Array(7).fill(1));
    assert.equal(parts.reduce((a, b) => a + b, 0), 100000);
    assert.ok(parts.every((x) => x >= 14285 && x <= 14286));
    assert.deepEqual(allocateByWeight(0, [1, 2, 3]), [0, 0, 0]);
    assert.deepEqual(allocateByWeight(10, [0, 0]), [5, 5]); // pesos nulos → reparto parejo
    assert.deepEqual(allocateByWeight(5, []), []);
});

test("no recalcula con tarifas vigentes: cambiar la tabla de tarifas no altera el plan", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-03", lines: [{ occupancy: "doble", rooms: 1 }] });
    const before = JSON.stringify(buildReservationPlan(q));
    // el motor ni siquiera recibe tarifas: el resultado depende solo de la cotización guardada
    assert.equal(JSON.stringify(buildReservationPlan(q)), before);
    assert.equal(buildReservationPlan(q).items[0].price_total, q.total);
});

test("cotización antigua sin dates ni tarifa con IVA: usa el rango y la tarifa neta congelada", () => {
    const old: ConversionQuote = {
        id: 99, number: 99, status: "aceptada", company_id: null, company_name: "Antigua", check_in: "2026-12-01", check_out: "2026-12-04",
        lines: [{ occupancy: "doble", rooms: 2, rate_override: 50000 }],
        discount_type: "ninguno", discount_value: 0, gross: 300000, discount: 0, net: 300000, iva: 57000, total: 357000, conditions: null,
    };
    const p = buildReservationPlan(old);
    assert.equal(p.items.length, 2);
    assert.deepEqual(p.items.map((i) => [i.check_in, i.check_out, i.nights]), [["2026-12-01", "2026-12-04", 3], ["2026-12-01", "2026-12-04", 3]]);
    assert.equal(sumOf(p, "price_total"), 357000);
    assert.ok(p.warnings.some((w) => /antigua/.test(w)));
    assert.equal(p.approximate_allocation, false);
});

test("línea sin tarifa congelada: reparto por noches-habitación con aviso explícito", () => {
    const q: ConversionQuote = {
        id: 5, number: 5, status: "aceptada", company_id: null, company_name: "X", check_in: "2026-12-01", check_out: "2026-12-03",
        lines: [{ occupancy: "single", rooms: 1 }, { occupancy: "doble", rooms: 1 }], discount_type: "ninguno", discount_value: 0, gross: 100, discount: 0, net: 100, iva: 19, total: 119, conditions: null,
    };
    const p = buildReservationPlan(q);
    assert.equal(p.approximate_allocation, true);
    assert.equal(sumOf(p, "price_total"), 119);
    assert.ok(p.warnings.some((w) => /tarifa congelada/.test(w)));
});

test("solo se planifica una cotización aceptada (borrador/enviada bloquean)", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-01", check_out: "2026-12-03", lines: [{ occupancy: "doble", rooms: 1 }] });
    for (const status of ["borrador", "enviada", "rechazada", "vencida"] as const) {
        const p = buildReservationPlan({ ...q, status });
        assert.ok(p.blockers.includes("no_aceptada"), status);
        assert.equal(p.ready, false);
    }
    assert.equal(buildReservationPlan({ ...q, status: "enviada" }, { requireAccepted: false, assignments: { "L0-R0": { guest_id: 1, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] } } }).ready, true);
});

test("sin noches o sin habitaciones → bloquea sin inventar reservas", () => {
    const q: ConversionQuote = { id: 1, number: 1, status: "aceptada", company_id: null, company_name: "X", check_in: "2026-12-05", check_out: "2026-12-05", lines: [{ occupancy: "doble", rooms: 1 }], discount_type: "ninguno", discount_value: 0, gross: 0, discount: 0, net: 0, iva: 0, total: 0, conditions: null };
    const p = buildReservationPlan(q);
    assert.equal(p.items.length, 0);
    assert.ok(p.blockers.includes("sin_noches"));
    assert.equal(p.ready, false);
});

test("conflictos: usa la regla de solape del sistema (salida = entrada no solapa; canceladas no bloquean)", async () => {
    const q = await accepted({ ...base, check_in: "2026-12-10", check_out: "2026-12-12", lines: [{ occupancy: "doble", rooms: 1 }] });
    const p = buildReservationPlan(q, { assignments: { "L0-R0": { guest_id: 1, room_id: 4, companions: [{ name: "Acompañante Ficticio" }] } } });
    const mk = (id: number, ci: string, co: string, status = "confirmed", room = 4) => ({ id, room_id: room, fulfillment_type: "INTERNAL", status, check_in: ci, check_out: co });
    assert.deepEqual(detectPlanConflicts(p, [mk(1, "2026-12-08", "2026-12-10"), mk(2, "2026-12-12", "2026-12-14")]), []); // bordes libres
    assert.equal(detectPlanConflicts(p, [mk(3, "2026-12-11", "2026-12-13")]).length, 1);
    assert.deepEqual(detectPlanConflicts(p, [mk(4, "2026-12-10", "2026-12-12", "cancelled")]), []);
    assert.deepEqual(detectPlanConflicts(p, [mk(5, "2026-12-10", "2026-12-12", "confirmed", 9)]), []);
});

test("cálculo base intacto: el plan coincide con calculateQuote para el mismo contenido", async () => {
    const q = await accepted({ ...base, company_id: 1, check_in: "2026-12-01", check_out: "2026-12-05", lines: [{ occupancy: "cuadruple", rooms: 2 }] });
    const c = calculateQuote({ lines: withTableIva(q.lines as any, rates) as any, rates, discount_type: q.discount_type, discount_value: q.discount_value });
    assert.equal(c.total, q.total);
    assert.equal(sumOf(buildReservationPlan(q), "price_total"), c.total);
});

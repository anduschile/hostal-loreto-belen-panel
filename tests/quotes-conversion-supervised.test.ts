// LB-COT-02: conversión supervisada con repositorios FICTICIOS en memoria (nada toca Supabase).
// Las garantías transaccionales reales (dos transacciones simultáneas, rollback) se prueban en tests/db/run.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { convertQuote, getAssignmentView, sanitizeAssignments, roomsForItem, DEFAULT_EQUIVALENCES, type RoomInfo, type GuestInfo } from "../src/lib/quotes/conversionService";
import { createMemoryGateway } from "../src/lib/quotes/conversionMemory";
import type { QuoteRow } from "../src/lib/quotes/service";

const room = (id: number, code: string, type: string, ad: number, status = "disponible"): RoomInfo => ({ id, code, name: "Hab " + code, room_type: type, capacity_adults: ad, capacity_children: 1, status });
const ROOMS = [room(1, "101", "doble", 2), room(2, "102", "doble", 2), room(3, "103", "doble", 2, "mantenimiento"), room(4, "201", "triple", 3), room(5, "301", "cuadruple", 4), room(6, "401", "matrimonial", 2)];
const GUESTS: GuestInfo[] = [{ id: 10, full_name: "Huésped Ficticio Uno", document_number: "FICT-001", is_active: true }, { id: 11, full_name: "Huésped Ficticio Dos", document_number: "FICT-002", is_active: true }, { id: 12, full_name: "Huésped Inactivo", document_number: "FICT-009", is_active: false }];

function quote(over: Partial<QuoteRow> = {}): QuoteRow {
    return {
        id: 1, number: 7, company_id: 5, company_name: "Empresa Ficticia S.A.", company_rut: null, contact_name: null, contact_email: null,
        check_in: "2027-03-01", check_out: "2027-03-04",
        lines: [{ occupancy: "doble", rooms: 2, nights: 3, dates: ["2027-03-01", "2027-03-02", "2027-03-03"], rate_override: 50000 }],
        discount_type: "ninguno", discount_value: 0, discount_label: null, gross: 300000, discount: 0, net: 300000, iva: 57000, total: 357000,
        validity_days: 7, valid_until: "2027-02-20", conditions: "Incluye desayuno.", notes: null, status: "aceptada", sent_at: "2027-02-10T12:00:00Z",
        conversion_status: "pendiente_asignacion", accepted_via: "cliente", ...over,
    } as QuoteRow;
}
const C1 = [{ name: "Acompañante Ficticio" }]; // el segundo pasajero de una doble debe estar identificado
const A = { "L0-R0": { guest_id: 10, room_id: 1, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } };
const NOW = new Date("2027-02-15T12:00:00Z");
const gw = (q = quote(), reservations: any[] = []) => createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS, reservations }, () => NOW);

test("asignaciones: solo claves de ítem y guest_id/room_id enteros; importes, estados e ids de reserva se rechazan", () => {
    assert.equal(sanitizeAssignments(A).ok, true);
    for (const bad of [{ "L0-R0": { guest_id: 1, room_id: 1, total: 5 } }, { "L0-R0": { guest_id: 1, room_id: 1, status: "confirmed" } }, { "L0-R0": { guest_id: 1, room_id: 1, reservation_id: 3 } },
        { "x": { guest_id: 1 } }, { "L0-R0": { guest_id: "1" } }, { "L0-R0": { guest_id: -1 } }, { "L0-R0": { guest_id: 1.5 } }, [], "x", { "L0-R0": null }]) {
        assert.equal(sanitizeAssignments(bad as any).ok, false, JSON.stringify(bad));
    }
    assert.deepEqual(sanitizeAssignments(undefined), { ok: true, value: {} });
});

test("conversión satisfactoria: una reserva por habitación; montos exactos; pendientes; sin pagos; idempotente", async () => {
    const g = gw();
    const r = await convertQuote(g, { quoteId: 1, assignments: A }, { now: NOW });
    assert.equal(r.result, "generadas");
    assert.equal(g.reservations.length, 2);
    assert.equal(g.reservations.reduce((s, x) => s + (x.total_price ?? 0), 0), 357000, "Σ total_price = total aceptado exacto");
    assert.ok(g.reservations.every((x) => x.status === "pending" && x.quote_id === 1 && x.fulfillment_type === "INTERNAL"));
    assert.ok(g.reservations.every((x) => !("amount_paid" in x) && !("payment" in x)), "aceptar una cotización no marca nada como pagado");
    assert.equal(g.quotes.get(1)!.conversion_status, "reservas_generadas");
    const again = await convertQuote(g, { quoteId: 1, assignments: A }, { now: NOW });
    assert.equal(again.result, "ya_generadas"); assert.equal(g.reservations.length, 2);
});

test("conversión repetida en paralelo: una genera, la otra «ya generadas»; sin duplicados", async () => {
    const g = gw();
    const [a, b] = await Promise.all([convertQuote(g, { quoteId: 1, assignments: A }), convertQuote(g, { quoteId: 1, assignments: A })]);
    assert.deepEqual([a.result, b.result].sort(), ["generadas", "ya_generadas"]);
    assert.equal(g.reservations.length, 2);
});

test("el navegador no impone montos: lo enviado en asignaciones se rechaza y los importes salen de la cotización guardada", async () => {
    const g = gw();
    const r = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, total: 1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } } });
    assert.equal(r.result, "invalido"); assert.equal(g.reservations.length, 0);
});

test("incompleto: sin huésped o sin habitación el plan no está listo y no se crea nada (nunca se inventan datos)", async () => {
    const g = gw();
    const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: C1 } } });
    assert.equal(r.result, "incompleto"); assert.ok(r.blockers.includes("falta_huesped") || r.blockers.includes("falta_habitacion"));
    assert.equal(g.reservations.length, 0); assert.equal(g.quotes.get(1)!.conversion_status, "pendiente_asignacion");
});

test("huésped inexistente o inactivo, habitación fuera de servicio o sin capacidad => rechazado sin efectos", async () => {
    const g = gw();
    for (const [a, re] of [
        [{ "L0-R0": { guest_id: 12, room_id: 1, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } }, /inexistente o inactivo/],
        [{ "L0-R0": { guest_id: 999, room_id: 1, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } }, /inexistente o inactivo/],
        [{ "L0-R0": { guest_id: 10, room_id: 3, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } }, /no disponible para el servicio/],
        [{ "L0-R0": { guest_id: 10, room_id: 999, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 } }, /no disponible para el servicio/],
    ] as const) {
        const r: any = await convertQuote(g, { quoteId: 1, assignments: a as any });
        assert.equal(r.result, "invalido"); assert.match(r.error, re);
    }
    // cuádruple cotizada con 4 ocupantes en una habitación de 2: sin capacidad
    const g2 = createMemoryGateway({ quotes: [quote({ lines: [{ occupancy: "cuadruple", rooms: 1, nights: 3, dates: ["2027-03-01", "2027-03-02", "2027-03-03"], rate_override: 100000 }], gross: 300000, net: 300000, iva: 57000, total: 357000 })], rooms: ROOMS, guests: GUESTS });
    const r2: any = await convertQuote(g2, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: [{ name: "A" }, { name: "B" }, { name: "C" }] } } });
    assert.equal(r2.result, "invalido"); assert.match(r2.error, /capacidad/);
    assert.equal(g.reservations.length + g2.reservations.length, 0);
});

test("single/matrimonial: sin equivalencia configurada se exige confirmación supervisada y queda anotada; con equivalencia explícita no", async () => {
    const q = quote({ lines: [{ occupancy: "single", rooms: 1, nights: 3, dates: ["2027-03-01", "2027-03-02", "2027-03-03"], rate_override: 100000 }], gross: 300000, net: 300000, iva: 57000, total: 357000 });
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS });
    const asg = { "L0-R0": { guest_id: 10, room_id: 6 } }; // matrimonial para una «single»
    const sin: any = await convertQuote(g, { quoteId: 1, assignments: asg });
    assert.equal(sin.result, "invalido"); assert.match(sin.error, /confirmación supervisada/);
    assert.equal(g.reservations.length, 0);
    const conf = await convertQuote(g, { quoteId: 1, assignments: asg, confirmedEquivalences: ["L0-R0-S0"] });
    assert.equal(conf.result, "generadas");
    // regla explícita y configurable
    const g2 = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS });
    const eq = { ...DEFAULT_EQUIVALENCES, single: ["single", "matrimonial"] };
    assert.equal((await convertQuote(g2, { quoteId: 1, assignments: asg }, { eq })).result, "generadas");
    // la lista de compatibles refleja la regla
    const view = await getAssignmentView(gw(q), 1, {}, { eq: DEFAULT_EQUIVALENCES });
    assert.ok(view!.items[0].compatible_room_ids.length === 0 && view!.items[0].other_room_ids.includes(6), "con la regla por omisión ninguna habitación es equivalente a single");
});

test("conflicto en UNA habitación de un grupo: no se crea ninguna reserva, la cotización queda en conflicto y se puede resolver", async () => {
    const g = gw(quote(), [{ id: 900, code: "R-900", status: "confirmed", room_id: 2, check_in: "2027-03-02", check_out: "2027-03-05", fulfillment_type: "INTERNAL" }]);
    const r: any = await convertQuote(g, { quoteId: 1, assignments: A }, { now: NOW });
    assert.equal(r.result, "conflicto"); assert.equal(r.conflicts[0].room_id, 2);
    assert.equal(g.reservations.length, 1, "solo la reserva previa: la de la habitación libre tampoco se creó");
    assert.equal(g.quotes.get(1)!.conversion_status, "conflicto_disponibilidad");
    // recepción reasigna la 102 -> 201? (triple no equivale a doble) usa otra doble libre: liberamos la reserva previa
    g.reservations.splice(0, 1);
    assert.equal((await convertQuote(g, { quoteId: 1, assignments: A }, { now: NOW })).result, "generadas");
});

test("reservas canceladas, holds vencidos y salida == entrada no generan conflicto; conflicto dentro del propio plan sí", async () => {
    const prior = [
        { id: 901, code: "A", status: "cancelled", room_id: 1, check_in: "2027-03-01", check_out: "2027-03-04", fulfillment_type: "INTERNAL" },
        { id: 902, code: "B", status: "pending", hold_expires_at: "2027-01-01T00:00:00Z", room_id: 2, check_in: "2027-03-01", check_out: "2027-03-04", fulfillment_type: "INTERNAL" },
        { id: 903, code: "C", status: "confirmed", room_id: 1, check_in: "2027-02-27", check_out: "2027-03-01", fulfillment_type: "INTERNAL" },
    ];
    assert.equal((await convertQuote(gw(quote(), prior), { quoteId: 1, assignments: A }, { now: NOW })).result, "generadas");
    const dup: any = await convertQuote(gw(), { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 1, companions: C1 } } }, { now: NOW });
    assert.equal(dup.result, "incompleto"); assert.ok(dup.blockers.includes("solape_en_plan"), "el motor detecta el solape interno antes de llegar a la base");
});

test("fallo durante la conversión: ninguna reserva parcial y el estado no cambia", async () => {
    const g = gw();
    g.faults.failAtInsert = 2; // falla al insertar la 2.ª reserva
    await assert.rejects(() => convertQuote(g, { quoteId: 1, assignments: A }), /fallo simulado/);
    assert.equal(g.reservations.length, 0); assert.equal(g.quotes.get(1)!.conversion_status, "pendiente_asignacion");
    assert.equal(g.events.filter((e) => e.type === "conversion_completada").length, 0);
    g.faults.failAtInsert = 0;
    assert.equal((await convertQuote(g, { quoteId: 1, assignments: A })).result, "generadas");
});

test("fechas discontinuas: dos tramos => dos reservas de la misma habitación; montos y noches reconcilian", async () => {
    const q = quote({ check_in: "2027-03-01", check_out: "2027-03-07", lines: [{ occupancy: "doble", rooms: 1, nights: 4, dates: ["2027-03-01", "2027-03-02", "2027-03-05", "2027-03-06"], rate_override: 100000 }], gross: 400000, net: 400000, iva: 76000, total: 476000 });
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS });
    const r = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: C1 } } }, { now: NOW });
    assert.equal(r.result, "generadas"); assert.equal(g.reservations.length, 2);
    assert.deepEqual(g.reservations.map((x) => [x.check_in, x.check_out]), [["2027-03-01", "2027-03-03"], ["2027-03-05", "2027-03-07"]]);
    assert.equal(g.reservations.reduce((s, x) => s + (x.total_price ?? 0), 0), 476000);
});

test("reconciliación exacta con descuento y redondeo: la suma de las reservas == total aceptado", async () => {
    const q = quote({ lines: [{ occupancy: "doble", rooms: 3, nights: 3, dates: ["2027-03-01", "2027-03-02", "2027-03-03"], rate_override: 33333 }], discount_type: "porcentaje", discount_value: 7, gross: 299997, discount: 20999, net: 278998, iva: 53010, total: 332008 });
    const g = createMemoryGateway({ quotes: [q], rooms: ROOMS, guests: GUESTS });
    const r: any = await convertQuote(g, { quoteId: 1, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: C1 }, "L0-R1": { guest_id: 11, room_id: 2, companions: C1 }, "L0-R2": { guest_id: 10, room_id: 6, companions: C1 } } }, { now: NOW, eq: { ...DEFAULT_EQUIVALENCES, doble: ["doble", "matrimonial"] } });
    assert.equal(r.result, "generadas");
    assert.equal(g.reservations.reduce((s, x) => s + (x.total_price ?? 0), 0), 332008);
});

test("no convertible: cotización antigua aceptada (sin origen), no aceptada o rechazada; nunca retroactivo", async () => {
    for (const over of [{ accepted_via: null }, { status: "enviada" as const, accepted_via: null, conversion_status: "sin_reservas" as const }, { status: "rechazada" as const, accepted_via: null }, { conversion_status: "sin_reservas" as const }]) {
        const g = gw(quote(over as any));
        const r: any = await convertQuote(g, { quoteId: 1, assignments: A });
        assert.equal(r.result, "no_convertible", JSON.stringify(over)); assert.equal(g.reservations.length, 0);
    }
    assert.equal((await convertQuote(gw(), { quoteId: 99, assignments: A })).result, "no_convertible");
});

test("vista de asignación: noches contratadas, compatibles por tipo y capacidad, disponibilidad por tramo y conflictos", async () => {
    const g = gw(quote(), [{ id: 900, code: "R-900", status: "confirmed", room_id: 2, check_in: "2027-03-02", check_out: "2027-03-05", fulfillment_type: "INTERNAL" }]);
    const v = await getAssignmentView(g, 1, A, { now: NOW });
    assert.equal(v!.convertible, true); assert.equal(v!.items.length, 2);
    assert.equal(v!.items[0].nights, 3);
    assert.deepEqual(v!.items[0].compatible_room_ids.sort(), [1, 2], "dobles utilizables (la 103 está en mantenimiento)");
    assert.ok(v!.items[0].other_room_ids.includes(4) && !v!.items[0].other_room_ids.includes(3), "la triple es «otra»; la de mantenimiento no aparece");
    assert.deepEqual(v!.conflicts.map((c) => c.key), ["L0-R1-S0"]);
    assert.equal(v!.plan.totals.total, 357000); assert.equal(v!.plan.reconciles, true);
    const legacy = await getAssignmentView(gw(quote({ accepted_via: null })), 1);
    assert.equal(legacy!.convertible, false); assert.match(legacy!.reasons[0], /retroactivas/);
    assert.equal(await getAssignmentView(g, 404), null);
});

test("roomsForItem: respeta capacidad y estado de servicio", () => {
    const r = roomsForItem({ occupancy: "triple", adults: 3 }, ROOMS);
    assert.deepEqual(r.compatible.map((x) => x.code), ["201"]); assert.ok(r.other.every((x) => x.capacity_adults + x.capacity_children >= 3));
});

test("la ruta de conversión: cerrada sin bandera (404), permiso propio y nada de datos del navegador salvo asignaciones", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/app/api/quotes/[id]/convert/route.ts", import.meta.url), "utf8");
    assert.match(src, /requirePermission\("quotes:convert"\)/); assert.match(src, /requirePermission\("quotes:read"\)/);
    assert.equal((src.match(/if \(!conversionEnabled\(\)\)/g) ?? []).length, 2);
    assert.doesNotMatch(src, /console\.|body\.(total|net|status|reservation)/);
    const { can } = await import("../src/lib/auth/permissions");
    assert.deepEqual(["superadmin", "recepcion", "housekeeping"].map((r) => can(r, "quotes:convert")), [true, true, false]);
});

// ---------- Seguimiento (modelo persistente reproducido con repositorios ficticios) ----------
import { buildDemoTracking } from "../src/lib/quotes/demoTracking";
import { buildTrackedQuote, eventLabel } from "../src/lib/quotes/trackingModel";
import { suggestRooms } from "../src/lib/quotes/conversionService";

test("seguimiento: las filas salen de los flujos reales y muestran envío, respuesta, conflictos, reservas e historial", async () => {
    const { tracked } = await buildDemoTracking();
    const by = Object.fromEntries(tracked.map((t) => [t.code, t]));
    const all = Object.values(by);
    assert.equal(all.length, 8);
    // estado comercial efectivo vs conversión
    assert.deepEqual(all.map((t) => `${t.status}/${t.conversion}`).sort(), ["aceptada/conflicto_disponibilidad", "aceptada/pendiente_asignacion", "aceptada/pendiente_asignacion", "aceptada/reservas_generadas", "borrador/sin_reservas", "enviada/sin_reservas", "rechazada/sin_reservas", "vencida/sin_reservas"]);
    const sent = all.filter((t) => t.send);
    assert.equal(sent.length, 7);
    for (const t of sent) {
        assert.match(t.send!.provider_message_id!, /^re_demo_\d+$/); assert.ok(t.send!.to, "destinatario");
        assert.equal(t.send!.delivery, "no_confirmada"); assert.match(t.send!.delivery_label, /NO confirmada/, "aceptado por el proveedor ≠ entregado");
    }
    assert.equal(all.find((t) => t.send?.resends === 1)!.status, "enviada", "un reenvío queda contado");
    // respuestas y origen
    const accepted = all.filter((t) => t.response?.decision === "aceptada");
    assert.deepEqual(accepted.map((t) => t.response!.origin).sort(), ["cliente", "cliente", "cliente", "recepcion"]);
    const rejected = all.find((t) => t.response?.decision === "rechazada")!;
    assert.equal(rejected.response!.reason, "Las fechas cambiaron"); assert.equal(rejected.response!.origin, "cliente");
    // conflicto y reservas vinculadas
    const conflict = all.find((t) => t.conversion === "conflicto_disponibilidad")!;
    assert.ok(conflict.conflicts.length > 0 && conflict.reservations.length === 0, "conflicto: no se creó ninguna reserva");
    assert.ok(conflict.events.some((e) => e.type === "conversion_conflicto"));
    const done = all.find((t) => t.conversion === "reservas_generadas")!;
    assert.equal(done.reservations.length, 1); assert.equal(done.reservations[0].total_price, done.total);
    assert.ok(done.events.some((e) => e.type === "conversion_completada"));
    // la vencida lo es por el paso del tiempo (la fila guardada sigue «enviada»)
    const venc = all.find((t) => t.status === "vencida")!;
    assert.equal(venc.stored_status, "enviada");
    // sin datos personales ni enlaces en la vista de seguimiento
    assert.doesNotMatch(JSON.stringify(tracked), /cotizacion\/[A-Za-z0-9_-]{43}|token/i);
});

test("seguimiento: cotización antigua aceptada se marca sin origen y sin conversión; etiquetas de eventos honestas", () => {
    const q = { ...quote({ accepted_via: null, conversion_status: "sin_reservas" }) };
    const t = buildTrackedQuote(q, [], []);
    assert.equal(t.legacy_accepted, true); assert.match(t.response!.origin_label, /anterior al flujo electrónico/);
    assert.match(eventLabel({ type: "aceptada_cliente", actor: "cliente", at: "x" }), /no es firma electrónica certificada/);
    assert.match(eventLabel({ type: "enviada", actor: "recepcion", at: "x", detail: { to: "a@b.invalid" } }), /aceptada por el proveedor/);
});

test("preselección: sugiere solo habitaciones compatibles y libres, sin repetir; jamás huéspedes", async () => {
    const g = gw(quote(), [{ id: 900, code: "R-900", status: "confirmed", room_id: 1, check_in: "2027-03-02", check_out: "2027-03-05", fulfillment_type: "INTERNAL" }]);
    const v = (await getAssignmentView(g, 1, {}, { now: NOW }))!;
    const s = suggestRooms(v);
    assert.deepEqual(Object.values(s).map((a) => a.room_id).sort(), [2], "la 101 está ocupada, la 103 en mantenimiento: solo cabe la 102 y falta una segunda doble");
    assert.ok(Object.values(s).every((a) => a.guest_id === undefined), "nunca se sugieren huéspedes");
    assert.equal(g.reservations.length, 1, "una preselección no crea ni bloquea nada");
});

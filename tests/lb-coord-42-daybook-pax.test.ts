import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { passengerBreakdown, columnTotals, discrepancyMessage, nightsBetween } from "../src/lib/reservations/daybookPassengers";

const base = { id: 1, room_id: 1, guest_name: "Titular Ficticio", check_in: "2026-12-29", check_out: "2026-12-30", total_price: 110000, status: "confirmed", fulfillment_type: "INTERNAL" };
const comp = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Acompanante Ficticio ${i + 1}` }));

test("individual, doble, triple y cuádruple coherentes: sin advertencia", () => {
    for (const k of [1, 2, 3, 4]) {
        const b = passengerBreakdown({ ...base, adults: k, children: 0, companions_json: comp(k - 1) });
        assert.equal(b.declared, k); assert.equal(b.registered, k); assert.equal(b.discrepancy, "none"); assert.equal(discrepancyMessage(b), null);
    }
});

test("adultos y niños: la ocupación declarada suma ambos y no se suman acompañantes encima", () => {
    const b = passengerBreakdown({ ...base, adults: 2, children: 2, companions_json: comp(3) });
    assert.equal(b.declared, 4); assert.equal(b.registered, 4); assert.equal(b.discrepancy, "none");
});

test("acompañantes faltantes: advertencia informativa 'missing'", () => {
    const b = passengerBreakdown({ ...base, adults: 3, children: 0, companions_json: comp(1) });
    assert.equal(b.discrepancy, "missing"); assert.equal(b.gap, -1);
    assert.match(discrepancyMessage(b)!, /Faltan 1/);
    const none = passengerBreakdown({ ...base, adults: 2, children: 0, companions_json: null });
    assert.equal(none.discrepancy, "missing"); assert.equal(none.declared, 2);
});

test("caso reserva 3551: 2 adultos declarados con 2 acompañantes → 3 registrados, advertencia 'extra', declarados siguen en 2", () => {
    const b = passengerBreakdown({ ...base, adults: 2, children: 0, companions_json: [{ name: "Acompañante Ficticio Uno", document: "" }, { name: "Acompañante Ficticio Dos" }] });
    assert.equal(b.declared, 2); assert.equal(b.registered, 3); assert.equal(b.discrepancy, "extra");
    assert.deepEqual(b.companionNames, ["Acompañante Ficticio Uno", "Acompañante Ficticio Dos"]);
    assert.match(discrepancyMessage(b)!, /no se modificó/);
});

test("acompañantes sin nombre cuentan como registrados; titular ausente no cuenta", () => {
    const b = passengerBreakdown({ ...base, guest_name: "", adults: 2, children: 0, companions_json: [{ name: "A" }, {}] });
    assert.equal(b.companionsRegistered, 2); assert.equal(b.holder, 0); assert.equal(b.registered, 2);
});

test("noches: una y varias; fechas con hora; cruce de mes", () => {
    assert.equal(nightsBetween("2026-12-29", "2026-12-30"), 1);
    assert.equal(nightsBetween("2026-12-29", "2027-01-02"), 4);
    assert.equal(nightsBetween("2026-12-29T00:00:00", "2026-12-31"), 2);
    assert.equal(nightsBetween("x", "y"), 0);
});

test("totales: reservas ≠ habitaciones ≠ pasajeros; reservas del 29-12 (datos reales anonimizados) 5 tarjetas pendientes vs 9 pasajeros del día", () => {
    const mk = (id: number, room: number, ad: number, nc: number, status: string) => ({ ...base, id, room_id: room, adults: ad, children: 0, status, companions_json: nc ? comp(nc) : null });
    const pending = [mk(3547, 29, 2, 0, "confirmed"), mk(3551, 33, 2, 2, "confirmed"), mk(3558, 35, 1, 0, "pending"), mk(3546, 36, 2, 0, "confirmed"), mk(3489, 40, 1, 0, "confirmed")];
    const t = columnTotals(pending);
    assert.equal(t.reservations, 5); assert.equal(t.rooms, 5); assert.equal(t.declaredPassengers, 8); assert.equal(t.withDiscrepancy, 3);
    const day = columnTotals([...pending, mk(3557, 38, 1, 2, "checked_in")]);
    assert.equal(day.reservations, 6); assert.equal(day.declaredPassengers, 9);
});

test("dos reservas en la misma habitación (cambio de habitación/estadías consecutivas) cuentan 1 habitación y 2 reservas; derivaciones aparte", () => {
    const t = columnTotals([{ ...base, id: 1, room_id: 7, adults: 1 }, { ...base, id: 2, room_id: 7, adults: 1 }, { ...base, id: 3, room_id: 9, adults: 2, fulfillment_type: "EXTERNAL" }]);
    assert.equal(t.reservations, 3); assert.equal(t.rooms, 1); assert.equal(t.externals, 1); assert.equal(t.declaredPassengers, 4);
});

test("estadía de varias noches y estados: la función no excluye ni altera por estado (el filtro de canceladas está en la consulta)", () => {
    const b = passengerBreakdown({ ...base, check_out: "2027-01-01", adults: 1, children: 0, status: "checked_in" });
    assert.equal(b.nights, 3);
    const src = readFileSync("src/lib/data/daybook.ts", "utf8");
    assert.match(src, /not\("status", "in", "\(cancelled,rechazada\)"\)/);
});

test("no muta la reserva de entrada ni valores históricos (precio, ocupación, JSON)", () => {
    const r = { ...base, adults: 2, children: 1, companions_json: comp(2) };
    const snap = JSON.stringify(r);
    passengerBreakdown(r); columnTotals([r]);
    assert.equal(JSON.stringify(r), snap);
});

test("la UI conserva check-in/check-out/facturación y permisos; sin escrituras nuevas", () => {
    const ui = readFileSync("src/app/panel/libro-dia/DaybookClient.tsx", "utf8");
    assert.match(ui, /updateStatus\(r\.id, "checked_in", "Check-in"\)/);
    assert.match(ui, /updateStatus\(r\.id, "checked_out", "Check-out"\)/);
    assert.match(ui, /CheckoutDocDialog/);
    assert.equal((ui.match(/fetch\(/g) ?? []).length, 3, "solo las 3 llamadas previas (estado, facturar, N° factura)");
    const page = readFileSync("src/app/panel/libro-dia/page.tsx", "utf8");
    assert.match(page, /requirePagePermission\("\/panel\/libro-dia"\)/);
    const api = readFileSync("src/app/api/daybook/route.ts", "utf8");
    assert.match(api, /daybook:read/); assert.match(api, /daybook:invoice/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyDay, columnTotals, sameDayHolderOverlap, passengerBreakdown } from "../src/lib/reservations/daybookPassengers";

const D = "2026-12-29";
let seq = 100;
const mk = (o: Record<string, unknown>) => ({ id: ++seq, room_id: seq, guest_id: seq, guest_name: "Titular Ficticio", adults: 1, children: 0, companions_json: null, total_price: 65000, fulfillment_type: "INTERNAL", status: "confirmed", check_in: D, check_out: "2026-12-30", ...o }) as any;
const ids = (l: any[]) => l.map((r) => r.id).sort();

test("antes y después del check-in: la reserva pasa de llegada pendiente a ya ingresada y hospedada; el acumulado del día no cambia", () => {
    const a = mk({ id: 1, adults: 2, check_out: "2026-12-31" });
    const before = classifyDay([a], D);
    assert.deepEqual(ids(before.arrivalsPending), [1]); assert.equal(before.staying.length, 0); assert.equal(before.arrivalsDone.length, 0);
    const after = classifyDay([{ ...a, status: "checked_in" }], D);
    assert.equal(after.arrivalsPending.length, 0); assert.deepEqual(ids(after.arrivalsDone), [1]); assert.deepEqual(ids(after.staying), [1]);
    for (const c of [before, after]) assert.equal(columnTotals([...c.arrivalsPending, ...c.arrivalsDone]).declaredPassengers, 2); // acumulado estable
    assert.equal(after.unique.length, 1, "no se cuenta dos veces (llegada realizada + hospedada)");
    assert.equal(columnTotals(after.unique).declaredPassengers, 2);
});

test("antes y después del check-out: salida pendiente → realizada; sale de hospedados; acumulado de salidas estable", () => {
    const r = mk({ id: 2, status: "checked_in", check_in: "2026-12-27", check_out: D, adults: 3 });
    const before = classifyDay([r], D);
    assert.deepEqual(ids(before.departuresPending), [2]); assert.equal(before.departuresDone.length, 0); assert.equal(before.staying.length, 0, "el día de salida ya no es hospedado vigente (salida > día)");
    const after = classifyDay([{ ...r, status: "checked_out" }], D);
    assert.equal(after.departuresPending.length, 0); assert.deepEqual(ids(after.departuresDone), [2]);
    assert.equal(columnTotals([...before.departuresPending, ...before.departuresDone]).declaredPassengers, 3);
    assert.equal(columnTotals([...after.departuresPending, ...after.departuresDone]).declaredPassengers, 3);
});

test("hospedados: solo check-in efectivo; confirmadas/pendientes futuras, canceladas, rechazadas y derivaciones no cuentan", () => {
    const list = [
        mk({ id: 10, status: "checked_in", check_in: "2026-12-28", check_out: "2026-12-31" }),
        mk({ id: 11, status: "confirmed", check_in: "2026-12-28", check_out: "2026-12-31" }),   // confirmada sin ingreso: no es hospedada
        mk({ id: 12, status: "pending" }),
        mk({ id: 13, status: "cancelled" }), mk({ id: 14, status: "rechazada", check_in: "2026-12-28", check_out: "2026-12-31" }),
        mk({ id: 15, status: "confirmed", fulfillment_type: "EXTERNAL", check_in: "2026-12-28", check_out: "2026-12-31" }),
    ];
    const c = classifyDay(list, D);
    assert.deepEqual(ids(c.staying), [10]);
    assert.deepEqual(ids(c.arrivalsPending), [12]);
    assert.ok(!c.unique.some((r: any) => r.id === 13 || r.id === 14));
});

test("reservas pendientes: llegan pendientes, no hospedadas ni salientes", () => {
    const c = classifyDay([mk({ id: 20, status: "pending", check_out: D })], D);
    assert.deepEqual(ids(c.arrivalsPending), [20]); assert.equal(c.departuresPending.length, 0); assert.equal(c.staying.length, 0);
});

test("salida del mismo día con llegada en la misma habitación: dos reservas, una habitación, personas distintas", () => {
    const out = mk({ id: 30, room_id: 5, guest_id: 1, status: "checked_in", check_in: "2026-12-28", check_out: D, adults: 2 });
    const inn = mk({ id: 31, room_id: 5, guest_id: 2, status: "confirmed", adults: 1 });
    const c = classifyDay([out, inn], D);
    const t = columnTotals(c.unique);
    assert.equal(t.reservations, 2); assert.equal(t.rooms, 1); assert.equal(t.declaredPassengers, 3);
    assert.deepEqual(sameDayHolderOverlap(c), []);
});

test("cambio de habitación: misma reserva (mismo id) no se duplica; partida en dos reservas con el mismo titular se avisa", () => {
    const moved = mk({ id: 40, room_id: 9, status: "checked_in", check_in: "2026-12-28", check_out: "2026-12-31" });
    assert.equal(classifyDay([moved], D).unique.length, 1);
    const split = [mk({ id: 41, room_id: 6, guest_id: 77, status: "checked_in", check_in: "2026-12-28", check_out: D }), mk({ id: 42, room_id: 7, guest_id: 77, status: "confirmed", check_out: "2026-12-31" })];
    assert.deepEqual(sameDayHolderOverlap(classifyDay(split, D)), [77]);
});

test("una reserva con llegada Y estadía no se cuenta dos veces en el total general; varias noches", () => {
    const multi = mk({ id: 50, status: "checked_in", check_in: D, check_out: "2027-01-02", adults: 2, children: 1 });
    const c = classifyDay([multi], D);
    assert.equal(c.arrivalsDone.length + c.staying.length, 2);
    assert.equal(columnTotals(c.unique).declaredPassengers, 3);
    assert.equal(passengerBreakdown(multi).nights, 4);
});

test("estancia de llegada y salida el mismo día ya cerrada: llegada realizada y salida realizada, 1 sola en el total", () => {
    const c = classifyDay([mk({ id: 60, status: "checked_out", check_in: D, check_out: D })], D);
    assert.equal(c.arrivalsDone.length, 1); assert.equal(c.departuresDone.length, 1); assert.equal(c.unique.length, 1);
});

test("clasificar con datos inconsistentes (ocupación vs registrados) no muta ni escribe", () => {
    const bad = mk({ id: 70, adults: 1, companions_json: [{ name: "A" }, { name: "B" }, { name: "C" }], guest_name: "" });
    const snap = JSON.stringify(bad);
    const c = classifyDay([bad], D); columnTotals(c.unique); passengerBreakdown(bad);
    assert.equal(JSON.stringify(bad), snap);
    for (const f of ["src/lib/reservations/daybookPassengers.ts", "src/lib/reservations/tooltipFacts.ts"]) {
        assert.doesNotMatch(readFileSync(f, "utf8"), /\.(update|insert|delete|upsert|rpc)\(|fetch\(/);
    }
});

test("la UI usa la clasificación única y conserva acciones", () => {
    const ui = readFileSync("src/app/panel/libro-dia/DaybookClient.tsx", "utf8");
    assert.match(ui, /classifyDay\(entries, date\)/);
    assert.match(ui, /updateStatus\(r\.id, "checked_in", "Check-in"\)/);
    assert.match(ui, /updateStatus\(r\.id, "checked_out", "Check-out"\)/);
    assert.equal((ui.match(/fetch\(/g) ?? []).length, 3);
});

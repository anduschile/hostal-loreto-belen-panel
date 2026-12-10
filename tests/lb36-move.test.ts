// LB-36 — Traslado de reservas entre habitaciones: reglas puras y servicio con una base en memoria (datos ficticios).
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateTarget, reservationMovability, paxOf, roomCapacity, buildMoveNote, isImportedChannelReservation } from "../src/lib/reservations/move";
import { getMoveOptions, moveReservation, type MoveDeps, type StoredMoveReservation } from "../src/lib/reservations/moveService";
import { findOverlaps } from "../src/lib/reservations/overlap";

type Row = StoredMoveReservation & { guest_id: number; company_id: number | null; total_price: number; hostal_guests?: any };
const rooms = [
    { id: 1, name: "101", status: "disponible", capacity_adults: 2, capacity_children: 0 },
    { id: 2, name: "102", status: "disponible", capacity_adults: 3, capacity_children: 0 },
    { id: 3, name: "103", status: "mantenimiento", capacity_adults: 2, capacity_children: 0 },
    { id: 4, name: "104", status: "fuera_servicio", capacity_adults: 2, capacity_children: 0 },
    { id: 5, name: "105", status: "disponible", capacity_adults: 1, capacity_children: 0 },
    { id: 6, name: "106", status: "archivada", capacity_adults: 4, capacity_children: 0 },
    { id: 7, name: "107", status: "limpieza", capacity_adults: 2, capacity_children: 1 },
];
const base = (o: Partial<Row> = {}): Row => ({
    id: 10, code: "R10", room_id: 1, fulfillment_type: "INTERNAL", status: "confirmed", source: "web", check_in: "2026-12-10", check_out: "2026-12-13",
    adults: 2, children: 0, notes: "Nota previa [Pago: efectivo]", guest_id: 99, company_id: 5, total_price: 120000, ...o,
});

// La base real se prueba en tests/db/run-lb37.mjs (PostgreSQL local). Aquí el RPC se simula con la misma regla para probar el mapeo del servicio.
function fakeDb(rows: Row[], hooks: { beforeAtomic?: () => void; failApply?: boolean; missingFn?: boolean } = {}) {
    const writes: any[] = [];
    const deps: MoveDeps = {
        async getReservation(id) { const r = rows.find((x) => x.id === id); return r ? { ...r } : null; },
        async getRooms() { return rooms; },
        async findConflicts(q) {
            return findOverlaps(rows as any[], q).map((r: any) => ({ id: r.id, code: r.code ?? null, status: r.status, check_in: r.check_in, check_out: r.check_out, guest_name: "Huésped Ficticio" }));
        },
        async atomicReschedule() { throw new Error("no usado en lb36"); },
        async atomicMove(a) {
            if (hooks.missingFn) throw new Error("hostal_move_reservation: Could not find the function public.hostal_move_reservation in the schema cache");
            if (hooks.failApply) throw new Error("boom");
            hooks.beforeAtomic?.();
            const r = rows.find((x) => x.id === a.id)!;
            if (r.room_id !== a.expected.room_id || r.check_in !== a.expected.check_in || r.check_out !== a.expected.check_out) return { ok: false, error: "reserva_modificada" };
            const conflicts = findOverlaps(rows as any[], { room_id: a.toRoomId, check_in: r.check_in, check_out: r.check_out, exclude_id: r.id }) as any[];
            if (conflicts.length) return { ok: false, error: "habitacion_ocupada", reason: "occupied", conflicts: conflicts.map((c) => ({ id: c.id, code: c.code ?? null, status: c.status, check_in: c.check_in, check_out: c.check_out, guest_name: null })) };
            writes.push({ room_id: a.toRoomId, notes: a.note });
            r.room_id = a.toRoomId; r.notes = r.notes ? `${r.notes}
${a.note}` : a.note;
            return { ok: true };
        },
    };
    return { deps, writes };
}

test("traslado válido: cambia solo room_id; fechas, tarifa, huésped, empresa, estado y notas previas se conservan", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows);
    const r = await moveReservation({ id: 10, toRoomId: 2, actor: "Recepción [abcd1234]", expected: { room_id: 1, check_in: "2026-12-10", check_out: "2026-12-13" }, now: new Date("2026-12-08T15:00:00Z") }, deps);
    assert.equal(r.ok, true);
    const row = rows[0];
    assert.equal(row.room_id, 2);
    assert.equal(row.check_in, "2026-12-10"); assert.equal(row.check_out, "2026-12-13");
    assert.equal(row.total_price, 120000); assert.equal(row.guest_id, 99); assert.equal(row.company_id, 5); assert.equal(row.status, "confirmed");
    assert.ok(row.notes!.startsWith("Nota previa [Pago: efectivo]\nTraslado de habitación: 101 → 102 por Recepción [abcd1234]"));
    assert.deepEqual(Object.keys(writes[0]).sort(), ["notes", "room_id"]);
});

test("ocupación menor en habitación de mayor capacidad: permitido y sin tocar la tarifa", async () => {
    const rows = [base({ adults: 1 })];
    const { deps } = fakeDb(rows);
    assert.equal((await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, deps)).ok, true);
    assert.equal(rows[0].total_price, 120000);
});

test("superposición: habitación ocupada en cualquier día de la estadía se rechaza, y no se escribe nada", async () => {
    const rows = [base(), base({ id: 11, code: "R11", room_id: 2, check_in: "2026-12-12", check_out: "2026-12-15" })];
    const { deps, writes } = fakeDb(rows);
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, deps);
    assert.equal(r.ok, false); assert.equal(r.status, 409); assert.equal(r.error, "habitacion_ocupada"); assert.equal(r.conflicts[0].code, "R11");
    assert.equal(writes.length, 0); assert.equal(rows[0].room_id, 1);
});

test("el día de salida queda libre: reserva contigua no es conflicto", async () => {
    const rows = [base(), base({ id: 11, code: "R11", room_id: 2, check_in: "2026-12-13", check_out: "2026-12-15" }), base({ id: 12, code: "R12", room_id: 2, check_in: "2026-12-08", check_out: "2026-12-10" })];
    assert.equal((await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, fakeDb(rows).deps)).ok, true);
});

test("reservas canceladas / check-out no bloquean el destino", async () => {
    const rows = [base(), base({ id: 11, room_id: 2, status: "cancelled" }), base({ id: 12, room_id: 2, status: "checked_out" })];
    assert.equal((await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, fakeDb(rows).deps)).ok, true);
});

test("destinos inválidos: mantenimiento, fuera de servicio, archivada, capacidad insuficiente, misma habitación, inexistente", async () => {
    const cases: [number, string][] = [[3, "room_out_of_service"], [4, "room_out_of_service"], [6, "room_archived"], [5, "capacity"], [1, "same_room"], [999, "room_not_found"]];
    for (const [to, reason] of cases) {
        const rows = [base()];
        const { deps, writes } = fakeDb(rows);
        const r: any = await moveReservation({ id: 10, toRoomId: to, actor: "x" }, deps);
        assert.equal(r.ok, false, `hab ${to}`); assert.equal(r.reason, reason, `hab ${to}`); assert.equal(writes.length, 0);
    }
});

test("capacidad cuenta adultos + niños contra capacidad total; estado 'limpieza' (operativo) no bloquea", () => {
    assert.equal(paxOf({ adults: 2, children: 1 }), 3); assert.equal(roomCapacity(rooms[6]), 3);
    assert.equal(evaluateTarget(base({ adults: 2, children: 1 }), rooms[6], false).ok, true);
    assert.equal(evaluateTarget(base({ adults: 3, children: 1 }), rooms[6], false).reason, "capacity");
});

test("reservas que no se trasladan: importadas de canal (LB-35), bloqueos, derivaciones, canceladas, finalizadas", async () => {
    for (const o of [{ source: "ical:booking" }, { source: "ical:airbnb", status: "blocked" }, { status: "blocked" }, { fulfillment_type: "EXTERNAL", room_id: null }, { status: "cancelled" }, { status: "checked_out" }, { status: "rechazada" }] as Partial<Row>[]) {
        const rows = [base(o)];
        const { deps, writes } = fakeDb(rows);
        const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, deps);
        assert.equal(r.ok, false, JSON.stringify(o)); assert.equal(writes.length, 0);
        assert.equal(reservationMovability(base(o)).ok, false);
    }
    assert.equal(isImportedChannelReservation({ source: "ical:booking" }), true);
    assert.equal(isImportedChannelReservation({ source: "web" }), false);
    assert.equal(reservationMovability(base({ status: "checked_in" })).ok, true);
    assert.equal(reservationMovability(base({ status: "pending" })).ok, true);
});

test("concurrencia 1: la reserva cambió entre que el usuario la vio y confirmó -> 409, sin escribir", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows);
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x", expected: { room_id: 1, check_in: "2026-12-10", check_out: "2026-12-14" } }, deps);
    assert.equal(r.status, 409); assert.equal(r.error, "reserva_modificada"); assert.equal(writes.length, 0);
});

test("concurrencia 2: la reserva cambia de fechas DESPUÉS de leerla -> la base lo detecta y no escribe", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows, { beforeAtomic: () => { rows[0].check_out = "2026-12-14"; } });
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, deps);
    assert.equal(r.ok, false); assert.equal(r.status, 409); assert.equal(r.error, "reserva_modificada");
    assert.equal(rows[0].room_id, 1); assert.equal(writes.length, 0);
});

test("concurrencia 3: otra reserva toma la habitación destino justo antes de escribir -> 409 con el conflicto, sin escribir", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows, { beforeAtomic: () => { rows.push(base({ id: 20, code: "R20", room_id: 2, check_in: "2026-12-11", check_out: "2026-12-12" })); } });
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, deps);
    assert.equal(r.ok, false); assert.equal(r.status, 409); assert.equal(r.error, "habitacion_ocupada"); assert.equal(r.conflicts[0].code, "R20");
    assert.equal(rows[0].room_id, 1); assert.equal(rows[0].notes, "Nota previa [Pago: efectivo]"); assert.equal(writes.length, 0);
});

test("migración LB-36 sin aplicar: el traslado falla cerrado (503) y no escribe", async () => {
    const rows = [base()];
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, fakeDb(rows, { missingFn: true }).deps);
    assert.equal(r.status, 503); assert.equal(r.error, "traslado_no_disponible"); assert.equal(rows[0].room_id, 1);
});

test("habitación con is_archived=true se rechaza aunque su estado sea 'disponible'", async () => {
    const room = { id: 8, name: "108", status: "disponible", is_archived: true, capacity_adults: 4, capacity_children: 0 };
    assert.equal(evaluateTarget(base(), room, false).reason, "room_archived");
    assert.equal(evaluateTarget(base(), { ...room, is_archived: false }, false).ok, true);
});

test("falla de escritura: error 500 y la reserva queda donde estaba", async () => {
    const rows = [base()];
    const r: any = await moveReservation({ id: 10, toRoomId: 2, actor: "x" }, fakeDb(rows, { failApply: true }).deps);
    assert.equal(r.status, 500); assert.equal(rows[0].room_id, 1);
});

test("reserva inexistente -> 404", async () => {
    const r: any = await moveReservation({ id: 777, toRoomId: 2, actor: "x" }, fakeDb([]).deps);
    assert.equal(r.status, 404);
});

test("opciones para el calendario: disponible / ocupada / cada motivo de bloqueo", async () => {
    const rows = [base(), base({ id: 11, code: "R11", room_id: 2, check_in: "2026-12-11", check_out: "2026-12-12" })];
    const r: any = await getMoveOptions(10, fakeDb(rows).deps);
    const by = Object.fromEntries(r.options.map((o: any) => [o.room_id, o]));
    assert.equal(r.movable, true);
    assert.deepEqual([by[1].reason, by[2].reason, by[3].reason, by[4].reason, by[5].reason, by[6].reason], ["same_room", "occupied", "room_out_of_service", "room_out_of_service", "capacity", "room_archived"]);
    assert.equal(by[7].ok, true);
    const imp: any = await getMoveOptions(10, fakeDb([base({ source: "ical:booking" })]).deps);
    assert.equal(imp.movable, false); assert.ok(imp.options.every((o: any) => !o.ok && o.reason === "imported_channel"));
});

test("nota de auditoría: texto y hora de Santiago", () => {
    assert.equal(buildMoveNote("101", "102", "Ana [12345678]", new Date("2026-12-08T15:30:00Z")), "Traslado de habitación: 101 → 102 por Ana [12345678] el 08/12/2026 12:30");
});

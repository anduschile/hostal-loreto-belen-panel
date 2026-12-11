// PANEL-54 — Traslado con cambio de fechas (horizontal / vertical / diagonal): servicio con base en memoria (datos ficticios).
// La base real se prueba en tests/db y con el script de Supabase gestionado (P54). Aquí se fija la lógica: duración, importe, historial,
// exclusión de la propia reserva, entrada inclusiva/salida exclusiva, estados, canal, habitación no operativa y concurrencia (CAS).
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDaysISO, buildDatesEditNote, buildRescheduleNote, isIsoDay, nightsBetweenISO } from "../src/lib/reservations/move";
import { getMoveOptions, moveReservation, type MoveDeps, type StoredMoveReservation } from "../src/lib/reservations/moveService";
import { findOverlaps } from "../src/lib/reservations/overlap";

type Row = StoredMoveReservation & { nights?: number | null; total_price: number };
const rooms = [
    { id: 1, name: "T2-2", status: "disponible", capacity_adults: 3, capacity_children: 0 },
    { id: 2, name: "T2-4", status: "disponible", capacity_adults: 4, capacity_children: 0 },
    { id: 3, name: "T2-5", status: "mantenimiento", capacity_adults: 4, capacity_children: 0 },
];
const base = (o: Partial<Row> = {}): Row => ({
    id: 10, code: "P54-A", room_id: 1, fulfillment_type: "INTERNAL", status: "confirmed", source: "manual", check_in: "2027-03-10", check_out: "2027-03-13",
    adults: 2, children: 0, notes: "previa", total_price: 150000, nights: 3, ...o,
});

function fakeDb(rows: Row[], hooks: { beforeAtomic?: () => void; triggerBusy?: boolean } = {}) {
    const writes: any[] = [];
    const deps: MoveDeps = {
        async getReservation(id) { const r = rows.find((x) => x.id === id); return r ? { ...r } : null; },
        async getRooms() { return rooms; },
        async findConflicts(q) { return findOverlaps(rows as any[], q).map((r: any) => ({ id: r.id, code: r.code ?? null, status: r.status, check_in: r.check_in, check_out: r.check_out, guest_name: null })); },
        // PANEL-55 A: el traslado (con o sin fechas) es SIEMPRE la RPC hostal_move_reservation; este fake aplica sus mismas reglas bajo una sola decisión.
        async atomicMove(a) {
            hooks.beforeAtomic?.();
            const r = rows.find((x) => x.id === a.id)!;
            if (r.room_id !== a.expected.room_id || r.check_in !== a.expected.check_in || r.check_out !== a.expected.check_out || (a.expected.status !== null && r.status !== a.expected.status)) return { ok: false, error: "reserva_modificada" };
            const toIn = a.toCheckIn ?? r.check_in, toOut = a.toCheckOut ?? r.check_out;
            const c = findOverlaps(rows as any[], { room_id: a.toRoomId, check_in: toIn, check_out: toOut, exclude_id: r.id }) as any[];
            if (c.length) return { ok: false, error: "habitacion_ocupada", reason: "occupied", conflicts: c.map((x) => ({ id: x.id, code: x.code ?? null, status: x.status, check_in: x.check_in, check_out: x.check_out, guest_name: null })) };
            writes.push(Object.keys({ room_id: 0, check_in: 0, check_out: 0, ...(a.toCheckIn ? { nights: 0 } : {}), notes: 0, updated_at: 0 }));
            Object.assign(r, { room_id: a.toRoomId, check_in: toIn, check_out: toOut, ...(a.toCheckIn ? { nights: nightsBetweenISO(toIn, toOut) } : {}), notes: r.notes ? r.notes + "\n" + a.note : a.note });
            return { ok: true };
        },
    };
    return { deps, writes };
}
const mv = (rows: Row[], extra: any, hooks?: any) => moveReservation({ id: 10, toRoomId: 1, actor: "Recepción [abcd1234]", now: new Date("2027-03-01T15:00:00Z"), ...extra }, fakeDb(rows, hooks).deps);

test("fechas: aritmética UTC y validación", () => {
    assert.equal(addDaysISO("2027-03-31", 1), "2027-04-01");
    assert.equal(addDaysISO("2027-10-31", 1), "2027-11-01");
    assert.equal(nightsBetweenISO("2027-03-10", "2027-03-13"), 3);
    assert.equal(isIsoDay("2027-02-29"), false); assert.equal(isIsoDay("2028-02-29"), true);
});

test("horizontal: misma habitación, nuevas fechas libres -> cambia fechas y noches, conserva importe, deja historial", async () => {
    const rows = [base()];
    const r: any = await mv(rows, { toRoomId: 1, toCheckIn: "2027-03-15", toCheckOut: "2027-03-18" });
    assert.equal(r.ok, true);
    assert.deepEqual([rows[0].room_id, rows[0].check_in, rows[0].check_out, rows[0].nights, rows[0].total_price], [1, "2027-03-15", "2027-03-18", 3, 150000]);
    assert.ok(rows[0].notes!.startsWith("previa\nCambio de fechas en T2-2 por Recepción [abcd1234]"));
    assert.match(rows[0].notes!, /2027-03-10 → 2027-03-13 pasan a 2027-03-15 → 2027-03-18/);
});

test("horizontal: nuevas fechas ocupadas por otra reserva -> 409 con el conflicto, sin escribir", async () => {
    const rows = [base(), base({ id: 20, code: "P54-B", check_in: "2027-03-16", check_out: "2027-03-17" })];
    const r: any = await mv(rows, { toCheckIn: "2027-03-15", toCheckOut: "2027-03-18" });
    assert.equal(r.status, 409); assert.equal(r.error, "habitacion_ocupada"); assert.equal(r.conflicts[0].code, "P54-B");
    assert.equal(rows[0].check_in, "2027-03-10");
});

test("solapamiento parcial con la PROPIA reserva no es conflicto (se excluye a sí misma)", async () => {
    const rows = [base()];
    const r: any = await mv(rows, { toCheckIn: "2027-03-11", toCheckOut: "2027-03-14" });
    assert.equal(r.ok, true); assert.equal(rows[0].check_in, "2027-03-11");
});

test("entrada = salida de otra reserva y salida = entrada de otra: no hay falso solapamiento", async () => {
    const rows = [base(), base({ id: 20, code: "X", check_in: "2027-03-05", check_out: "2027-03-08" }), base({ id: 21, code: "Y", check_in: "2027-03-20", check_out: "2027-03-22" })];
    assert.equal(((await mv(rows, { toCheckIn: "2027-03-08", toCheckOut: "2027-03-11" })) as any).ok, true);
    assert.equal(((await mv(rows, { toCheckIn: "2027-03-17", toCheckOut: "2027-03-20" })) as any).ok, true);
});

test("solapamiento real de un día se rechaza", async () => {
    const rows = [base(), base({ id: 20, code: "X", check_in: "2027-03-05", check_out: "2027-03-09" })];
    const r: any = await mv(rows, { toCheckIn: "2027-03-08", toCheckOut: "2027-03-11" });
    assert.equal(r.status, 409);
});

test("vertical (otra habitación, mismas fechas) = traslado clásico; fechas iguales a las actuales no activan el cambio de fechas", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows);
    const r: any = await moveReservation({ id: 10, toRoomId: 2, toCheckIn: "2027-03-10", toCheckOut: "2027-03-13", actor: "x" }, deps);
    assert.equal(r.ok, true); assert.equal(rows[0].room_id, 2); assert.equal(rows[0].nights, 3);
    assert.equal(writes[0].includes("nights"), false); // sin cambio de fechas no se reescribe nights
    assert.equal(r.data.dates_changed, undefined);
});

test("diagonal: otra habitación y nuevas fechas -> una sola escritura con room_id+fechas+noches+notas (nunca el importe)", async () => {
    const rows = [base()];
    const { deps, writes } = fakeDb(rows);
    const r: any = await moveReservation({ id: 10, toRoomId: 2, toCheckIn: "2027-03-20", toCheckOut: "2027-03-23", actor: "Ana [1]", now: new Date("2027-03-01T15:00:00Z") }, deps);
    assert.equal(r.ok, true); assert.equal(writes.length, 1);
    assert.ok(!writes[0].includes("total_price") && !writes[0].includes("status"));
    assert.deepEqual([rows[0].room_id, rows[0].check_in, rows[0].check_out, rows[0].total_price], [2, "2027-03-20", "2027-03-23", 150000]);
    assert.match(rows[0].notes!, /Traslado de habitación y fechas: T2-2 → T2-4 por Ana \[1\]/);
});

test("reserva de varias noches (5): conserva la duración; una duración distinta se rechaza", async () => {
    const rows = [base({ check_in: "2027-04-01", check_out: "2027-04-06", nights: 5 })];
    assert.equal(((await mv(rows, { toCheckIn: "2027-04-10", toCheckOut: "2027-04-15" })) as any).ok, true);
    const r: any = await mv(rows, { toCheckIn: "2027-04-20", toCheckOut: "2027-04-22" });
    assert.equal(r.status, 422); assert.equal(r.reason, "duration_changed");
    assert.equal(rows[0].check_in, "2027-04-10");
});

test("habitación no operativa, reserva importada, estado no trasladable y check-in realizado con otras fechas", async () => {
    assert.equal(((await mv([base()], { toRoomId: 3, toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" })) as any).reason, "room_out_of_service");
    assert.equal(((await mv([base({ source: "ical:booking" })], { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" })) as any).reason, "imported_channel");
    assert.equal(((await mv([base({ status: "checked_out" })], { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" })) as any).reason, "reservation_not_movable");
    assert.equal(((await mv([base({ status: "cancelled" })], { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" })) as any).reason, "reservation_not_movable");
    const ci: any = await mv([base({ status: "checked_in" })], { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" });
    assert.equal(ci.reason, "checked_in_dates");
});

test("sin cambios: misma habitación y mismas fechas -> same_room, no escribe; fechas inválidas -> 400", async () => {
    const rows = [base()];
    const r: any = await mv(rows, { toRoomId: 1, toCheckIn: "2027-03-10", toCheckOut: "2027-03-13" });
    assert.equal(r.status, 422); assert.equal(r.reason, "same_room");
    assert.equal(((await mv(rows, { toCheckIn: "2027-03-13", toCheckOut: "2027-03-10" })) as any).status, 400);
    assert.equal(((await mv(rows, { toCheckIn: "2027-03-12" })) as any).status, 400);
    assert.equal(((await mv(rows, { toCheckIn: "2027-02-30", toCheckOut: "2027-03-03" })) as any).status, 400);
});

test("concurrencia: la reserva se modifica entre la lectura y la escritura -> 409 reserva_modificada; otra ocupa el destino -> 409 habitacion_ocupada", async () => {
    const a = [base()];
    const r1: any = await mv(a, { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" }, { beforeAtomic: () => { a[0].check_in = "2027-03-09"; a[0].check_out = "2027-03-12"; } });
    assert.equal(r1.status, 409); assert.equal(r1.error, "reserva_modificada"); assert.equal(a[0].check_in, "2027-03-09");
    const b = [base()];
    const r2: any = await mv(b, { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" }, { beforeAtomic: () => { b.push(base({ id: 30, code: "Z", check_in: "2027-03-21", check_out: "2027-03-22" })); } });
    assert.equal(r2.status, 409); assert.equal(r2.error, "habitacion_ocupada"); assert.equal(b[0].check_in, "2027-03-10");
    // otro operador cambia el ESTADO entre la lectura y la escritura: la base lo detecta (p_expected_status)
    const c = [base()];
    const r3: any = await mv(c, { toCheckIn: "2027-03-20", toCheckOut: "2027-03-23" }, { beforeAtomic: () => { c[0].status = "pending"; } });
    assert.equal(r3.status, 409); assert.equal(r3.error, "reserva_modificada"); assert.equal(c[0].check_in, "2027-03-10");
});

test("opciones con fechas destino: la propia habitación sale disponible si cambian las fechas y no hay conflicto; datos recalculados en cada consulta", async () => {
    const rows = [base(), base({ id: 20, code: "O", room_id: 2, check_in: "2027-03-15", check_out: "2027-03-16" })];
    const { deps } = fakeDb(rows);
    const same: any = await getMoveOptions(10, deps);
    assert.equal(same.options.find((o: any) => o.room_id === 1).reason, "same_room");
    const a: any = await getMoveOptions(10, deps, { check_in: "2027-03-14", check_out: "2027-03-17" });
    assert.equal(a.options.find((o: any) => o.room_id === 1).ok, true);
    assert.equal(a.options.find((o: any) => o.room_id === 2).reason, "occupied");
    const b: any = await getMoveOptions(10, deps, { check_in: "2027-03-16", check_out: "2027-03-19" }); // entrada = salida de O
    assert.equal(b.options.find((o: any) => o.room_id === 2).ok, true);
    assert.equal(((await getMoveOptions(10, deps, { check_in: "2027-03-14", check_out: "2027-03-20" })) as any).error, "duration_changed");
});

test("historial: textos de nota (traslado con fechas y edición de fechas con aviso de importe)", () => {
    const d = new Date("2027-03-01T15:00:00Z");
    assert.match(buildRescheduleNote({ room: "A", check_in: "2027-03-10", check_out: "2027-03-13" }, { room: "B", check_in: "2027-03-20", check_out: "2027-03-23" }, "X", d), /A → B por X el 01\/03\/2027 12:00: fechas/);
    assert.match(buildDatesEditNote({ check_in: "2027-03-10", check_out: "2027-03-13" }, { check_in: "2027-03-10", check_out: "2027-03-15" }, "X", d), /\(3 → 5 noches\); importe acordado sin recalcular: revisar/);
    assert.doesNotMatch(buildDatesEditNote({ check_in: "2027-03-10", check_out: "2027-03-13" }, { check_in: "2027-03-12", check_out: "2027-03-15" }, "X", d), /sin recalcular/);
});

test("PANEL-55 A: no existe ninguna ruta alternativa de traslado con fechas (nada de UPDATE directo ni atomicReschedule en el servicio de traslado)", async () => {
    const { readFileSync } = await import("node:fs");
    const svc = readFileSync(new URL("../src/lib/reservations/moveService.ts", import.meta.url), "utf8");
    assert.doesNotMatch(svc, /atomicReschedule|rescheduleReservation/);
    assert.doesNotMatch(svc, /\.update\(/);
    assert.match(svc, /rpc\("hostal_move_reservation"/);
    assert.match(svc, /p_to_in/);
});

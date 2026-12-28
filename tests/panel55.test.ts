// PANEL-55 — (B/C) versión de edición y ruta PUT con concurrencia optimista; (complemento) avisos y coherencia de capacidades; revisión estática de los archivos de migración.
// Datos ficticios, sin red ni base. Las pruebas contra PostgreSQL real están en tests/db/run-panel55.mjs.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
    capacityBreakdown, capacityNotice, capacityShort, capacityTitle, evaluateTarget, roomCapacity,
    type MoveReservation, type MoveRoom,
} from "../src/lib/reservations/move";
import { isVersionConflict, parseExpectedVersion, sameVersion, versionMicros } from "../src/lib/reservations/version";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");

// ───────────────────────── Capacidades ─────────────────────────
const room = (id: number, a: number, c: number, o: Partial<MoveRoom> = {}): MoveRoom => ({ id, name: `H${id}`, status: "disponible", capacity_adults: a, capacity_children: c, ...o });
const res = (adults: number, children = 0, o: Partial<MoveReservation> = {}): MoveReservation => ({ id: 1, room_id: 1, fulfillment_type: "INTERNAL", status: "confirmed", source: "manual", check_in: "2027-03-10", check_out: "2027-03-13", adults, children, ...o });

test("capacidad: traslado entre capacidades IGUALES con ocupación compatible → sin aviso", () => {
    assert.deepEqual(capacityNotice(res(2), room(1, 2, 1), room(2, 2, 1)), { kind: "none" });
    assert.deepEqual(capacityNotice(res(1), room(1, 2, 1), room(2, 2, 1)), { kind: "none" }); // ocupación menor que la capacidad: NO es motivo de alerta
});

test("capacidad: AUMENTO de capacidad con ocupación compatible → sin aviso", () => {
    assert.deepEqual(capacityNotice(res(2), room(1, 2, 1), room(2, 4, 1)), { kind: "none" });
    assert.deepEqual(capacityNotice(res(2, 1), room(1, 2, 1), room(2, 3, 1)), { kind: "none" });
});

test("capacidad: REDUCCIÓN con ocupación compatible → advertencia informativa de reducción", () => {
    const n = capacityNotice(res(2), room(1, 4, 1), room(2, 2, 1));
    assert.deepEqual(n, { kind: "reduction", pax: 2, fromCapacity: 5, toCapacity: 3 });
    // reducción justa: la ocupación igual a la capacidad destino sigue siendo compatible (y se informa)
    assert.equal(capacityNotice(res(2, 1), room(1, 4, 1), room(2, 2, 1)).kind, "reduction");
});

test("capacidad: REDUCCIÓN INCOMPATIBLE (capacidad insuficiente) → error que bloquea; el servidor también la rechaza", () => {
    const n = capacityNotice(res(3, 1), room(1, 4, 1), room(2, 2, 1));
    assert.deepEqual(n, { kind: "insufficient", pax: 4, toCapacity: 3 });
    assert.deepEqual(evaluateTarget(res(3, 1), room(2, 2, 1), false), { ok: false, reason: "capacity" }); // reglas del servidor sin cambios
    assert.equal(evaluateTarget(res(2, 1), room(2, 2, 1), false).ok, true);
});

test("capacidad: cambio EXCLUSIVO de fechas (misma habitación) → sin aviso", () => {
    const r = room(1, 2, 1);
    assert.deepEqual(capacityNotice(res(2), r, r), { kind: "none" });
    assert.deepEqual(capacityNotice(res(3), r, r), { kind: "none" }); // 3 personas caben en 2+1: sin aviso
    assert.equal(evaluateTarget(res(2), r, false, { datesChanged: true }).ok, true);
});

test("capacidad: sin destino elegido no hay aviso; las reglas de validación del servidor no se debilitaron", () => {
    assert.deepEqual(capacityNotice(res(2), room(1, 2, 1), null), { kind: "none" });
    assert.deepEqual(capacityNotice(res(2), null, room(2, 2, 1)), { kind: "none" });
    // niños cuentan como ocupación; la capacidad total es adultos + niños
    assert.equal(roomCapacity(room(1, 2, 1)), 3);
    assert.equal(evaluateTarget(res(2, 2), room(2, 2, 1), false).reason, "capacity");
});

test("coherencia de capacidades: calendario y diálogo describen LA MISMA capacidad (adultos + niños = total)", () => {
    const doble = room(2, 2, 1), triple = room(5, 3, 1);
    assert.equal(capacityShort(doble), "2+1"); assert.equal(capacityTitle(doble), "2 adultos + 1 niño (máx. 3 personas)"); assert.equal(roomCapacity(doble), 3);
    assert.equal(capacityShort(triple), "3+1"); assert.equal(capacityBreakdown(triple), "3 adultos + 1 niño"); assert.equal(roomCapacity(triple), 4);
    assert.equal(capacityShort(room(9, 2, 0)), "2"); assert.equal(capacityTitle(room(9, 1, 0)), "1 adulto (máx. 1 persona)");
    // el calendario y el diálogo usan estas funciones (y no capacity_adults suelto)
    for (const f of ["src/app/panel/calendario/CalendarSidebar.tsx", "src/app/panel/calendario/CalendarTimelineView.tsx"]) assert.match(read(f), /capacityShort/, f);
    assert.match(read("src/app/panel/calendario/MoveReservationDialog.tsx"), /capacityBreakdown/);
    assert.match(read("src/lib/data/calendar.ts"), /capacity_children/);
});

test("diálogo de traslado: ya no avisa cada vez que la ocupación es menor que la capacidad; el importe conservado sigue visible", () => {
    const d = read("src/app/panel/calendario/MoveReservationDialog.tsx");
    assert.doesNotMatch(d, /pax < roomCapacity\(toRoom\)/);
    assert.match(d, /capNotice\.kind === "reduction"/); assert.match(d, /capNotice\.kind === "insufficient"/);
    assert.match(d, /capNotice\.kind !== "insufficient"/); // bloquea la confirmación
    assert.match(d, /data-testid="move-amount"/);
});

// ───────────────────────── Versión de edición ─────────────────────────
test("versión: marcas de PostgreSQL con 6 decimales se comparan por instante exacto, sin depender del formato", () => {
    assert.equal(sameVersion("2026-12-10T12:00:00.123456+00:00", "2026-12-10T12:00:00.123456+00:00"), true);
    assert.equal(sameVersion("2026-12-10T12:00:00.123456+00:00", "2026-12-10T09:00:00.123456-03:00"), true);
    assert.equal(sameVersion("2026-12-10T12:00:00.123456+00:00", "2026-12-10T12:00:00.123457+00:00"), false); // 1 µs de diferencia ya es otra versión
    assert.equal(sameVersion("2026-12-10T12:00:00.1+00:00", "2026-12-10T12:00:00.100000+00:00"), true);
    assert.equal(sameVersion("2026-12-10T12:00:00+00:00", "2026-12-10T12:00:01+00:00"), false);
    assert.equal(sameVersion("2026-12-10 12:00:00.5+00", "2026-12-10T12:00:00.500000Z"), true);
    assert.equal(sameVersion(null, "2026-12-10T12:00:00+00:00"), false); assert.equal(sameVersion("x", "x"), false);
});

test("versión: solo se acepta una marca de tiempo; basura o ausencia → null (la ruta responde 428)", () => {
    assert.equal(parseExpectedVersion("2026-12-10T12:00:00.123456+00:00"), "2026-12-10T12:00:00.123456+00:00");
    for (const bad of [undefined, null, "", "ayer", 12345, {}, "2026-12-10", "2026-13-40T99:00:00+00:00' or 1=1"]) assert.equal(parseExpectedVersion(bad as unknown), null, String(bad));
    assert.notEqual(versionMicros("2026-12-10T12:00:00.000001+00:00"), versionMicros("2026-12-10T12:00:00.000002+00:00"));
});

test("versión: reconocimiento del error de conflicto", () => {
    assert.equal(isVersionConflict(Object.assign(new Error("reserva_modificada"), { code: "VERSION_CONFLICT" })), true);
    assert.equal(isVersionConflict({ message: "reserva_modificada" }), true);
    assert.equal(isVersionConflict(new Error("otra cosa")), false);
});

// ───────────────────────── Ruta PUT /api/reservations ─────────────────────────
const V0 = "2026-12-10T12:00:00.123456+00:00", V1 = "2026-12-10T12:05:00.654321+00:00";
type Stored = { id: number; room_id: number; status: string; check_in: string; check_out: string; notes: string | null; source: string; company_id: null; guest_id: number; companions_json: null; adults: number; children: number; fulfillment_type: string; updated_at: string };
const store: { row: Stored; writes: any[]; guardCalls: number; onGuard: (() => void) | null } = { row: null as any, writes: [], guardCalls: 0, onGuard: null };
const fresh = (o: Partial<Stored> = {}) => { store.onGuard = null; store.row = { id: 5, room_id: 1, status: "confirmed", check_in: "2027-03-10", check_out: "2027-03-13", notes: "orig", source: "manual", company_id: null, guest_id: 9, companions_json: null, adults: 2, children: 0, fulfillment_type: "INTERNAL", updated_at: V0, ...o }; store.writes = []; store.guardCalls = 0; };

let PUT: (req: Request) => Promise<Response>;
async function load() {
    if (PUT) return;
    const href = (p: string) => new URL(`../src/${p}`, import.meta.url).href;
    mock.module(href("lib/auth/server.ts"), { namedExports: { requirePermission: async () => ({ user: { id: "u1", email: "ficticio@example.invalid" }, auth: { role: "recepcion" } }), requireUser: async () => ({ user: { id: "u1" } }) } });
    mock.module(href("lib/reservations/priceState.ts"), { namedExports: {
        fetchStoredPrice: async () => ({ total_price: 150000, nights: 3, company_id: null, company_name_snapshot: null, discount_type_snapshot: null, discount_value_snapshot: null, credit_days_snapshot: null }),
        officialNightlyRate: async () => null, companySnapshots: async () => ({}), recordPriceException: async () => {},
    } });
    mock.module(href("lib/data/payments.ts"), { namedExports: { upsertExternalReservationPayments: async () => {} } });
    mock.module(href("lib/docs/actor.ts"), { namedExports: { actorRef: async () => "Recepción [u1]" } });
    mock.module(href("lib/docs/checkoutGuard.ts"), { namedExports: { guardCheckout: async () => ({ verification: null }), guardCreateAsCheckedOut: () => ({}), recordHistoricalCreate: async () => null } });
    mock.module(href("lib/reservations/overlapGuard.ts"), { namedExports: {
        fetchStoredReservation: async () => (store.row ? { ...store.row } : null),
        guardOverlap: async () => { store.guardCalls++; store.onGuard?.(); return { notesLine: null }; },
        overlapRejection: () => null, originRejection: () => null,
    } });
    mock.module(href("lib/data/reservations.ts"), { namedExports: {
        getReservations: async () => [], createReservation: async () => ({}), deleteReservation: async () => true,
        updateReservation: async (id: number, payload: any, opts: any) => {
            store.writes.push({ id, payload, opts });
            // la base compara la versión en la misma sentencia
            if (opts.expectedUpdatedAt && !sameVersion(opts.expectedUpdatedAt, store.row.updated_at)) throw Object.assign(new Error("reserva_modificada"), { code: "VERSION_CONFLICT" });
            Object.assign(store.row, { notes: payload.notes, check_in: payload.check_in, check_out: payload.check_out, updated_at: V1 });
            return { id, updated_at: store.row.updated_at };
        },
    } });
    ({ PUT } = await import(new URL("../src/app/api/reservations/route.ts", import.meta.url).href));
}
const body = (o: any = {}) => ({ id: 5, guest_id: 9, room_id: 1, check_in: "2027-03-10", check_out: "2027-03-13", status: "confirmed", total_price: 150000, notes: "orig editada", adults: 2, children: 0, source: "manual", fulfillment_type: "INTERNAL", ...o });
const put = (b: any) => PUT(new Request("http://localhost/api/reservations", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }));

test("PUT con versión vigente: escribe, pasa la versión a la escritura condicionada y devuelve la nueva versión", async () => {
    await load(); fresh();
    const r = await put(body({ expected_updated_at: V0 })); const j: any = await r.json();
    assert.equal(r.status, 200); assert.equal(j.ok, true); assert.equal(j.data.updated_at, V1);
    assert.equal(store.writes.length, 1); assert.equal(store.writes[0].opts.expectedUpdatedAt, V0);
});

test("PUT con versión DESACTUALIZADA (otro operador trasladó): 409 con código identificable, sin escribir y sin efectos previos", async () => {
    await load(); fresh({ check_in: "2027-03-20", check_out: "2027-03-23", updated_at: V1 }); // otro operador la trasladó (versión nueva)
    const r = await put(body({ expected_updated_at: V0 })); const j: any = await r.json();
    assert.equal(r.status, 409); assert.equal(j.ok, false); assert.equal(j.error, "reserva_modificada"); assert.equal(j.code, "reservation_version_conflict");
    assert.match(j.message, /modificada por otra persona/); assert.match(j.message, /Actualice los datos/);
    assert.equal(store.writes.length, 0); assert.equal(store.guardCalls, 0);               // ni escritura ni validaciones con efectos
    assert.equal(store.row.check_in, "2027-03-20");                                          // las fechas trasladadas NO se sobrescribieron
});

test("PUT: la versión cambia ENTRE la comprobación temprana y la escritura → la escritura condicionada la rechaza (409, sin escritura parcial)", async () => {
    await load(); fresh();
    // simula a otro operador que escribe justo después de la lectura: la comprobación atómica de la base lo detecta
    store.onGuard = () => { store.row.updated_at = V1; store.row.check_in = "2027-03-25"; };
    const r = await put(body({ expected_updated_at: V0 }));
    assert.equal(r.status, 409); assert.equal(((await r.json()) as any).code, "reservation_version_conflict"); assert.equal(store.writes.length, 1); // intentó escribir y la base la rechazó
    assert.equal(store.row.check_in, "2027-03-25"); // lo del otro operador intacto
});

test("PUT sin versión (cliente antiguo / petición manual): 428 y no se escribe nada (falla cerrado)", async () => {
    await load(); fresh();
    for (const v of [undefined, null, "", "basura"]) {
        const r = await put(body({ expected_updated_at: v })); const j: any = await r.json();
        assert.equal(r.status, 428, String(v)); assert.equal(j.code, "reservation_version_required");
    }
    assert.equal(store.writes.length, 0);
});

test("PUT: reserva inexistente → 404 (no un 409 engañoso)", async () => {
    await load(); fresh(); store.row = null as any;
    const r = await put(body({ expected_updated_at: V0 })); assert.equal(r.status, 404);
});

test("dos operadores abren la misma reserva: el primero guarda, el segundo recibe 409 y su dato no pisa al primero", async () => {
    await load(); fresh();
    const a = await put(body({ notes: "operador A", expected_updated_at: V0 }));
    assert.equal(a.status, 200); assert.equal(store.row.notes, "operador A");
    const b = await put(body({ notes: "operador B", expected_updated_at: V0 })); // B tiene la versión anterior
    assert.equal(b.status, 409); assert.equal(store.row.notes, "operador A");
});

// ───────────────────────── Consumidores y archivos ─────────────────────────
test("consumidores: el formulario envía y actualiza la versión; todas las fuentes del formulario traen updated_at; los datos ingresados no se pierden en el 409", () => {
    const f = read("src/components/reservations/ReservationFormModal.tsx");
    assert.match(f, /expected_updated_at: versionRef\.current/);
    assert.match(f, /reservation_version_conflict/); assert.match(f, /reservation-stale-conflict/);
    assert.match(f, /NO se guardaron/); assert.match(f, /data\.data\?\.updated_at/);
    // en el 409 NO se cierra el formulario ni se limpian los campos (solo se muestra el aviso)
    const i = f.indexOf('data?.code === "reservation_version_conflict"');
    assert.ok(i > 0); assert.match(f.slice(i, i + 400), /setStaleConflict\(true\)[\s\S]*return \{ ok: false, error: "reserva_modificada" \}/); assert.doesNotMatch(f.slice(i, i + 400), /onClose\(\)/);
    assert.match(read("src/lib/data/reservations.ts"), /credit_days_snapshot,\s*updated_at,/);
    assert.match(read("src/lib/data/calendar.ts"), /updated_at: r\.updated_at/);
    // único consumidor del PUT /api/reservations
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const users = execSync('git grep -l "method: \\"PUT\\"" -- src', { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean).filter((p) => /reservations/i.test(read(p).match(/fetch\([^)]*\/api\/reservations"[^)]*\)/g)?.join("") ?? ""));
    assert.deepEqual(users, ["src/components/reservations/ReservationFormModal.tsx"]);
});

test("migraciones PANEL-55: incrementales, sin tocar históricas, con rollback y permisos restringidos", () => {
    const A = read("supabase/migrations/20261210120000_panel55a_move_with_dates.sql");
    const B = read("supabase/migrations/20261210130000_lb37c_hold_integrity.sql");
    const C = read("supabase/migrations/20261210140000_panel55c_reservation_version.sql");
    assert.match(A, /for update;[\s\S]*pg_advisory_xact_lock[\s\S]*for share;/); // orden fila → candado → habitación destino
    assert.match(A, /hostal_ical_events/); assert.match(A, /duration_changed/); assert.match(A, /checked_in_dates/);
    assert.match(A, /revoke execute on function public\.hostal_move_reservation\(bigint, bigint, bigint, date, date, text, date, date, text\) from public, anon, authenticated;/);
    assert.match(A, /grant execute on function public\.hostal_move_reservation\([^)]*\) to service_role;/);
    assert.match(B, /update of room_id, check_in, check_out, status, fulfillment_type, source, hold_expires_at/);
    assert.match(B, /revoke execute on function public\.hostal_guard_reservation_overlap\(\) from public, anon, authenticated, service_role;/);
    assert.doesNotMatch(B, /create or replace function/); // la lógica no cambia
    assert.match(C, /clock_timestamp\(\)/); assert.match(C, /new is distinct from old/);
    assert.match(C, /grant execute on function public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb, text, timestamptz\) to service_role;/);
    for (const f of ["20261210120000_panel55a_rollback.sql", "20261210130000_lb37c_rollback.sql", "20261210140000_panel55c_rollback.sql"]) assert.match(read(`supabase/rollback/${f}`), /^[\s\S]*begin;[\s\S]*commit;/);
    // sin ALTER TABLE / DROP TABLE en ninguna: no hay cambios de esquema de datos
    for (const m of [A, B, C]) assert.doesNotMatch(m, /alter table|drop table|truncate|delete from/i);
});

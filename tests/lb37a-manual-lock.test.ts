// LB-37A (PANEL-48A) — la escritura manual de reservas frente a la carrera H4. Pruebas de la CAPA DE APLICACIÓN con la base simulada
// (la serialización real está probada con sesiones PostgreSQL reales en tests/db/run-lb37a.mjs). Datos ficticios, sin red.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

type Call = { kind: "rpc" | "update" | "insert"; name: string; args?: any };
let calls: Call[] = [];
let busy = false;                       // la base «rechaza» la escritura con 23P01 (otra operación ocupó la habitación)
const state: { role: string } = { role: "recepcion" };
const BUSY = { message: "habitacion_ocupada", code: "23P01", details: JSON.stringify([{ id: 9, code: "R9", status: "confirmed", check_in: "2026-12-20", check_out: "2026-12-22", guest_name: null }]) };
const row = { id: 77, updated_at: "2026-12-09T10:00:00.000000+00:00", code: "RES-FICT", status: "confirmed", room_id: 5, check_in: "2026-12-20", check_out: "2026-12-22", fulfillment_type: "INTERNAL" };
let overlapRows: any[] = [];            // lo que ve la validación previa de la aplicación

function builder(table: string): any {
    const b: any = {}; let op = "select";
    for (const m of ["select", "eq", "neq", "lt", "gt", "gte", "in", "not", "or", "order", "limit", "range", "is"]) b[m] = () => b;
    b.insert = (p: any) => { op = "insert"; calls.push({ kind: "insert", name: table, args: p }); return b; };
    b.update = (p: any) => { op = "update"; calls.push({ kind: "update", name: table, args: p }); return b; };
    const one = async () => {
        if (table === "hostal_users") return { data: { role: state.role, full_name: "Persona Ficticia", is_active: true }, error: null };
        if (op === "insert" || op === "update") return busy ? { data: null, error: BUSY } : { data: { ...row, ...calls[calls.length - 1].args }, error: null };
        return { data: row, error: null };
    };
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => Promise.resolve({ data: overlapRows, error: null }).then(res, rej);
    return b;
}
const fake = { from: (t: string) => builder(t), rpc: async (fn: string, args: any) => { calls.push({ kind: "rpc", name: fn, args }); return busy ? { data: null, error: BUSY } : { data: { ...row, ...args.p_row }, error: null }; } };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "11111111-aaaa-bbbb-cccc-222222222222", email: "super@example.invalid" } }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fake } });
});
beforeEach(() => { calls = []; busy = false; overlapRows = []; state.role = "recepcion"; });

const load = async (rel: string) => import(new URL(`../src/app/api/${rel}`, import.meta.url).href);
const post = (method: string, body: unknown) => new Request("https://hostal.example.invalid/api/reservations", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const payload = { expected_updated_at: "2026-12-09T10:00:00.000000+00:00", guest_id: 1, room_id: 5, check_in: "2026-12-20", check_out: "2026-12-22", status: "confirmed", fulfillment_type: "INTERNAL", adults: 2, children: 0, total_price: 1, source: "manual" };
const clash = [{ id: 9, room_id: 5, code: "R9", status: "confirmed", check_in: "2026-12-21", check_out: "2026-12-23", fulfillment_type: "INTERNAL", hold_expires_at: null, hostal_guests: null }];

test("overlapRejection traduce 23P01 / habitacion_ocupada a 409 con los conflictos; otro error → null", async () => {
    const { overlapRejection } = await import(new URL("../src/lib/reservations/overlapGuard.ts", import.meta.url).href);
    const r = overlapRejection(BUSY)!;
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.error, "habitacion_ocupada");
    assert.equal(body.conflicts[0].code, "R9");
    assert.equal(overlapRejection({ message: "habitacion_ocupada" })!.status, 409);
    assert.equal(overlapRejection({ message: "duplicate key", code: "23505" }), null);
    assert.equal(overlapRejection(null), null);
});

test("POST /api/reservations: si la base rechaza el cruce al escribir (carrera), responde 409 habitacion_ocupada y no 400", async () => {
    state.role = "recepcion"; busy = true;
    const { POST } = await load("reservations/route.ts");
    const res = await POST(post("POST", payload));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "habitacion_ocupada");
    assert.ok(calls.some((c) => c.kind === "insert"), "usó la escritura normal (no la autorizada)");
    assert.ok(!calls.some((c) => c.kind === "rpc"));
});

test("PUT /api/reservations: carrera detectada por la base → 409", async () => {
    busy = true;
    const { PUT } = await load("reservations/route.ts");
    const res = await PUT(post("PUT", { ...payload, id: 77, check_out: "2026-12-24" }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "habitacion_ocupada");
});

test("la validación previa sigue dando 409 sin escribir (recepción), y un error ajeno sigue siendo 400", async () => {
    overlapRows = clash;
    const { POST } = await load("reservations/route.ts");
    const res = await POST(post("POST", payload));
    assert.equal(res.status, 409);
    assert.ok(!calls.some((c) => c.kind === "insert" || c.kind === "rpc"), "no escribió nada");
});

test("solapamiento autorizado por superadmin: se escribe SOLO con la función autorizada (no con insert normal) y la nota queda", async () => {
    state.role = "superadmin"; overlapRows = clash;
    const { POST } = await load("reservations/route.ts");
    const res = await POST(post("POST", { ...payload, allow_overlap: true }));
    assert.equal(res.status, 200);
    const rpc = calls.find((c) => c.kind === "rpc");
    assert.equal(rpc?.name, "hostal_reservation_write_overlap_authorized");
    assert.equal(rpc?.args.p_id, null);
    assert.match(String(rpc?.args.p_row.notes), /Solapamiento autorizado por super@example\.invalid/);
    assert.ok(!calls.some((c) => c.kind === "insert"));
});

test("allow_overlap enviado por un rol que no es superadmin NO activa la función autorizada", async () => {
    state.role = "recepcion"; overlapRows = clash;
    const { POST } = await load("reservations/route.ts");
    const res = await POST(post("POST", { ...payload, allow_overlap: true }));
    assert.equal(res.status, 409);
    assert.ok(!calls.some((c) => c.kind === "rpc" || c.kind === "insert"));
});

test("PUT sin cruce ni autorización usa update normal (sin la función autorizada)", async () => {
    const { PUT } = await load("reservations/route.ts");
    const res = await PUT(post("PUT", { ...payload, id: 77, check_out: "2026-12-23" }));
    assert.equal(res.status, 200);
    assert.ok(calls.some((c) => c.kind === "update") && !calls.some((c) => c.kind === "rpc"));
});

test("PATCH estado (reactivar): carrera detectada por la base → 409; autorizada por superadmin → función autorizada", async () => {
    const { PATCH } = await load("reservations/[id]/status/route.tsx");
    const ctx = { params: Promise.resolve({ id: "77" }) };
    const mk = (body: unknown) => new Request("https://hostal.example.invalid/api/reservations/77/status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as any;
    row.status = "cancelled";           // fila guardada cancelada → reactivarla exige validar el cruce
    try {
        busy = true;
        const r1 = await PATCH(mk({ status: "confirmed" }), ctx);
        assert.equal(r1.status, 409);
        assert.equal((await r1.json()).error, "habitacion_ocupada");
        busy = false; calls = []; overlapRows = clash;
        const r0 = await PATCH(mk({ status: "confirmed", allow_overlap: true }), ctx);   // recepción: allow_overlap no vale
        assert.equal(r0.status, 409);
        assert.ok(!calls.some((c) => c.kind === "rpc" || c.kind === "update"));
        state.role = "superadmin";
        const r2 = await PATCH(mk({ status: "confirmed", allow_overlap: true }), ctx);
        assert.equal(r2.status, 200);
        const rpc = calls.find((c) => c.kind === "rpc");
        assert.equal(rpc?.name, "hostal_reservation_write_overlap_authorized");
        assert.equal(rpc?.args.p_id, 77);
        assert.match(String(rpc?.args.p_row.notes), /Solapamiento autorizado por/);
    } finally { row.status = "confirmed"; }
});

test("la migración LB-37A: mismo candado, 23P01, escritura autorizada solo service_role, sin EXCLUDE ni tablas/columnas nuevas, traslado fila→candado", () => {
    const mig = read("supabase/migrations/20261209120000_lb37a_manual_reservation_lock.sql");
    assert.match(mig, /pg_advisory_xact_lock\(hashtext\('hostal_public_booking'\)\)/);
    assert.match(mig, /errcode = '23P01'/);
    assert.match(mig, /create trigger hostal_guard_reservation_overlap[\s\S]*before insert or update of room_id, check_in, check_out, status, fulfillment_type/);
    assert.match(mig, /revoke execute on function public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb\) from public, anon, authenticated/);
    assert.match(mig, /grant execute on function public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb\) to service_role/);
    assert.doesNotMatch(mig, /exclude\s+using|create table|alter table|add column/i);
    // orden de bloqueo del traslado: fila antes que candado (evita el interbloqueo con una edición manual de la misma reserva)
    const move = mig.slice(mig.indexOf("function public.hostal_move_reservation"));
    assert.ok(move.indexOf("for update") < move.indexOf("pg_advisory_xact_lock"), "el traslado debe bloquear la fila antes que el candado");
    // la firma del traslado no cambia respecto de LB-36
    const m36 = read("supabase/migrations/20261208120000_lb36_move_reservation.sql");
    const sig = (s: string) => s.match(/function public\.hostal_move_reservation\(([\s\S]*?)\)\s*returns/i)![1].replace(/\s+/g, " ");
    assert.equal(sig(mig), sig(m36));
    // la autorización se verifica por la función (no por texto de notas)
    assert.doesNotMatch(mig, /Solapamiento autorizado/ );
});

test("el rollback LB-37A elimina lo nuevo y restaura el traslado de LB-36", () => {
    const rb = read("supabase/rollback/20261209120000_lb37a_rollback.sql");
    assert.match(rb, /drop trigger if exists hostal_guard_reservation_overlap/);
    assert.match(rb, /drop function if exists public\.hostal_reservation_write_overlap_authorized/);
    const body = rb.slice(rb.indexOf("function public.hostal_move_reservation"));
    assert.ok(body.indexOf("pg_advisory_xact_lock") < body.indexOf("for update"), "restaura el orden candado → fila de LB-36");
});

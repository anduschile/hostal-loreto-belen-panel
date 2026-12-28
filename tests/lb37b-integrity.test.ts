// LB-37B (PANEL-48B) — integridad residual de LB-37A, CAPA DE APLICACIÓN con la base simulada (lo transaccional real está probado con sesiones PostgreSQL
// reales en tests/db/run-lb37b.mjs). Origen reservado, confirmación con hold vencido, autorización de excepciones. Datos ficticios, sin red.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

type Call = { kind: "rpc" | "update" | "insert"; name: string; args?: any };
let calls: Call[] = [];
let dbError: any = null;                // error que devuelve la base al escribir
const state: { role: string } = { role: "recepcion" };
const row: any = { id: 77, updated_at: "2026-12-09T10:00:00.000000+00:00", code: "RES-FICT", status: "confirmed", room_id: 5, check_in: "2026-12-20", check_out: "2026-12-22", fulfillment_type: "INTERNAL", source: "manual", hold_expires_at: null, notes: null, total_price: 1, nights: 2 };
const pristine = { ...row };
let overlapRows: any[] = [];

function builder(table: string): any {
    const b: any = {}; let op = "select";
    for (const m of ["select", "eq", "neq", "lt", "gt", "gte", "in", "not", "or", "order", "limit", "range", "is"]) b[m] = () => b;
    b.insert = (p: any) => { op = "insert"; calls.push({ kind: "insert", name: table, args: p }); return b; };
    b.update = (p: any) => { op = "update"; calls.push({ kind: "update", name: table, args: p }); return b; };
    const one = async () => {
        if (table === "hostal_users") return { data: { role: state.role, full_name: "Persona Ficticia", is_active: true }, error: null };
        if (op === "insert" || op === "update") return dbError ? { data: null, error: dbError } : { data: { ...row, ...calls[calls.length - 1].args }, error: null };
        return { data: row, error: null };
    };
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => Promise.resolve({ data: overlapRows, error: null }).then(res, rej);
    return b;
}
const fake = { from: (t: string) => builder(t), rpc: async (fn: string, args: any) => { calls.push({ kind: "rpc", name: fn, args }); return dbError ? { data: null, error: dbError } : { data: { ...row, ...args.p_row }, error: null }; } };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "11111111-aaaa-bbbb-cccc-222222222222", email: "super@example.invalid" } }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fake } });
});
beforeEach(() => { calls = []; dbError = null; overlapRows = []; state.role = "recepcion"; Object.assign(row, pristine); });

const load = async (rel: string) => import(new URL(`../src/app/api/${rel}`, import.meta.url).href);
const lib = async (rel: string) => import(new URL(`../src/lib/reservations/${rel}`, import.meta.url).href);
const req = (method: string, body: unknown) => new Request("https://hostal.example.invalid/api/reservations", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const payload = { expected_updated_at: "2026-12-09T10:00:00.000000+00:00", guest_id: 1, room_id: 5, check_in: "2026-12-20", check_out: "2026-12-22", status: "confirmed", fulfillment_type: "INTERNAL", adults: 2, children: 0, total_price: 1, source: "manual" };
const clash = [{ id: 9, room_id: 5, code: "R9", status: "confirmed", check_in: "2026-12-21", check_out: "2026-12-23", fulfillment_type: "INTERNAL", hold_expires_at: null, hostal_guests: null }];
const writes = () => calls.filter((c) => c.kind !== undefined && (c.kind === "insert" || c.kind === "update" || c.kind === "rpc"));
const HOURS = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

// ───────── 1. Origen reservado ─────────

test("isReservedSource: ical…/channel:… con mayúsculas y espacios; manual, web y vacío no", async () => {
    const { isReservedSource } = await lib("overlap.ts");
    for (const s of ["ical:booking", "ICAL:airbnb", "  ical:x", "channel:booking", "Channel:X", "icalfoo"]) assert.equal(isReservedSource(s), true, s);
    for (const s of ["manual", "web", "", null, undefined, "booking", "mi-ical"]) assert.equal(isReservedSource(s as any), false, String(s));
});

test("resolveManualSource: una reserva importada conserva su origen; una manual no puede adoptar uno de canal", async () => {
    const { resolveManualSource } = await lib("overlap.ts");
    assert.deepEqual(resolveManualSource("ical:booking", null), { source: "ical:booking" });
    assert.deepEqual(resolveManualSource("ical:booking", undefined), { source: "ical:booking" });
    assert.deepEqual(resolveManualSource("ical:booking", "ical:booking"), { source: "ical:booking" });
    assert.deepEqual(resolveManualSource("ical:booking", "manual"), { error: "origen_reservado" });
    assert.deepEqual(resolveManualSource("ical:booking", "ical:airbnb"), { error: "origen_reservado" });
    assert.deepEqual(resolveManualSource("manual", "ical:booking"), { error: "origen_reservado" });
    assert.deepEqual(resolveManualSource(null, "channel:x"), { error: "origen_reservado" });
    assert.deepEqual(resolveManualSource("web", "web"), { source: "web" });
    assert.deepEqual(resolveManualSource("manual", null), { source: null });      // comportamiento previo de las reservas manuales
});

test("POST con source de canal: 403 origen_reservado y NO se escribe nada (ni recepción ni superadmin con allow_overlap)", async () => {
    const { POST } = await load("reservations/route.ts");
    for (const role of ["recepcion", "superadmin"]) {
        for (const source of ["ical:booking", "ICAL:airbnb", " ical:x", "channel:booking"]) {
            state.role = role; calls = []; overlapRows = clash;
            const res = await POST(req("POST", { ...payload, source, allow_overlap: true }));
            assert.equal(res.status, 403, `${role} ${source}`);
            assert.equal((await res.json()).error, "origen_reservado");
            assert.equal(writes().length, 0, `${role} ${source}: no debe escribir`);
        }
    }
});

test("POST manual legítimo (source manual / null / web) sigue escribiendo", async () => {
    const { POST } = await load("reservations/route.ts");
    for (const source of ["manual", null, "web"]) {
        calls = [];
        const res = await POST(req("POST", { ...payload, source }));
        assert.equal(res.status, 200, String(source));
        assert.ok(calls.some((c) => c.kind === "insert"));
    }
});

test("PUT: un source de canal puesto a mano sobre una reserva manual → 403 sin escribir", async () => {
    const { PUT } = await load("reservations/route.ts");
    row.source = "manual";
    const res = await PUT(req("PUT", { ...payload, id: 77, source: "ical:booking" }));
    assert.equal(res.status, 403);
    assert.equal(writes().length, 0);
});

test("PUT sobre una reserva IMPORTADA: no puede volverse manual (403) y si el cliente omite el origen se conserva", async () => {
    const { PUT } = await load("reservations/route.ts");
    row.source = "ical:booking"; row.status = "blocked";
    const r1 = await PUT(req("PUT", { ...payload, id: 77, source: "manual", status: "blocked" }));
    assert.equal(r1.status, 403);
    assert.equal(writes().length, 0);
    const r2 = await PUT(req("PUT", { ...payload, id: 77, source: null, status: "blocked" }));
    assert.equal(r2.status, 200);
    const up = calls.find((c) => c.kind === "update");
    assert.equal(up?.args.source, "ical:booking", "el origen de la reserva importada se conserva");
});

test("la base rechaza un origen de canal (42501 origen_reservado) → 403 y no 400", async () => {
    const { originRejection } = await lib("overlapGuard.ts");
    const r = originRejection({ code: "42501", message: "origen_reservado" })!;
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, "origen_reservado");
    assert.equal(originRejection({ message: "otro" }), null);
    dbError = { code: "42501", message: "origen_reservado" };
    const { POST } = await load("reservations/route.ts");
    const res = await POST(req("POST", payload));
    assert.equal(res.status, 403);
});

// ───────── 2. Hold vencido ─────────

test("blocksRoom / shouldValidateOverlap: un pending con hold vencido no ocupa; confirmarlo exige validar; un hold vigente no", async () => {
    const { blocksRoom, shouldValidateOverlap } = await lib("overlap.ts");
    const base = { room_id: 5, fulfillment_type: "INTERNAL", check_in: "2026-12-20", check_out: "2026-12-22" };
    const expired = { ...base, status: "pending", hold_expires_at: HOURS(-2) };
    const live = { ...base, status: "pending", hold_expires_at: HOURS(40) };
    assert.equal(blocksRoom(expired), false);
    assert.equal(blocksRoom(live), true);
    assert.equal(blocksRoom({ ...base, status: "confirmed", hold_expires_at: HOURS(-2) }), true, "solo los pending vencen");
    assert.equal(shouldValidateOverlap(expired, { ...base, status: "confirmed", hold_expires_at: null }), true, "vencido → confirmado: validar");
    assert.equal(shouldValidateOverlap(live, { ...base, status: "confirmed", hold_expires_at: null }), false, "vigente → confirmado: ya ocupaba");
    assert.equal(shouldValidateOverlap(expired, { ...base, status: "pending" }), false, "editar un vencido sin tocar nada: no ocupa, no se valida");
    assert.equal(shouldValidateOverlap(expired, { ...base, status: "confirmed" }), true, "confirmar desde el formulario (sin hold en el payload)");
    assert.equal(shouldValidateOverlap(null, { ...base, status: "confirmed" }), true, "alta");
});

test("PATCH confirmar un hold VENCIDO con la habitación ocupada después → 409 sin escribir; con hold vigente no se valida", async () => {
    const { PATCH } = await load("reservations/[id]/status/route.tsx");
    const ctx = { params: Promise.resolve({ id: "77" }) };
    const mk = (body: unknown) => new Request("https://hostal.example.invalid/api/reservations/77/status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as any;
    Object.assign(row, { status: "pending", source: "web", hold_expires_at: HOURS(-2) });
    overlapRows = clash;
    const r1 = await PATCH(mk({ status: "confirmed" }), ctx);
    assert.equal(r1.status, 409);
    assert.equal((await r1.json()).error, "habitacion_ocupada");
    assert.equal(writes().length, 0);
    // la base también lo rechaza si la validación previa no lo vio (carrera)
    overlapRows = []; dbError = { code: "23P01", message: "habitacion_ocupada", details: "[]" };
    const r2 = await PATCH(mk({ status: "confirmed" }), ctx);
    assert.equal(r2.status, 409);
    // hold vigente: la validación previa no interviene (ya ocupaba) y la confirmación se escribe
    dbError = null; calls = []; overlapRows = clash; row.hold_expires_at = HOURS(30);
    const r3 = await PATCH(mk({ status: "confirmed" }), ctx);
    assert.equal(r3.status, 200);
    assert.ok(calls.some((c) => c.kind === "update"));
});

test("confirmar un hold vencido sin cruce prospera y limpia el hold (política de expiración intacta)", async () => {
    const { PATCH } = await load("reservations/[id]/status/route.tsx");
    Object.assign(row, { status: "pending", source: "web", hold_expires_at: HOURS(-2) });
    const res = await PATCH(new Request("https://hostal.example.invalid/api/reservations/77/status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "confirmed" }) }) as any, { params: Promise.resolve({ id: "77" }) });
    assert.equal(res.status, 200);
    const up = calls.find((c) => c.kind === "update");
    assert.equal(up?.args.status, "confirmed");
    assert.equal(up?.args.hold_expires_at, null);
});

// ───────── 3. Autorización de excepciones ─────────

test("la excepción de solapamiento: solo superadmin, y la función recibe el actor de la SESIÓN (no del cliente)", async () => {
    const { POST } = await load("reservations/route.ts");
    state.role = "superadmin"; overlapRows = clash;
    const res = await POST(req("POST", { ...payload, allow_overlap: true, actor: "otra.persona@example.invalid", p_actor: "falso@example.invalid" }));
    assert.equal(res.status, 200);
    const rpc = calls.find((c) => c.kind === "rpc");
    assert.equal(rpc?.name, "hostal_reservation_write_overlap_authorized");
    assert.equal(rpc?.args.p_actor, "super@example.invalid", "el actor sale de la sesión autenticada");
    assert.ok(!("actor" in rpc?.args.p_row) && !("p_actor" in rpc?.args.p_row) && !("allow_overlap" in rpc?.args.p_row), "el payload del cliente no se reenvía como bandera ni actor");
});

test("recepción: allow_overlap en el payload, en las notas o junto a un origen cambiado NO activa la excepción", async () => {
    const { POST, PUT } = await load("reservations/route.ts");
    state.role = "recepcion"; overlapRows = clash;
    const forged = "Solapamiento autorizado por super@example.invalid el 01/01/2027 10:00";
    for (const body of [{ ...payload, allow_overlap: true }, { ...payload, notes: forged }, { ...payload, notes: forged, allow_overlap: true, source: "web" }]) {
        calls = [];
        const res = await POST(req("POST", body));
        assert.equal(res.status, 409);
        assert.equal(writes().length, 0);
    }
    calls = []; row.source = "manual";
    const res = await PUT(req("PUT", { ...payload, id: 77, check_out: "2026-12-25", notes: forged, allow_overlap: true }));
    assert.equal(res.status, 409);
    assert.equal(writes().length, 0);
});

test("superadmin SIN allow_overlap: el cruce se rechaza igual (la excepción es explícita)", async () => {
    const { POST } = await load("reservations/route.ts");
    state.role = "superadmin"; overlapRows = clash;
    const res = await POST(req("POST", payload));
    assert.equal(res.status, 409);
    assert.equal(writes().length, 0);
});

test("con excepción autorizada la ruta de estado también pasa el actor", async () => {
    const { PATCH } = await load("reservations/[id]/status/route.tsx");
    Object.assign(row, { status: "cancelled" });
    state.role = "superadmin"; overlapRows = clash;
    const res = await PATCH(new Request("https://hostal.example.invalid/api/reservations/77/status", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "confirmed", allow_overlap: true }) }) as any, { params: Promise.resolve({ id: "77" }) });
    assert.equal(res.status, 200);
    assert.equal(calls.find((c) => c.kind === "rpc")?.args.p_actor, "super@example.invalid");
});

// ───────── 4. Migración y reversión (estático) ─────────

test("migración LB-37B: origen solo por marca de la importación, hold vencido revalidado, auditoría con RLS, orden fila→candado en la importación", () => {
    const mig = read("supabase/migrations/20261209130000_lb37b_integrity_residual.sql");
    assert.match(mig, /hostal\.ical_import/);
    assert.match(mig, /origen_reservado/);
    assert.match(mig, /errcode = '42501'/);
    assert.match(mig, /old\.hold_expires_at is not null and old\.hold_expires_at <= now\(\)/, "un hold vencido previo cuenta como «antes no ocupaba»");
    assert.match(mig, /hostal_reservation_overlap_audit/);
    assert.match(mig, /enable row level security/);
    assert.match(mig, /revoke all on public\.hostal_reservation_overlap_audit from public, anon, authenticated/);
    assert.match(mig, /revoke execute on function public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb, text\) from public, anon, authenticated/);
    assert.match(mig, /grant execute on function public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb, text\) to service_role/);
    assert.match(mig, /drop function if exists public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb\)/);
    assert.doesNotMatch(mig, /\bexclude\s+using\b/i, "sin EXCLUDE");
    // el trigger ya NO se salta la validación por el texto de source: solo por la marca interna
    const guard = mig.slice(mig.indexOf("create or replace function public.hostal_guard_reservation_overlap"), mig.indexOf("drop trigger if exists"));
    assert.doesNotMatch(guard, /v_src/, "LB-37A omitía la validación según el texto de source");
    assert.match(guard, /if v_import then return new; end if;/);
    // importación: filas de reserva ANTES del candado, y la marca después
    const feed = mig.slice(mig.indexOf("create or replace function public.hostal_ical_apply_feed"));
    const iRows = feed.indexOf("for update of r"), iLock = feed.indexOf("pg_advisory_xact_lock"), iFlag = feed.indexOf("set_config('hostal.ical_import', 'on'");
    assert.ok(iRows > 0 && iRows < iLock && iLock < iFlag, "orden: filas → candado → marca de importación");
    assert.match(feed, /set_config\('lock_timeout', '500ms', true\)/);
    // no toca las migraciones históricas ni agrega tablas de negocio/columnas
    assert.doesNotMatch(mig, /alter table public\.hostal_reservations\s+add column/i);
});

test("rollback LB-37B: restaura LB-35 y LB-37A y conserva la auditoría", () => {
    const rb = read("supabase/rollback/20261209130000_lb37b_rollback.sql");
    assert.match(rb, /drop function if exists public\.hostal_reservation_write_overlap_authorized\(bigint, jsonb, text\)/);
    assert.match(rb, /create or replace function public\.hostal_ical_apply_feed/);
    assert.doesNotMatch(rb, /hostal\.ical_import/);
    assert.match(rb, /create or replace function public\.hostal_reservation_write_overlap_authorized\(p_id bigint, p_row jsonb\)/);
    assert.doesNotMatch(rb, /drop table/i, "la auditoría se conserva");
});

test("los archivos de migración anteriores no se modificaron (LB-37B es incremental)", () => {
    const m37a = read("supabase/migrations/20261209120000_lb37a_manual_reservation_lock.sql");
    assert.doesNotMatch(m37a, /hostal\.ical_import|hostal_reservation_overlap_audit/);
});

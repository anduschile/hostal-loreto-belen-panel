// LB-COORD-32 — perfil Supervisor de Operaciones y candado tarifario. Datos ficticios; sin red ni base.
// Rutas REALES con guardas reales; Supabase se simula en memoria y registra cada escritura.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { can, PERMISSIONS } from "../src/lib/auth/permissions";
import { decideEditPrice, durationOptions, isParticularDirect } from "../src/lib/reservations/priceLock";
import { changesCommercialTerms } from "../src/lib/companies/commercialTerms";
import { validateNewPassword } from "../src/lib/users/password";

// ───────── Matriz ─────────
const DENIED = ["users:admin", "audit:read", "quotes:settings", "companies:terms", "companies:discounts", "ical:admin", "publicrates:clear", "rooms:write", "ical:sync"];

test("matriz: el supervisor tiene exactamente todo menos lo vedado", () => {
    for (const p of Object.keys(PERMISSIONS)) assert.equal(can("supervisor", p), !DENIED.includes(p), p);
});
test("matriz: recepción no gana tarifas ni ajustes documentales y conserva convenios y habitaciones", () => {
    for (const p of ["publicrates:write", "quotes:rates", "docs:adjust"]) assert.equal(can("recepcion", p), false, p);
    for (const p of ["companies:discounts", "rooms:write"]) assert.equal(can("recepcion", p), true, p);
    assert.equal(can("recepcion", "ical:sync"), false, "ical:sync: solo superadmin (LB-COORD-36)");
    assert.equal(can("superadmin", "ical:sync"), true);
});

// ───────── Regla de precio (pura) ─────────
const part = { fulfillment_type: "INTERNAL", company_id: null, status: "confirmed", source: "manual", room_id: 1 };
const base = { isSuperadmin: false, officialNightly: 108000, reason: null as string | null };
const edit = (o: any) => decideEditPrice({ ...base, stored: { ...part, total_price: 200000, nights: 2 }, next: { ...part, nights: 2 }, requested: 200000, ...o });

test("edición sin cambiar el precio (o sin enviarlo): se conserva el acordado", () => {
    assert.deepEqual(edit({}), { ok: true, total: 200000, exception: false });
    assert.deepEqual(edit({ requested: undefined }), { ok: true, total: 200000, exception: false });
});
test("precio arbitrario: rechazado, también cambiando habitación, canal, empresa o estado", () => {
    for (const next of [part, { ...part, room_id: 2 }, { ...part, source: "booking" }, { ...part, company_id: 4 }, { ...part, status: "cancelled" }, { ...part, fulfillment_type: "EXTERNAL" }]) {
        for (const requested of [0, 1, 199999, 999999]) {
            const r = edit({ next: { ...next, nights: 2 }, requested });
            assert.equal(r.ok, false, JSON.stringify([next, requested]));
        }
    }
});
test("cambio de duración en particular directa: solo tarifa acordada u oficial por las noches nuevas", () => {
    const next = { ...part, nights: 3 };
    assert.deepEqual(durationOptions({ oldTotal: 200000, oldNights: 2, newNights: 3, officialNightly: 108000 }), [300000, 324000]);
    for (const requested of [200000, 300000, 324000]) assert.equal(edit({ next, requested }).ok, true, String(requested));
    for (const requested of [100000, 310000, 108000]) assert.equal(edit({ next, requested }).ok, false, String(requested));
});
test("convenio, agencia y canal: el precio se conserva aunque cambie la duración", () => {
    for (const shape of [{ ...part, company_id: 7 }, { ...part, source: "booking" }]) {
        const stored = { ...shape, total_price: 200000, nights: 2 }, next = { ...shape, nights: 3 };
        assert.equal(edit({ stored, next, requested: 200000 }).ok, true);
        assert.equal(edit({ stored, next, requested: 300000 }).ok, false);
    }
});
test("sin precio pactado: primer ingreso oficial en particular; libre en convenio; nunca en un bloqueo", () => {
    for (const total_price of [0, null]) {
        const stored = { ...part, total_price, nights: 2 };
        assert.equal(edit({ stored, requested: 216000 }).ok, true);
        assert.equal(edit({ stored, requested: 1000 }).ok, false);
        assert.equal(edit({ stored, requested: 1000, officialNightly: null }).ok, true);
        assert.equal(edit({ stored, requested: 1000, next: { ...part, company_id: 7, nights: 2 } }).ok, true);
        assert.equal(edit({ stored, requested: 1000, next: { ...part, status: "blocked", nights: 2 } }).ok, false);
    }
});
test("superadmin: puede cambiarlo, pero solo con motivo", () => {
    assert.equal((edit({ isSuperadmin: true, requested: 1 }) as any).code, "motivo_requerido");
    assert.deepEqual(edit({ isSuperadmin: true, requested: 1, reason: "cortesía" }), { ok: true, total: 1, exception: true });
    assert.equal(isParticularDirect({ ...part, source: "Airbnb" }), false);
});

test("convenios: reenviar lo mismo no es un cambio; tocar descuento, crédito, precios o vigencia sí", () => {
    const stored = { discount_type: "porcentaje", discount_value: "10", credit_days: 30, precio_preferencial: null, precio_normal: null, is_active: true };
    assert.equal(changesCommercialTerms(stored, { discount_type: "porcentaje", discount_value: 10, credit_days: 30, precio_preferencial: 0, is_active: true }), false);
    for (const u of [{ discount_value: 50 }, { discount_type: "ninguno" }, { credit_days: 60 }, { precio_normal: 1 }, { is_active: false }]) {
        assert.equal(changesCommercialTerms(stored, u), true, JSON.stringify(u));
    }
});
test("contraseña propia: largo mínimo, repetición y distinta de la actual", () => {
    assert.ok(validateNewPassword("a", "corta", "corta"));
    assert.ok(validateNewPassword("a", "x".repeat(12), "y".repeat(12)));
    assert.ok(validateNewPassword("x".repeat(12), "x".repeat(12), "x".repeat(12)));
    assert.ok(validateNewPassword("a", "x".repeat(73), "x".repeat(73)));
    assert.equal(validateNewPassword("anterior", "frase-larga-nueva", "frase-larga-nueva"), null);
});

// ───────── Rutas reales ─────────
type Op = { table: string; kind: string; args: any };
const state = { role: "recepcion" as string | null, tables: {} as Record<string, any>, ops: [] as Op[], rpcError: "" };
const fake: any = {
    from(table: string) {
        const q: any = new Proxy({}, {
            get: (_t, m: string) => {
                const row = () => (table === "hostal_users" ? { role: state.role, full_name: "Ficticio", is_active: true } : state.tables[table] ?? null);
                if (m === "then") return (res: any) => res({ data: row() ? [row()] : [], error: null });
                if (m === "maybeSingle" || m === "single") return async () => ({ data: row(), error: null });
                return (...args: any[]) => { if (["insert", "update", "upsert", "delete"].includes(m)) state.ops.push({ table, kind: m, args: args[0] }); return q; };
            },
        });
        return q;
    },
    rpc: async (name: string, args: any) => {
        state.ops.push({ table: name, kind: "rpc", args });
        return state.rpcError ? { data: null, error: { message: state.rpcError } } : { data: name === "hostal_public_rate_clp" ? 108000 : {}, error: null };
    },
};
const writes: any[] = [];
before(() => {
    const href = (p: string) => new URL(`../src/${p}`, import.meta.url).href;
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1111111" } }, error: null }) } }) } });
    mock.module(href("lib/supabase/server.ts"), { namedExports: { createClient: () => fake } });
    mock.module(href("lib/supabaseAdmin.ts"), { namedExports: { supabaseAdmin: fake } });
    mock.module(href("lib/docs/checkoutGuard.ts"), { namedExports: { guardCheckout: async () => ({ verification: null }), guardCreateAsCheckedOut: () => ({}), recordHistoricalCreate: async () => null } });
    mock.module(href("lib/reservations/overlapGuard.ts"), { namedExports: {
        fetchStoredReservation: async () => ({ ...state.tables.hostal_reservations }),
        guardOverlap: async () => ({ notesLine: null }), overlapRejection: () => null, originRejection: () => null,
    } });
    mock.module(href("lib/data/payments.ts"), { namedExports: { upsertExternalReservationPayments: async () => {} } });
    mock.module(href("lib/data/reservations.ts"), { namedExports: {
        getReservations: async () => [], deleteReservation: async () => true,
        createReservation: async (p: any) => { writes.push(p); return { id: 1 }; },
        updateReservation: async (_id: number, p: any) => { writes.push(p); return { id: 5 }; },
    } });
});

const V = "2026-12-10T12:00:00.000000+00:00";
const stored = (o: any = {}) => ({ id: 5, updated_at: V, room_id: 1, room_type: "doble", status: "confirmed", source: "manual", fulfillment_type: "INTERNAL", check_in: "2027-03-10", check_out: "2027-03-12", nights: 2, total_price: 200000, company_id: null, guest_id: 9, notes: "n", ...o });
const reset = (role: string, res: any = stored()) => { state.role = role; state.ops = []; state.rpcError = ""; writes.length = 0; state.tables = { hostal_reservations: res, hostal_rooms: { room_type: "doble" } }; };
const json = (method: string, body?: unknown, url = "http://x/api") => new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const body = (o: any = {}) => ({ id: 5, expected_updated_at: V, guest_id: 9, room_id: 1, check_in: "2027-03-10", check_out: "2027-03-12", status: "confirmed", total_price: 200000, source: "manual", fulfillment_type: "INTERNAL", ...o });
const route = <T>(p: string) => import(new URL(`../src/app/api/${p}/route.ts`, import.meta.url).href) as Promise<T>;

test("API PUT reserva: precio arbitrario => 403 sin escribir, para recepción y supervisor, aunque mande motivo o rol", async () => {
    const { PUT } = await route<any>("reservations");
    for (const role of ["recepcion", "supervisor"]) {
        reset(role);
        const r = await PUT(json("PUT", body({ total_price: 1000, price_override_reason: "x", role: "superadmin" })));
        assert.equal(r.status, 403, role);
        assert.equal((await r.json()).code, "precio_bloqueado");
        assert.equal(writes.length, 0); assert.equal(state.ops.filter((o) => o.kind !== "rpc").length, 0);
    }
});
test("API PUT reserva: editar datos no comerciales conserva precio y convenio guardado (no el del navegador)", async () => {
    const { PUT } = await route<any>("reservations");
    reset("recepcion", stored({ company_id: 7, discount_type_snapshot: "porcentaje", discount_value_snapshot: 10, credit_days_snapshot: 30 }));
    const r = await PUT(json("PUT", body({ company_id: 7, notes: "nueva nota", discount_value_snapshot: 90, total_price: undefined })));
    assert.equal(r.status, 200);
    assert.equal(writes[0].total_price, 200000); assert.equal(writes[0].discount_value_snapshot, 10); assert.equal(writes[0].credit_days_snapshot, 30);
});
test("API PUT reserva: la excepción del superadmin queda registrada antes de escribir", async () => {
    const { PUT } = await route<any>("reservations");
    reset("superadmin");
    assert.equal((await PUT(json("PUT", body({ total_price: 1000 })))).status, 400);
    assert.equal(writes.length, 0);
    const r = await PUT(json("PUT", body({ total_price: 1000, price_override_reason: "cortesía" })));
    assert.equal(r.status, 200); assert.equal(writes[0].total_price, 1000); assert.match(writes[0].notes, /Cambio de precio autorizado/);
    const audit = state.ops.find((o) => o.table === "hostal_reservation_price_audit");
    assert.equal(audit?.args.old_total, 200000); assert.equal(audit?.args.new_total, 1000);
});
test("API POST: supervisor no puede fijar precio a una particular ni a un bloqueo, ni forzar tarifa excepcional", async () => {
    const { POST } = await route<any>("reservations");
    reset("supervisor");
    await POST(json("POST", body({ total_price: 1, price_override_reason: "x", price_override_nightly_rate_clp: 1 })));
    assert.equal(writes[0].total_price, 216000);
    reset("supervisor");
    await POST(json("POST", body({ status: "blocked", total_price: 5000 })));
    assert.equal(writes[0].total_price, 0);
});

test("API tarifa oficial: supervisor escribe enviando la tarifa vista; sin ella 428; si cambió 409; no puede retirar", async () => {
    const api = await route<any>("public-rates");
    reset("supervisor");
    assert.equal((await api.PUT(json("PUT", { room_type: "doble", rate_clp: 110000 }))).status, 428);
    assert.equal((await api.PUT(json("PUT", { room_type: "doble", rate_clp: 110000, expected_rate_clp: 108000 }))).status, 200);
    const call = state.ops.find((o) => o.table === "hostal_admin_set_public_rate_checked");
    assert.equal(call?.args.p_expected_rate_clp, 108000); assert.match(call?.args.p_actor, /Ficticio \[u1111111\]/);
    state.rpcError = "RATE_CHANGED";
    assert.equal((await api.PUT(json("PUT", { room_type: "doble", rate_clp: 110000, expected_rate_clp: 1 }))).status, 409);
    reset("supervisor");
    assert.equal((await api.DELETE(json("DELETE", undefined, "http://x/api?room_type=doble"))).status, 403);
    assert.equal(state.ops.length, 0);
    reset("recepcion");
    assert.equal((await api.PUT(json("PUT", { room_type: "doble", rate_clp: 1, expected_rate_clp: 1 }))).status, 403);
});
test("API cotizador: supervisor cambia tarifas con responsable; no toca ajustes; recepción nada", async () => {
    const rates = await route<any>("quote-rates"), settings = await route<any>("quote-settings");
    reset("supervisor");
    assert.equal((await rates.PUT(json("PUT", { doble: 50000 }))).status, 428);
    assert.equal((await rates.PUT(json("PUT", { doble: 50000, expected: { doble: 40000 } }))).status, 200);
    const call = state.ops.find((o) => o.table === "hostal_admin_save_quote_rates");
    assert.deepEqual(call?.args.p_rates, { doble: 50000 }); assert.match(call?.args.p_actor, /Ficticio/);
    assert.equal((await settings.PUT(json("PUT", { validity_days: 9 }))).status, 403);
    reset("recepcion");
    assert.equal((await rates.PUT(json("PUT", { doble: 1, expected: { doble: 1 } }))).status, 403);
    assert.equal(state.ops.length, 0);
});
test("API empresas: supervisor edita contacto, no descuentos ni crédito ni baja", async () => {
    const one = await route<any>("companies/[id]"), all = await route<any>("companies");
    const ctx = { params: Promise.resolve({ id: "7" }) };
    const company = { discount_type: "porcentaje", discount_value: 10, credit_days: 30, is_active: true };
    reset("supervisor"); state.tables.hostal_companies = company;
    assert.equal((await one.PATCH(json("PATCH", { discount_type: "porcentaje", discount_value: 50 }), ctx)).status, 403);
    assert.equal((await one.DELETE(json("DELETE"), ctx)).status, 403);
    assert.equal((await all.POST(json("POST", { name: "Ficticia", discount_type: "monto_fijo", discount_value: 5 }))).status, 403);
    assert.equal(state.ops.length, 0);
    assert.equal((await one.PATCH(json("PATCH", { contact_name: "Ana", discount_type: "porcentaje", discount_value: 10, credit_days: 30 }), ctx)).status, 200);
    const up = state.ops.find((o) => o.kind === "update");
    assert.equal(up?.args.contact_name, "Ana"); assert.ok(!("discount_value" in up!.args));
});
test("API usuarios y habitaciones: el supervisor no escala ni archiva; sí cambia un estado", async () => {
    const users = await route<any>("users"), rooms = await route<any>("rooms"), status = await route<any>("rooms/status");
    reset("supervisor");
    assert.equal((await users.POST(json("POST", { email: "a@example.invalid", password: "x".repeat(12), full_name: "A", role: "superadmin" }))).status, 403);
    assert.equal((await rooms.POST(json("POST", { name: "x" }))).status, 403);
    assert.equal((await rooms.PATCH(json("PATCH", { id: 1, status: "archivada" }))).status, 403);
    assert.equal((await status.POST(json("POST", { id: 1, status: "Archivada" }))).status, 403);
    assert.equal(state.ops.length, 0);
});

// LB-COORD-36: el Supervisor no lanza sincronizaciones OTA manuales; la barrera es del servidor, no solo de la interfaz.
test("API sincronización OTA manual: supervisor y recepción reciben 403 sin tocar nada; solo superadmin pasa la guarda", async () => {
    const all = await route<any>("ical/sync"), one = await route<any>("ical/calendars/[id]/sync");
    for (const denied of ["supervisor", "recepcion"]) {
        reset(denied);
        assert.equal((await all.POST()).status, 403, denied);
        assert.equal((await one.POST(json("POST"), { params: Promise.resolve({ id: "1" }) })).status, 403, denied);
        assert.equal(state.ops.length, 0, `${denied}: ni una lectura ni escritura`);
    }
    for (const role of ["superadmin"]) {
        reset(role);
        const r = await all.POST();
        assert.notEqual(r.status, 403, `${role} no debe ser rechazado por permiso`);
        assert.equal((await one.POST(json("POST"), { params: Promise.resolve({ id: "1" }) })).status === 403, false);
    }
});
test("interfaz de calendarios: los botones de sincronizar dependen del permiso ical:sync", async () => {
    const { readFileSync } = await import("node:fs");
    const ui = readFileSync(new URL("../src/app/panel/calendarios-externos/IcalClient.tsx", import.meta.url), "utf8");
    assert.match(ui, /const canSync = can\(role, "ical:sync"\)/);
    assert.equal((ui.match(/\{canSync && /g) ?? []).length, 2, "«Sincronizar todo» y el botón por calendario");
});

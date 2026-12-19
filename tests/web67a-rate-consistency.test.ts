// WEB-67A Fase 5D + 5E — consistencia tarifaria de solicitudes públicas.
// accepted_nightly_rate_clp es una declaración del cliente, nunca una fuente de precios: el
// servidor (simulado aquí vía el RPC) siempre la contrasta contra la tarifa vigente antes de
// congelar nada. Solo se simulan las fronteras externas (Supabase y el envío de correos).
//
// IMPORTANTE sobre las pruebas de "concurrencia" de este archivo (modificación y retiro de
// tarifa): son pruebas de CONTRATO a nivel de ruta con mocks — verifican que, dado lo que el
// RPC reporta en cada llamada sucesiva, la ruta responde correctamente (201/409/503, sin
// escrituras extra). NO son pruebas de concurrencia real de PostgreSQL: no abren dos conexiones
// ni ejercitan pg_advisory_xact_lock. La garantía de que dos transacciones realmente se
// serializan es un razonamiento estático sobre la migración (candado global + candado por tipo,
// orden fijo, sin ciclo posible — ver comentarios en 20261216210000 y 20261216220000), no algo
// validado aquí con una base real. No afirmar lo contrario en ningún informe derivado de este
// archivo.
import { test, mock, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

const env = process.env as Record<string, string | undefined>;

let rpcCalls = 0;
let lastRpcArgs: Record<string, unknown> | undefined;
let emailCalls = 0;
type RpcOutcome = { data: unknown; error: { message: string; details?: string; code?: string } | null };
let rpcImpl: (args: Record<string, unknown>) => RpcOutcome = () => ({
    data: [{ out_reservation_id: 1, out_code: "W20261220000001", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }],
    error: null,
});

before(() => {
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, {
        namedExports: {
            createClient: () => ({
                rpc: async (_fn: string, args: Record<string, unknown>) => {
                    rpcCalls++;
                    lastRpcArgs = args;
                    return rpcImpl(args);
                },
            }),
        },
    });
    mock.module(new URL("../src/lib/public-api/emails.ts", import.meta.url).href, {
        namedExports: { sendRequestEmails: async () => { emailCalls++; } },
    });
});

const saved = { gate: env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED, salt: env.PUBLIC_API_HASH_SALT, node: env.NODE_ENV, secret: env.TURNSTILE_SECRET_KEY };
beforeEach(() => {
    rpcCalls = 0;
    lastRpcArgs = undefined;
    emailCalls = 0;
    env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = "true";
    env.PUBLIC_API_HASH_SALT = "salt";
    env.NODE_ENV = "development"; // sin TURNSTILE_SECRET_KEY: se omite la verificación (solo pruebas)
    delete env.TURNSTILE_SECRET_KEY;
    rpcImpl = () => ({
        data: [{ out_reservation_id: 1, out_code: "W20261220000001", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }],
        error: null,
    });
    console.error = () => {};
});
afterEach(() => {
    for (const [k, v] of [["PUBLIC_API_RESERVATION_REQUESTS_ENABLED", saved.gate], ["PUBLIC_API_HASH_SALT", saved.salt], ["NODE_ENV", saved.node], ["TURNSTILE_SECRET_KEY", saved.secret]] as const) {
        if (v === undefined) delete env[k]; else env[k] = v;
    }
});

const valid = {
    check_in: "2026-12-20", check_out: "2026-12-22", room_type: "doble", adults: 2,
    full_name: "Ana Perez", email: "ana@example.com", accepted_nightly_rate_clp: 108000,
};
async function post(body: unknown) {
    const { POST } = await import("../src/app/api/public/reservation-requests/route");
    const res = await POST(new Request("http://x/api/public/reservation-requests", {
        method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(body),
    }));
    return { status: res.status, json: await res.json() };
}

test("tarifa aceptada correcta: crea la solicitud y devuelve el precio efectivamente congelado (no recalculado)", async () => {
    const r = await post(valid);
    assert.equal(r.status, 201);
    assert.equal(r.json.reservation_id, 1);
    assert.equal(r.json.code, "W20261220000001");
    assert.equal(r.json.hold_expires_at, "2026-12-22T00:00:00.000Z");
    assert.equal(lastRpcArgs?.p_accepted_nightly_rate_clp, 108000);
    assert.equal(r.json.nightly_rate_clp, 108000);
    assert.equal(r.json.nights, 2);
    assert.equal(r.json.total_price_clp, 216000);
    assert.equal(emailCalls, 1);
});

test("contrato 201 con guarda cerrada y autorización testing: ID de la fila RPC en formato objeto", async () => {
    const keys = ["PUBLIC_API_RESERVATION_REQUESTS_ENABLED", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "NEXT_PUBLIC_SUPABASE_URL", "LB_WEB67A_TEST_AUTH_TOKEN"];
    const previous = keys.map(k => env[k]);
    try {
        delete env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
        env.VERCEL_ENV = "preview";
        env.VERCEL_GIT_COMMIT_REF = "panel-testing-webintegracion";
        env.NEXT_PUBLIC_SUPABASE_URL = "https://fswcpfscdanufxqlubut.supabase.co";
        env.LB_WEB67A_TEST_AUTH_TOKEN = "fixture-only-contract";
        rpcImpl = () => ({ data: { out_reservation_id: 919, out_code: "LB-919", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }, error: null });
        const { POST } = await import("../src/app/api/public/reservation-requests/route");
        const response = await POST(new Request("http://x/api/public/reservation-requests", {
            method: "POST", headers: { "x-lb-test-auth": "fixture-only-contract" }, body: JSON.stringify(valid),
        }));
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), {
            reservation_id: 919, code: "LB-919", check_in: valid.check_in, check_out: valid.check_out,
            room_type: "doble", hold_expires_at: "2026-12-22T00:00:00.000Z", nightly_rate_clp: 108000,
            nights: 2, total_price_clp: 216000,
        });
        assert.equal(env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED, undefined);
    } finally {
        keys.forEach((k, i) => { if (previous[i] === undefined) delete env[k]; else env[k] = previous[i]; });
    }
});

test("tarifa manipulada o modificada tras consultar disponibilidad (la base detecta RATE_CHANGED): 409 con la tarifa vigente, sin crear nada ni enviar correos", async () => {
    rpcImpl = () => ({
        data: null,
        error: { message: "RATE_CHANGED", details: JSON.stringify({ nightly_rate_clp: 118000, nights: 2, total_price_clp: 236000 }) },
    });
    const r = await post({ ...valid, accepted_nightly_rate_clp: 108000 });
    assert.equal(r.status, 409);
    assert.deepEqual(r.json, { error: "rate_changed", nightly_rate_clp: 118000, nights: 2, total_price_clp: 236000 });
    assert.equal(emailCalls, 0);
    assert.equal(rpcCalls, 1); // una sola llamada: no hay reintento automático ni escritura adicional
});

test("RATE_CHANGED sin DETAIL interpretable: 409 sin inventar cifras", async () => {
    rpcImpl = () => ({ data: null, error: { message: "RATE_CHANGED" } });
    const r = await post(valid);
    assert.equal(r.status, 409);
    assert.deepEqual(r.json, { error: "rate_changed" });
    assert.equal(emailCalls, 0);
});

test("DETAIL malformado (JSON inválido, campos no numéricos o valores no positivos): se ignora en vez de fabricar datos", async () => {
    for (const details of ["{no es json", JSON.stringify({ nightly_rate_clp: "x", nights: 2, total_price_clp: 1 }), JSON.stringify({ nightly_rate_clp: 0, nights: 2, total_price_clp: 1 }), JSON.stringify({ nightly_rate_clp: 108000, nights: -1, total_price_clp: 1 })]) {
        rpcImpl = () => ({ data: null, error: { message: "RATE_CHANGED", details } });
        const r = await post(valid);
        assert.equal(r.status, 409);
        assert.deepEqual(r.json, { error: "rate_changed" }, details);
    }
});

test("tarifa inexistente para el tipo (TARIFA_PUBLICA_NO_CONFIGURADA): 503, sin crear nada", async () => {
    rpcImpl = () => ({ data: null, error: { message: "TARIFA_PUBLICA_NO_CONFIGURADA" } });
    const r = await post(valid);
    assert.equal(r.status, 503);
    assert.deepEqual(r.json, { error: "tarifa_no_disponible" });
    assert.equal(emailCalls, 0);
});

test("modificación concurrente de tarifa entre dos solicitudes: la primera congela la tarifa vigente, la segunda (que aceptó la ya desactualizada) es rechazada — serializado por el candado por tipo compartido con hostal_admin_upsert_public_rate (Fase 5E), nunca por una verificación aparte en esta capa", async () => {
    // Simula lo que el candado advisory POR TIPO garantiza (Fase 5E: pg_advisory_xact_lock
    // sobre 'hostal_public_rate:' || tipo, compartido entre hostal_public_create_request y
    // hostal_admin_upsert_public_rate/hostal_admin_clear_public_rate — ver 20261216210000 y
    // 20261216220000): la primera solicitud ve la tarifa 108000 vigente y la congela; entre
    // medio un administrador sube la tarifa a 118000; la segunda solicitud, que aceptó la
    // tarifa vieja (108000) en su propia consulta de disponibilidad previa, llega después y es
    // rechazada con la tarifa ya actualizada.
    let callNumber = 0;
    rpcImpl = () => {
        callNumber++;
        if (callNumber === 1) {
            return { data: [{ out_reservation_id: 1, out_code: "W1", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }], error: null };
        }
        return { data: null, error: { message: "RATE_CHANGED", details: JSON.stringify({ nightly_rate_clp: 118000, nights: 2, total_price_clp: 236000 }) } };
    };
    const r1 = await post({ ...valid, accepted_nightly_rate_clp: 108000, idempotency_key: "req-1" });
    assert.equal(r1.status, 201);
    assert.equal(r1.json.nightly_rate_clp, 108000);
    const r2 = await post({ ...valid, accepted_nightly_rate_clp: 108000, idempotency_key: "req-2" });
    assert.equal(r2.status, 409);
    assert.equal(r2.json.nightly_rate_clp, 118000);
});

test("retiro concurrente de tarifa entre dos solicitudes: la primera congela la tarifa vigente, la segunda llega después de retirada (TARIFA_PUBLICA_NO_CONFIGURADA) — mismo candado por tipo que serializa también hostal_admin_clear_public_rate, no una verificación aparte en esta capa", async () => {
    // Simula lo que el candado advisory por tipo (compartido con hostal_admin_clear_public_rate,
    // ver 20261216210000/20261216220000) garantiza a nivel de base: la primera solicitud ve la
    // tarifa 108000 vigente y la congela; entre medio un administrador retira la tarifa (la fila
    // se elimina); la segunda solicitud llega después y encuentra la tarifa ya ausente.
    let callNumber = 0;
    rpcImpl = () => {
        callNumber++;
        if (callNumber === 1) {
            return { data: [{ out_reservation_id: 1, out_code: "W1", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }], error: null };
        }
        return { data: null, error: { message: "TARIFA_PUBLICA_NO_CONFIGURADA" } };
    };
    const r1 = await post({ ...valid, idempotency_key: "retiro-1" });
    assert.equal(r1.status, 201);
    assert.equal(r1.json.nightly_rate_clp, 108000);
    const r2 = await post({ ...valid, idempotency_key: "retiro-2" });
    assert.equal(r2.status, 503);
    assert.deepEqual(r2.json, { error: "tarifa_no_disponible" });
    assert.equal(emailCalls, 1); // solo la primera solicitud (201) envía correo; el retiro (503) no
});

test("cálculo de estadía sin duplicar IVA: el total devuelto es exactamente tarifa_por_noche × noches, nunca con un factor adicional", async () => {
    rpcImpl = () => ({
        data: [{ out_reservation_id: 1, out_code: "W1", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 148000, out_nights: 3, out_total_price_clp: 444000 }],
        error: null,
    });
    const r = await post({ ...valid, room_type: "triple", check_in: "2026-12-20", check_out: "2026-12-23", accepted_nightly_rate_clp: 148000 });
    assert.equal(r.status, 201);
    assert.equal(r.json.total_price_clp, r.json.nightly_rate_clp * r.json.nights);
    assert.equal(r.json.total_price_clp, 444000); // 148000 × 3, no 148000 × 3 × 1.19 ni ninguna otra variante
});

test("reintento idempotente después de cambiar la tarifa: recupera el resultado original ya congelado, nunca el vigente", async () => {
    // El mock simula lo que haría la base: el reintento con la misma clave de idempotencia
    // devuelve exactamente el precio ya grabado (108000/noche), aunque la tarifa vigente hoy
    // sea otra — la ruta solo reenvía lo que el RPC le entrega, sin recalcular nada.
    const key = "idem-fase5d-1";
    rpcImpl = () => ({
        data: [{ out_reservation_id: 7, out_code: "W-retry", out_hold_expires_at: "2026-12-22T00:00:00Z", out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }],
        error: null,
    });
    const original = await post({ ...valid, idempotency_key: key });
    const r = await post({ ...valid, idempotency_key: key, accepted_nightly_rate_clp: 999999 }); // valor aceptado irrelevante en un reintento
    assert.equal(r.status, 201);
    assert.equal(r.json.reservation_id, 7);
    assert.deepEqual(r.json, original.json);
    assert.equal(lastRpcArgs?.p_idempotency_key, key);
    assert.equal(r.json.code, "W-retry");
    assert.equal(r.json.hold_expires_at, "2026-12-22T00:00:00.000Z");
    assert.equal(r.json.nightly_rate_clp, 108000);
    assert.equal(r.json.nights, 2);
    assert.equal(r.json.total_price_clp, 216000);
});

test("ausencia de escrituras ante discrepancia: RATE_CHANGED no crea huésped, hold ni envía correos — una sola llamada a la base, ninguna a los correos", async () => {
    rpcImpl = () => ({ data: null, error: { message: "RATE_CHANGED", details: JSON.stringify({ nightly_rate_clp: 118000, nights: 2, total_price_clp: 236000 }) } });
    const r = await post(valid);
    assert.equal(r.status, 409);
    assert.equal(rpcCalls, 1);
    assert.equal(emailCalls, 0);
});

test("campos inválidos: accepted_nightly_rate_clp ausente, cero, negativo o no entero — 400 antes de tocar la base", async () => {
    for (const bad of [
        (() => { const { accepted_nightly_rate_clp: _x, ...rest } = valid; return rest; })(),
        { ...valid, accepted_nightly_rate_clp: 0 },
        { ...valid, accepted_nightly_rate_clp: -108000 },
        { ...valid, accepted_nightly_rate_clp: 108000.5 },
        { ...valid, accepted_nightly_rate_clp: "108000" },
    ]) {
        const r = await post(bad);
        assert.equal(r.status, 400, JSON.stringify(bad));
        assert.equal(r.json.error, "solicitud_invalida");
        assert.ok(r.json.fields.includes("accepted_nightly_rate_clp"), JSON.stringify(bad));
    }
    assert.equal(rpcCalls, 0);
});

test("preservación de la guarda comercial: con el interruptor cerrado y sin autorización de pruebas, accepted_nightly_rate_clp no sortea nada (sigue 503)", async () => {
    delete env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
    const r = await post(valid);
    assert.equal(r.status, 503);
    assert.equal(rpcCalls, 0);
});

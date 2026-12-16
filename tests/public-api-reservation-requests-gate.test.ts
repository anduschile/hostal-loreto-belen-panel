// LB-TAR-01 — Interruptor de activación comercial PUBLIC_API_RESERVATION_REQUESTS_ENABLED.
// Cerrado por defecto: ausente, vacío, "false" o cualquier valor distinto de "true" bloquea
// con 503 antes de leer el cuerpo, validar Turnstile o tocar Supabase. Datos ficticios, sin red.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

let rpcCalls = 0;
const fakeClient = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    rpc: async () => {
        rpcCalls += 1;
        return { data: null, error: null };
    },
};

before(() => {
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, {
        namedExports: { createClient: () => fakeClient },
    });
});

beforeEach(() => {
    rpcCalls = 0;
    delete process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
});

const ENV_KEY = "PUBLIC_API_RESERVATION_REQUESTS_ENABLED";
const load = async () => import(new URL("../src/app/api/public/reservation-requests/route.ts", import.meta.url).href);
const req = (body: unknown = {}, headers: Record<string, string> = {}) =>
    new Request("https://hostal.example.invalid/api/public/reservation-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", origin: "https://loretobelen.cl", ...headers },
        body: JSON.stringify(body),
    });

test("variable ausente: bloqueado con 503, sin tocar Supabase", async () => {
    const { POST } = await load();
    const res = await POST(req());
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: "servicio_deshabilitado" });
    assert.equal(rpcCalls, 0);
});

test('variable vacía ("") bloqueada', async () => {
    process.env[ENV_KEY] = "";
    const { POST } = await load();
    const res = await POST(req());
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test('variable "false" bloqueada', async () => {
    process.env[ENV_KEY] = "false";
    const { POST } = await load();
    const res = await POST(req());
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("valores inválidos (True, 1, mayúsculas, espacios) bloqueados: solo el literal exacto \"true\" habilita", async () => {
    const { POST } = await load();
    for (const v of ["True", "TRUE", "1", " true", "true ", "verdadero"]) {
        process.env[ENV_KEY] = v;
        const res = await POST(req());
        assert.equal(res.status, 503, `valor ${JSON.stringify(v)} debería bloquear`);
    }
    assert.equal(rpcCalls, 0);
});

test('variable "true": continúa hacia las validaciones existentes (no se corta en la guarda)', async () => {
    process.env[ENV_KEY] = "true";
    const { POST } = await load();
    // Cuerpo vacío/ inválido: con la guarda habilitada debe llegar a la validación del esquema
    // (400 solicitud_invalida), no al 503 de la guarda.
    const res = await POST(req({}));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "solicitud_invalida");
});

test("CORS se mantiene con la guarda activa (503 incluye encabezados CORS para origen permitido)", async () => {
    const { POST } = await load();
    const res = await POST(req({}, { origin: "https://loretobelen.cl" }));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://loretobelen.cl");
});

test("OPTIONS no se ve afectado por la guarda (preflight sigue respondiendo)", async () => {
    const { OPTIONS } = await load();
    const res = await OPTIONS(new Request("https://hostal.example.invalid/api/public/reservation-requests", { method: "OPTIONS", headers: { origin: "https://loretobelen.cl" } }));
    assert.equal(res.status, 204);
});

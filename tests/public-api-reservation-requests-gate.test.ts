// LB-TAR-01 — Interruptor de activación comercial PUBLIC_API_RESERVATION_REQUESTS_ENABLED.
// Cerrado por defecto: ausente, vacío, "false" o cualquier valor distinto de "true" bloquea
// con 503 antes de leer el cuerpo, validar Turnstile o tocar Supabase. Datos ficticios, sin red.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

const env = process.env as Record<string, string | undefined>;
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

const TEST_AUTH_ENV_KEYS = ["NODE_ENV", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "NEXT_PUBLIC_SUPABASE_URL", "LB_WEB67A_TEST_AUTH_TOKEN"] as const;
const TESTING_SUPABASE_URL = "https://fswcpfscdanufxqlubut.supabase.co";
const TEST_AUTH_SECRET = "secreto-de-prueba-fase5b";

beforeEach(() => {
    rpcCalls = 0;
    delete process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
    // Fase 5B: por defecto, en estas pruebas de la guarda comercial, el mecanismo de pruebas
    // automatizadas queda también sin configurar (ninguno de los dos caminos deja pasar nada).
    for (const k of TEST_AUTH_ENV_KEYS) delete process.env[k];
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

// ---------- Fase 5B: mecanismo de pruebas automatizadas (independiente de la guarda comercial) ----------

test("con la guarda comercial cerrada y SIN autorización de pruebas: sigue bloqueado (503), sin tocar Supabase", async () => {
    const { POST } = await load();
    const res = await POST(req());
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("con la guarda comercial cerrada y autorización de pruebas VÁLIDA (Preview real: NODE_ENV=production, VERCEL_ENV=preview, rama correcta): llega a las validaciones normales, nunca habilita el interruptor comercial", async () => {
    // Fase 5C: NODE_ENV=production es justamente lo que Next.js pone en TODO build de Preview,
    // no solo en Producción — esta prueba reproduce ese caso real a propósito.
    env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "panel-testing-webintegracion";
    process.env.NEXT_PUBLIC_SUPABASE_URL = TESTING_SUPABASE_URL;
    process.env.LB_WEB67A_TEST_AUTH_TOKEN = TEST_AUTH_SECRET;
    const { POST } = await load();
    const res = await POST(req({}, { "x-lb-test-auth": TEST_AUTH_SECRET }));
    // Cuerpo vacío: llega a la validación del esquema (400), no al 503 de la guarda — igual
    // criterio que la prueba equivalente con PUBLIC_API_RESERVATION_REQUESTS_ENABLED="true".
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "solicitud_invalida");
    // El interruptor comercial sigue sin existir/sin ser "true": no lo tocó el mecanismo de pruebas.
    assert.notEqual(process.env[ENV_KEY], "true");
});

test("autorización de pruebas con secreto incorrecto: sigue bloqueado (503), sin tocar Supabase", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_SUPABASE_URL = TESTING_SUPABASE_URL;
    process.env.LB_WEB67A_TEST_AUTH_TOKEN = TEST_AUTH_SECRET;
    const { POST } = await load();
    const res = await POST(req({}, { "x-lb-test-auth": "incorrecto" }));
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("autorización de pruebas sin VERCEL_ENV=preview (p. ej. producción real): bloqueado aunque el resto, incluido NODE_ENV, esté como en un Preview válido", async () => {
    env.NODE_ENV = "production";
    process.env.VERCEL_ENV = "production";
    process.env.NEXT_PUBLIC_SUPABASE_URL = TESTING_SUPABASE_URL;
    process.env.LB_WEB67A_TEST_AUTH_TOKEN = TEST_AUTH_SECRET;
    const { POST } = await load();
    const res = await POST(req({}, { "x-lb-test-auth": TEST_AUTH_SECRET }));
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("autorización de pruebas con destino de Supabase de producción: bloqueado aunque el secreto y VERCEL_ENV=preview sean correctos", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://uwvwxrjmbmpxvmjfltvr.supabase.co";
    process.env.LB_WEB67A_TEST_AUTH_TOKEN = TEST_AUTH_SECRET;
    const { POST } = await load();
    const res = await POST(req({}, { "x-lb-test-auth": TEST_AUTH_SECRET }));
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("autorización de pruebas con rama de Git incorrecta (cuando VERCEL_GIT_COMMIT_REF está disponible): bloqueado", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "otra-rama";
    process.env.NEXT_PUBLIC_SUPABASE_URL = TESTING_SUPABASE_URL;
    process.env.LB_WEB67A_TEST_AUTH_TOKEN = TEST_AUTH_SECRET;
    const { POST } = await load();
    const res = await POST(req({}, { "x-lb-test-auth": TEST_AUTH_SECRET }));
    assert.equal(res.status, 503);
    assert.equal(rpcCalls, 0);
});

test("con la guarda comercial YA habilitada (\"true\"): la autorización de pruebas es irrelevante, el flujo normal sigue igual", async () => {
    process.env[ENV_KEY] = "true";
    const { POST } = await load();
    const res = await POST(req({})); // sin encabezado de pruebas
    assert.equal(res.status, 400); // llega igual a la validación del esquema
});

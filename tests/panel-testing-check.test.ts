// GET /api/internal/panel-testing-check: pruebas focalizadas con mocks.
// No llama a Supabase real, no llama a GitHub, no repite las suites históricas.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

let behavior: "ok" | "error" = "ok";

before(() => {
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, {
        namedExports: {
            createClient: () => ({
                from: () => ({
                    select: () => ({
                        limit: async () => {
                            if (behavior === "error") return { data: null, error: { code: "42501" } };
                            return { data: [{ id: 1 }], error: null };
                        },
                    }),
                }),
            }),
        },
    });
});
beforeEach(() => { behavior = "ok"; });

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
    const prev: Record<string, string | undefined> = {};
    for (const k of Object.keys(vars)) prev[k] = process.env[k];
    for (const [k, v] of Object.entries(vars)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    return fn().finally(() => {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });
}

async function get() {
    // GET lee process.env en tiempo de ejecución, así que importar el módulo una sola vez basta.
    const { GET } = await import("../src/app/api/internal/panel-testing-check/route");
    const res = await GET();
    const json = res.status === 404 ? null : await res.json();
    return { status: res.status, json };
}

// Un JWT de prueba, inventado, nunca usado como credencial real: solo para probar el decodificador.
function fakeJwt(payload: Record<string, unknown>): string {
    const b64url = (s: string) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const header = b64url(JSON.stringify({ alg: "none", typ: "JWT" }));
    const body = b64url(JSON.stringify(payload));
    return `${header}.${body}.firma-no-verificada-no-es-real`;
}

test("fuera de preview: 404, no revela nada", () =>
    withEnv({ VERCEL_ENV: "production" }, async () => {
        const r = await get();
        assert.equal(r.status, 404);
        assert.equal(r.json, null);
    }));

test("preview de otra rama distinta a panel-testing-webintegracion: 404, no revela nada", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "feature/int64-integracion-canales",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "fswcpfscdanufxqlubut", role: "service_role" }),
        },
        async () => {
            const r = await get();
            assert.equal(r.status, 404);
            assert.equal(r.json, null);
        }
    ));

test("URL de testing + JWT service_role correcto + lectura ok => acreditado", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "fswcpfscdanufxqlubut", role: "service_role" }),
            LB_ICAL_SYNC: "0",
            PUBLIC_API_SEND_EMAILS: "false",
            QUOTES_EMAIL_MODE: "off",
        },
        async () => {
            const r = await get();
            assert.equal(r.status, 200);
            assert.equal(r.json.url_ref_matches_testing, true);
            assert.equal(r.json.key_format, "jwt");
            assert.equal(r.json.key_role, "service_role");
            assert.equal(r.json.key_ref, "fswcpfscdanufxqlubut");
            assert.equal(r.json.live_read_ok, true);
            assert.equal(r.json.correspondence_accredited, true);
            assert.equal(r.json.ical_sync_disabled, true);
            assert.equal(r.json.public_api_emails_disabled, true);
            assert.equal(r.json.quote_emails_disabled, true);
            // Nunca debe aparecer la clave completa ni su firma en la respuesta.
            const text = JSON.stringify(r.json);
            assert.ok(!text.includes("firma-no-verificada-no-es-real"));
        }
    ));

test("URL apunta a producción => no acreditado, aunque la clave diga testing", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://uwvwxrjmbmpxvmjfltvr.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "fswcpfscdanufxqlubut", role: "service_role" }),
        },
        async () => {
            const r = await get();
            assert.equal(r.json.url_ref_matches_testing, false);
            assert.equal(r.json.correspondence_accredited, false);
        }
    ));

test("JWT con ref de otro proyecto => no acreditado", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "khryuvmashcqwsuhhsdd", role: "service_role" }),
        },
        async () => {
            const r = await get();
            assert.equal(r.json.key_ref, "khryuvmashcqwsuhhsdd");
            assert.equal(r.json.correspondence_accredited, false);
        }
    ));

test("JWT con rol distinto de service_role => no acreditado", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "fswcpfscdanufxqlubut", role: "anon" }),
        },
        async () => {
            const r = await get();
            assert.equal(r.json.key_role, "anon");
            assert.equal(r.json.correspondence_accredited, false);
        }
    ));

test("clave sin forma de JWT: no se asume su contenido, se acredita solo por la lectura real", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: "sb_secret_opaco_no_es_un_jwt",
        },
        async () => {
            const r = await get();
            assert.equal(r.json.key_format, "opaque");
            assert.equal(r.json.key_ref, null);
            assert.equal(r.json.key_role, null);
            // Con URL correcta y lectura real exitosa, sí se acredita aunque la clave no sea JWT.
            assert.equal(r.json.live_read_ok, true);
            assert.equal(r.json.correspondence_accredited, true);
        }
    ));

test("clave no-JWT pero la lectura real falla => no acreditado", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: "sb_secret_opaco_no_es_un_jwt",
        },
        async () => {
            behavior = "error";
            const r = await get();
            assert.equal(r.json.live_read_ok, false);
            assert.equal(r.json.correspondence_accredited, false);
        }
    ));

test("la respuesta nunca incluye la clave completa ni datos de huéspedes/reservas", () =>
    withEnv(
        {
            VERCEL_ENV: "preview",
            VERCEL_GIT_COMMIT_REF: "panel-testing-webintegracion",
            NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY: fakeJwt({ ref: "fswcpfscdanufxqlubut", role: "service_role" }),
        },
        async () => {
            const r = await get();
            const text = JSON.stringify(r.json);
            assert.ok(!text.includes("sb_secret"));
            assert.ok(!("guest" in r.json));
            assert.ok(!("reservation" in r.json));
        }
    ));

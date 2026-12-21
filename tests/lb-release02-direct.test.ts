import { test, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { DIRECT_TEST as P, directTestConfigured, directTestCandidate, directCors, requestDigest,
    syntheticRequest, issueDirectAuthorization, consumeDirectAuthorization } from "../src/lib/public-api/directTest";
import { verifyTurnstile } from "../src/lib/public-api/turnstile";

const token = "1".repeat(64); // Public fake fixture; never provisioned remotely.
const form = {
    check_in: "2027-02-15", check_out: "2027-02-17", room_type: "doble", adults: 2, children: 0,
    full_name: "PRUEBA LB-RELEASE-02 LOCAL", email: "lb-release02.local@example.invalid",
    accepted_nightly_rate_clp: 108000, idempotency_key: "00000000-0000-4000-8000-000000000001", website: "",
};
const goodEnv = {
    LB_DIRECT_TEST_ENABLED: "true", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: P.branch,
    NEXT_PUBLIC_SUPABASE_URL: P.database, PUBLIC_API_SEND_EMAILS: "false", QUOTES_EMAIL_MODE: "off",
    LB_ICAL_SYNC: "0", TURNSTILE_SECRET_KEY: "local-fake-turnstile-secret", PUBLIC_API_HASH_SALT: "local-fixture",
    NODE_ENV: "production",
};
const request = (body: unknown = { ...form, turnstile_token: "local-fake-challenge" }, headers: Record<string, string> = {}, url = P.panel + P.path) =>
    new Request(url, { method: "POST", headers: { origin: P.web, "content-type": "application/json", [P.header]: token, ...headers }, body: JSON.stringify(body) });
let calls: string[], used: boolean, allow: boolean, mails: number, authRole: string;
const fakeDb = {
    rpc: async (name: string) => {
        calls.push(name);
        if (name === "lb_release02_consume") {
            const granted = allow && !used;
            if (granted) used = true;
            return { data: granted, error: null };
        }
        assert.equal(name, "hostal_public_create_request");
        return { data: [{ out_reservation_id: 1, out_code: "LOCAL-ONLY", out_hold_expires_at: "2027-02-01T12:00:00Z",
            out_nightly_rate_clp: 108000, out_nights: 2, out_total_price_clp: 216000 }], error: null };
    },
};
before(() => {
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeDb } });
    mock.module(new URL("../src/lib/public-api/emails.ts", import.meta.url).href, { namedExports: { sendRequestEmails: async () => { mails++; } } });
    mock.module(new URL("../src/lib/ical/guard.ts", import.meta.url).href, { namedExports: { checkFreshness: async () => ({}), isUncertain: () => false } });
    mock.module(new URL("../src/lib/auth/server.ts", import.meta.url).href, { namedExports: { requireRole: async (roles: string[]) => {
        assert.deepEqual(roles, ["superadmin"]);
        return authRole === "superadmin" ? { user: { id: "00000000-0000-4000-8000-000000000002" }, role: authRole } :
            { response: Response.json({ error: "forbidden" }, { status: 403 }) };
    } } });
});
beforeEach(() => {
    for (const k of [...Object.keys(goodEnv), "PUBLIC_API_RESERVATION_REQUESTS_ENABLED", "LB_WEB67A_TEST_AUTH_TOKEN"]) delete process.env[k];
    Object.assign(process.env, goodEnv);
    calls = []; used = false; allow = true; mails = 0; authRole = "none";
    mock.method(globalThis, "fetch", async (url: string) => {
        assert.equal(url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
        return Response.json({ success: true, hostname: new URL(P.web).hostname });
    });
});
const load = () => import("../src/app/api/public/reservation-requests/route");

test("isolation: every configuration gate is mandatory; production/foreign DB/branch/host cannot authorize", () => {
    assert.equal(directTestConfigured(request()), true);
    for (const key of Object.keys(goodEnv).filter(k => !["NODE_ENV", "PUBLIC_API_HASH_SALT"].includes(k))) {
        const env = { ...goodEnv, [key]: undefined };
        assert.equal(directTestConfigured(request(), env), false, key);
    }
    for (const env of [{ VERCEL_ENV: "production" }, { NEXT_PUBLIC_SUPABASE_URL: "https://uwvwxrjmbmpxvmjfltvr.supabase.co" },
        { PUBLIC_API_RESERVATION_REQUESTS_ENABLED: "true" }, { LB_WEB67A_TEST_AUTH_TOKEN: "legacy-must-be-absent" }]) {
        assert.equal(directTestConfigured(request(), { ...goodEnv, ...env }), false);
    }
    assert.equal(directTestCandidate(request(form, {}, "https://reservaslb.anduschile.com" + P.path)), false);
    assert.equal(directTestCandidate(request(form, {}, P.panel + P.path + "?authorization=forbidden")), false);
    assert.equal(directTestCandidate(request(form, { origin: "https://loretobelen-web-other.vercel.app" })), false);
});

test("exact request binding includes identity, rate, idempotency and optional-field presence; key order is irrelevant", () => {
    assert.equal(requestDigest(form), requestDigest(Object.fromEntries(Object.entries(form).reverse())));
    for (const changed of [{ ...form, adults: 3 }, { ...form, email: "lb-release02.other@example.invalid" },
        { ...form, accepted_nightly_rate_clp: 107000 }, { ...form, notes: "" }, { ...form, full_name: form.full_name + " " },
        { ...form, idempotency_key: "00000000-0000-4000-8000-000000000003" }]) {
        assert.notEqual(requestDigest(form), requestDigest(changed));
    }
    assert.equal(syntheticRequest({ ...form, email: "guest@example.org" }), null);
    assert.equal(syntheticRequest({ ...form, full_name: "Guest" }), null);
    assert.equal(syntheticRequest({ ...form, idempotency_key: "" }), null);
});

test("issuance uses hashes only in DB and server expiry, never sends raw capability; TTL <= 300", async () => {
    let count = 0;
    const db = { rpc: async (name: string, args: Record<string, unknown>) => {
        count++; assert.equal(name, "lb_release02_issue");
        assert.doesNotMatch(JSON.stringify(args), new RegExp(token));
        assert.equal(args.p_request_hash, requestDigest(form));
        return { data: "2026-12-21T12:05:00Z", error: null };
    } };
    const result = await issueDirectAuthorization(db, form, 300, "local-actor", () => token);
    assert.deepEqual(result, { authorization: token, expires_at: "2026-12-21T12:05:00Z" });
    for (const ttl of [0, 301, 1.2]) assert.equal(await issueDirectAuthorization(db, form, ttl, "local-actor", () => token), null);
    assert.equal(count, 1);
});

test("failed issuance, malformed credential and DB consume errors fail closed", async () => {
    const db = { rpc: async () => ({ data: null, error: { message: "private-detail-not-logged" } }) };
    assert.equal(await issueDirectAuthorization(db, form, 300, "local-actor", () => token), null);
    assert.equal(await consumeDirectAuthorization(db, request(), form), false);
    assert.equal(await consumeDirectAuthorization(fakeDb, request(form, { [P.header]: "bad" }), form), false);
    assert.equal(calls.length, 0);
});

test("commercial guard remains closed for browsers without the capability, before any DB/network", async () => {
    const { POST } = await load();
    const req = request(); req.headers.delete(P.header);
    assert.equal((await POST(req)).status, 503);
    assert.deepEqual(calls, []);
    assert.equal(process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED, undefined);
});

test("single exact capability reaches normal Turnstile/RPC and is rejected on replay", async () => {
    const { POST } = await load();
    const first = await POST(request());
    assert.equal(first.status, 201);
    assert.equal((await first.json()).reservation_id, 1);
    assert.equal(first.headers.get("access-control-allow-origin"), P.web);
    assert.equal((await POST(request())).status, 403);
    assert.equal(calls.filter(x => x === "hostal_public_create_request").length, 1);
    // Existing mailer is invoked but configured off; transport implementation is reused.
    assert.equal(mails, 1);
    assert.equal(process.env.PUBLIC_API_SEND_EMAILS, "false");
});

test("unknown/consumed/expired grant is denied before challenge/RPC", async () => {
    allow = false;
    const { POST } = await load();
    assert.equal((await POST(request())).status, 403);
    assert.deepEqual(calls, ["lb_release02_consume"]);
    assert.equal(mails, 0);
});

test("failed Turnstile burns the grant; no downstream write and no automatic retry", async () => {
    mock.method(globalThis, "fetch", async () => Response.json({ success: false, "error-codes": ["invalid-input-response"] }));
    const { POST } = await load();
    assert.equal((await POST(request())).status, 400);
    assert.equal((await POST(request())).status, 403);
    assert.equal(calls.includes("hostal_public_create_request"), false);
});

test("real Turnstile path requires the exact WEB hostname; dummy/foreign success is insufficient", async () => {
    mock.method(globalThis, "fetch", async () => Response.json({ success: true, hostname: "dummy-key-pass" }));
    assert.equal((await verifyTurnstile("local-fake", "unknown", new URL(P.web).hostname)).status, "rechazado");
    assert.equal((await verifyTurnstile("local-fake", "unknown")).status, "ok");
});

test("exact origin preflight allows only Content-Type and the capability header; no legacy secret, wildcard or credentials", async () => {
    const { OPTIONS } = await load();
    const preflight = (origin: string, headers: string) => new Request(P.panel + P.path, { method: "OPTIONS", headers: {
        origin, "access-control-request-method": "POST", "access-control-request-headers": headers,
    } });
    const ok = await OPTIONS(preflight(P.web, `content-type, ${P.header}`));
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get("access-control-allow-origin"), P.web);
    assert.equal(ok.headers.get("access-control-allow-credentials"), null);
    assert.equal(ok.headers.get("access-control-max-age"), "0");
    assert.equal((await OPTIONS(preflight(P.web, "content-type, x-lb-test-auth"))).status, 403);
    assert.equal((await OPTIONS(preflight("https://loretobelen-web-other.vercel.app", P.header))).status, 403);
    assert.equal(directCors(request(form, { origin: "https://evil.invalid" }))["Access-Control-Allow-Origin"], undefined);
});

test("production guard cannot be bypassed even if feature and commercial flag are accidentally enabled", async () => {
    process.env.VERCEL_ENV = "production"; process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = "true";
    const { POST } = await load();
    const res = await POST(request());
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(calls, []);
});

test("private issuer rejects cross-origin/production and requires an active superadmin", async () => {
    const { POST } = await import("../src/app/api/testing/direct-authorization/route");
    const issuer = (origin: string = P.panel) => new Request(P.panel + "/api/testing/direct-authorization", {
        method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ request: form }),
    });
    assert.equal((await POST(issuer(P.web))).status, 404);
    assert.equal((await POST(issuer())).status, 403);
    process.env.VERCEL_ENV = "production"; authRole = "superadmin";
    assert.equal((await POST(issuer())).status, 404);
    assert.deepEqual(calls, []);
});

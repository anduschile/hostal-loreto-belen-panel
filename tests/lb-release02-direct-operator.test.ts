import { test, before, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { DIRECT_TEST as P } from "../src/lib/public-api/directTest";
import { DIRECT_HUMAN_PROTOCOL as protocol, DIRECT_OPERATOR_SCRIPT, directOperatorPage } from "../src/lib/public-api/directOperator";

const requestId = "00000000-0000-4000-8000-000000000001";
const form = {
    check_in: "2027-01-25", check_out: "2027-01-27", room_type: "doble", adults: 2, children: 0,
    full_name: "PRUEBA LB-RELEASE-02 <untrusted-markup>", email: "lb-release02.local@example.invalid",
    accepted_nightly_rate_clp: 108000, idempotency_key: "00000000-0000-4000-8000-000000000002",
    phone: " +56 9 1111 2222 ", website: "",
};
const env = {
    LB_DIRECT_TEST_ENABLED: "true", VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: P.branch,
    NEXT_PUBLIC_SUPABASE_URL: P.database, PUBLIC_API_SEND_EMAILS: "false", QUOTES_EMAIL_MODE: "off",
    LB_ICAL_SYNC: "0", TURNSTILE_SECRET_KEY: "unused-local-fixture",
};
let role = "none", rpcCalls = 0;
before(() => {
    mock.module(new URL("../src/lib/auth/server.ts", import.meta.url).href, { namedExports: {
        requireRole: async (roles: string[]) => {
            assert.deepEqual(roles, ["superadmin"]);
            return role === "superadmin" ? { user: { id: "local-operator" }, role } :
                { response: Response.json({ error: "forbidden" }, { status: 403 }) };
        },
    } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: {
        createClient: () => { rpcCalls++; throw new Error("GET must never create or consume a grant"); },
    } });
});
beforeEach(() => {
    for (const key of [...Object.keys(env), "PUBLIC_API_RESERVATION_REQUESTS_ENABLED", "LB_WEB67A_TEST_AUTH_TOKEN"]) delete process.env[key];
    Object.assign(process.env, env); role = "none"; rpcCalls = 0;
});

test("private GET requires B isolation, exact URL without query and active superadmin", async () => {
    const { GET } = await import("../src/app/api/testing/direct-authorization/route");
    const req = (url = P.panel + "/api/testing/direct-authorization") => new Request(url);
    assert.equal((await GET(req())).status, 403);
    role = "superadmin";
    assert.equal((await GET(req(P.panel + "/api/testing/direct-authorization?request=forbidden"))).status, 404);
    assert.equal((await GET(req("https://example.invalid/api/testing/direct-authorization"))).status, 404);
    process.env.LB_DIRECT_TEST_ENABLED = "false";
    assert.equal((await GET(req())).status, 404);
    process.env.LB_DIRECT_TEST_ENABLED = "true"; process.env.VERCEL_ENV = "production";
    assert.equal((await GET(req())).status, 404);
    process.env.VERCEL_ENV = "preview";
    const response = await GET(req());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.match(response.headers.get("cache-control")!, /no-store/);
    assert.match(await response.text(), /Autorizar este formulario una vez/);
    assert.equal(rpcCalls, 0);
});

test("private document uses per-response CSP nonces, no external scripts or capability fields", () => {
    const first = directOperatorPage(), second = directOperatorPage();
    assert.notEqual(first.headers["Content-Security-Policy"], second.headers["Content-Security-Policy"]);
    const nonce = /script-src 'nonce-([^']+)'/.exec(first.headers["Content-Security-Policy"])![1];
    assert.ok(first.html.includes('<script nonce="' + nonce + '">'));
    assert.match(first.headers["Content-Security-Policy"], /connect-src 'self'/);
    assert.match(first.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
    assert.equal(first.headers["X-Frame-Options"], "DENY");
    assert.equal(first.headers["Referrer-Policy"], "no-referrer");
    assert.doesNotMatch(first.html, /<input|<script[^>]+src=|console\.|localStorage|sessionStorage|clipboard/);
});

type Message = { protocol: string; type: string; request_id?: string; [key: string]: unknown };
function operator(options: { noPeer?: boolean; child?: boolean; origin?: string;
    fetch?: typeof fetch } = {}) {
    const elements: Record<string, { textContent: string; disabled: boolean; listeners: Record<string, (event: unknown) => unknown> }> = {};
    for (const id of ["status", "summary", "authorize", "cancel"]) elements[id] = { textContent: "", disabled: false, listeners: {} };
    const windowListeners: Record<string, (event: unknown) => void> = {};
    const sent: Array<{ message: Message; origin: string }> = [];
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const timers: Array<() => void> = [];
    const peer = { closed: false, postMessage: (message: Message, origin: string) => sent.push({ message, origin }) };
    const win: Record<string, unknown> = {
        opener: options.noPeer ? null : peer,
        addEventListener: (name: string, listener: (event: unknown) => void) => { windowListeners[name] = listener; },
        setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout: () => {},
    };
    win.top = options.child ? {} : win;
    for (const key of ["localStorage", "sessionStorage"]) Object.defineProperty(win, key, { get() { throw new Error("persistent storage forbidden"); } });
    for (const element of Object.values(elements)) {
        Object.assign(element, { addEventListener: (name: string, listener: (event: unknown) => unknown) => { element.listeners[name] = listener; } });
    }
    vm.runInNewContext(DIRECT_OPERATOR_SCRIPT, {
        config: { panel: P.panel, web: P.web, endpoint: "/api/testing/direct-authorization", protocol },
        window: win, document: { getElementById: (id: string) => elements[id] },
        location: { origin: options.origin ?? P.panel, search: "", hash: "" },
        AbortController,
        fetch: async (url: string, init: RequestInit) => {
            requests.push({ url, init });
            return options.fetch ? options.fetch(url, init) : Response.json({ error: "not-issued-local-test" }, { status: 409 });
        },
        console: new Proxy({}, { get() { throw new Error("console forbidden"); } }),
    });
    const message = (type: string, extra: Record<string, unknown> = {}, origin: string = P.web, source: unknown = peer) => {
        windowListeners.message?.({ origin, source, data: { protocol, type, request_id: requestId, ...extra } });
    };
    const click = (id = "authorize", trusted = true) => elements[id].listeners.click?.({ isTrusted: trusted });
    return { elements, sent, requests, timers, peer, message, click, windowListeners };
}

test("no opener, child frame or foreign operator origin cannot send ready or issue", () => {
    for (const options of [{ noPeer: true }, { child: true }, { origin: "https://example.invalid" }]) {
        const ui = operator(options);
        assert.equal(ui.sent.length, 0); assert.equal(ui.requests.length, 0);
        assert.equal(ui.elements.authorize.disabled, true);
    }
});

test("preparation accepts only pinned source/origin and never issues automatically", async () => {
    const ui = operator();
    assert.deepEqual(JSON.parse(JSON.stringify(ui.sent[0])), { message: { protocol, type: "ready" }, origin: P.web });
    ui.message("prepare", { request: form }, "https://example.invalid");
    ui.message("prepare", { request: form }, P.web, {});
    assert.equal(ui.elements.summary.textContent, "");
    ui.message("prepare", { request: form });
    assert.deepEqual(JSON.parse(ui.elements.summary.textContent), form);
    assert.equal(ui.elements.authorize.disabled, true);
    await ui.click(); assert.equal(ui.requests.length, 0);
    ui.message("widget-ready", { success: true });
    assert.equal(ui.elements.authorize.disabled, false);
    await ui.click("authorize", false); assert.equal(ui.requests.length, 0);
});

test("trusted issue is one POST with exact frozen form; grant travels once only in pinned message", async () => {
    // Public local response fixture, never a real capability or Turnstile token.
    const authorization = "a".repeat(64);
    const ui = operator({ fetch: async () => Response.json({ authorization, expires_at: "2027-01-01T00:00:00Z" }, { status: 201 }) });
    ui.message("prepare", { request: form }); ui.message("widget-ready", { success: true });
    const first = ui.click(), second = ui.click();
    await first; await second;
    assert.equal(ui.requests.length, 1);
    const { url, init } = ui.requests[0];
    assert.equal(url, "/api/testing/direct-authorization");
    assert.equal(init.method, "POST"); assert.equal(init.credentials, "same-origin");
    assert.equal(init.redirect, "error"); assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(init.body as string), { request: form, ttl_seconds: 300 });
    const grants = ui.sent.filter(x => x.message.type === "authorization");
    assert.equal(grants.length, 1); assert.equal(grants[0].origin, P.web);
    assert.deepEqual(JSON.parse(JSON.stringify(grants[0].message)), { protocol, type: "authorization", request_id: requestId, authorization, expires_at: "2027-01-01T00:00:00Z" });
    assert.ok(Object.values(ui.elements).every(e => !e.textContent.includes(authorization)));
    assert.equal(ui.elements.summary.textContent, "");
});

test("wrong request, non-synthetic identity or unexpected fields stop before any issuance", async () => {
    for (const request of [{ ...form, email: "guest@example.org" }, { ...form, full_name: "Guest" },
        { ...form, turnstile_token: null }, { ...form, authorization: null }, { ...form, notes: {} }]) {
        const ui = operator(); ui.message("prepare", { request });
        ui.message("widget-ready", { success: true }); await ui.click();
        assert.equal(ui.requests.length, 0);
        assert.equal(ui.elements.authorize.disabled, true);
    }
});

test("a second preparation is terminal; mismatched readiness cannot authorize", async () => {
    const ui = operator(); ui.message("prepare", { request: form });
    ui.message("widget-ready", { success: true, request_id: "00000000-0000-4000-8000-000000000099" });
    await ui.click(); assert.equal(ui.requests.length, 0);
    ui.message("prepare", { request: { ...form, adults: 3 } });
    ui.message("widget-ready", { success: true }); await ui.click();
    assert.equal(ui.requests.length, 0); assert.equal(ui.elements.summary.textContent, "");
});

test("failure or timer spends the attempt without retry; cancel drops an in-flight response", async () => {
    const failed = operator(); failed.message("prepare", { request: form }); failed.message("widget-ready", { success: true });
    await failed.click(); await failed.click(); assert.equal(failed.requests.length, 1);
    assert.equal(failed.elements.authorize.disabled, true);
    let resolve!: (value: Response) => void;
    const pending = operator({ fetch: () => new Promise<Response>(r => { resolve = r; }) });
    pending.message("prepare", { request: form }); pending.message("widget-ready", { success: true });
    const run = pending.click(); pending.timers[0]();
    assert.equal(pending.requests[0].init.signal?.aborted, true);
    resolve(Response.json({ authorization: "b".repeat(64), expires_at: "2027-01-01T00:00:00Z" }, { status: 201 }));
    await run;
    assert.equal(pending.sent.filter(x => x.message.type === "authorization").length, 0);
    await pending.click(); assert.equal(pending.requests.length, 1);
});

test("cancel/pagehide terminates the human flow and never invokes another endpoint", async () => {
    const ui = operator(); ui.message("prepare", { request: form });
    ui.message("abort", { reason: "widget-failed" });
    ui.message("widget-ready", { success: true }); await ui.click();
    assert.equal(ui.requests.length, 0);
    const closing = operator(); closing.message("prepare", { request: form });
    closing.windowListeners.pagehide({});
    assert.equal(closing.sent.at(-1)?.message.reason, "operator-closed");
    await closing.click(); assert.equal(closing.requests.length, 0);
    const lostPeer = operator(); lostPeer.message("prepare", { request: form });
    lostPeer.message("widget-ready", { success: true }); lostPeer.peer.closed = true;
    await lostPeer.click(); assert.equal(lostPeer.requests.length, 0);
});

import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { GET } from "../src/app/api/public/testing-runtime-attestation/route";

const fixture = {
    VERCEL_PROJECT_ID: "prj_efWO6U4e3bNZ4xpc12d0HmVwjMN7", VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "testing/lb-release02-direct", VERCEL_URL: "hostal-loreto-belen-panel-local1234-joseurraira-9244s-projects.vercel.app",
    VERCEL_DEPLOYMENT_ID: "dpl_localfixture", VERCEL_GIT_COMMIT_SHA: "a".repeat(40),
    NEXT_PUBLIC_SUPABASE_URL: "https://fswcpfscdanufxqlubut.supabase.co", LB_DIRECT_TEST_ENABLED: "false",
    PUBLIC_API_RESERVATION_REQUESTS_ENABLED: "false", PUBLIC_API_SEND_EMAILS: "false", QUOTES_EMAIL_MODE: "off", LB_ICAL_SYNC: "0",
};
const controlled = [...Object.keys(fixture), "LB_WEB67A_TEST_AUTH_TOKEN"];
let saved: Record<string, string | undefined>;
const req = (origin = `https://${fixture.VERCEL_URL}`, suffix = "") => new Request(origin + "/api/public/testing-runtime-attestation" + suffix);

beforeEach(() => {
    saved = Object.fromEntries(controlled.map(key => [key, process.env[key]]));
    controlled.forEach(key => delete process.env[key]);
    Object.assign(process.env, fixture);
    mock.method(globalThis, "fetch", () => { throw new Error("Network forbidden in attestation"); });
});
afterEach(() => {
    for (const key of controlled) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
    mock.restoreAll();
});

test("closed configuration returns only pinned identity and boolean controls, without caching/CORS/cookies", async () => {
    const response = await GET(req());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["controls", "identity"]);
    assert.deepEqual(body.identity, { deployment_id: fixture.VERCEL_DEPLOYMENT_ID, commit_sha: fixture.VERCEL_GIT_COMMIT_SHA });
    assert.equal(Object.keys(body.controls).length, 10);
    assert.ok(Object.values(body.controls).every(value => value === true));
    assert.equal((globalThis.fetch as unknown as { mock: { callCount(): number } }).mock.callCount(), 0);
});

const comparisons = {
    NEXT_PUBLIC_SUPABASE_URL: "testing_database_url_exact", LB_DIRECT_TEST_ENABLED: "b_disabled_exact",
    PUBLIC_API_RESERVATION_REQUESTS_ENABLED: "commercial_guard_closed_exact", PUBLIC_API_SEND_EMAILS: "public_emails_disabled_exact",
    QUOTES_EMAIL_MODE: "quote_emails_off_exact", LB_ICAL_SYNC: "ical_disabled_exact",
};
for (const [key, control] of Object.entries(comparisons)) {
    for (const value of [undefined, "", "true", "1", "live", "FALSE", "unexpected-sensitive-fixture"]) {
        test(`${control}: incorrect or missing ${JSON.stringify(value)} fails individually`, async () => {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
            const response = await GET(req());
            assert.equal(response.status, 200);
            const { controls } = await response.json();
            assert.equal(controls[control], false); assert.equal(controls.all_required_controls_pass, false);
            for (const [name, result] of Object.entries(controls)) {
                if (name !== control && name !== "all_required_controls_pass") assert.equal(result, true);
            }
        });
    }
}

test("legacy token must be absent, including when configured empty; response exposes no secrets", async () => {
    const secrets = ["SUPABASE_SERVICE_ROLE_KEY", "TURNSTILE_SECRET_KEY", "RESEND_API_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"];
    const previous = secrets.map(key => process.env[key]);
    try {
        secrets.forEach(key => Object.defineProperty(process.env, key, { value: "secret-local-fixture", configurable: true, writable: true, enumerable: true }));
        for (const value of ["", "secret-local-fixture"]) {
            process.env.LB_WEB67A_TEST_AUTH_TOKEN = value;
            const response = await GET(req()); const text = await response.text(); const { controls } = JSON.parse(text);
            assert.equal(controls.legacy_token_absent, false); assert.equal(controls.all_required_controls_pass, false);
            assert.ok(Object.values(controls).every(value => typeof value === "boolean"));
            for (const forbidden of [...secrets, "secret-local-fixture", fixture.NEXT_PUBLIC_SUPABASE_URL, fixture.VERCEL_PROJECT_ID]) assert.ok(!text.includes(forbidden));
        }
    } finally {
        secrets.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    }
});

for (const key of ["VERCEL_PROJECT_ID", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "VERCEL_URL", "VERCEL_DEPLOYMENT_ID", "VERCEL_GIT_COMMIT_SHA"]) {
    for (const value of [undefined, "", "unauthorized"]) {
        test(`404 for missing or invalid isolation/identity: ${key} ${JSON.stringify(value)}`, async () => {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
            const response = await GET(req()); assert.equal(response.status, 404);
            assert.deepEqual(await response.json(), { error: "no_encontrado" });
            assert.equal(response.headers.get("cache-control"), "private, no-store");
        });
    }
}

test("production, alternate branch, custom/branch aliases, HTTP, port and queries fail closed", async () => {
    process.env.VERCEL_ENV = "production"; assert.equal((await GET(req())).status, 404);
    process.env.VERCEL_ENV = "preview"; process.env.VERCEL_GIT_COMMIT_REF = "master";
    assert.equal((await GET(req())).status, 404); process.env.VERCEL_GIT_COMMIT_REF = fixture.VERCEL_GIT_COMMIT_REF;
    for (const origin of ["https://reservaslb-testing.anduschile.com", "https://example.invalid", `http://${fixture.VERCEL_URL}`, `https://${fixture.VERCEL_URL}:8443`,
        "https://hostal-loreto-belen-panel-git-d6a109-joseurraira-9244s-projects.vercel.app"]) {
        const request = new Request(origin + "/api/public/testing-runtime-attestation", { headers: { "X-Forwarded-Host": fixture.VERCEL_URL, Host: fixture.VERCEL_URL } });
        assert.equal((await GET(request)).status, 404);
    }
    assert.equal((await GET(req(undefined, "?variable=secret"))).status, 404);
    process.env.VERCEL_URL = "reservaslb-testing.anduschile.com";
    assert.equal((await GET(req("https://reservaslb-testing.anduschile.com"))).status, 404);
});

test("each GET observes current server flags; no cached favorable response", async () => {
    assert.equal((await (await GET(req())).json()).controls.all_required_controls_pass, true);
    process.env.LB_DIRECT_TEST_ENABLED = "true";
    assert.equal((await (await GET(req())).json()).controls.b_disabled_exact, false);
});

test("route has no imports or operational/network/storage calls; static Supabase access matches actual consumer", () => {
    const path = new URL("../src/app/api/public/testing-runtime-attestation/route.ts", import.meta.url);
    const source = readFileSync(path, "utf8");
    const ast = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true);
    const callNames: string[] = [];
    function visit(node: ts.Node) {
        assert.ok(!ts.isImportDeclaration(node) && !ts.isImportEqualsDeclaration(node));
        if (ts.isCallExpression(node)) callNames.push(node.expression.getText(ast));
        ts.forEachChild(node, visit);
    }
    visit(ast);
    const allowed = ["Object.prototype.hasOwnProperty.call", "Object.values", "Object.values(controls).every", "Response.json"];
    assert.ok(callNames.every(name => allowed.includes(name) || name.endsWith(".test")), callNames.join(", "));
    assert.match(source, /process\.env\.NEXT_PUBLIC_SUPABASE_URL ===/);
    assert.match(readFileSync(new URL("../src/lib/supabase/server.ts", import.meta.url), "utf8"), /const url = process\.env\.NEXT_PUBLIC_SUPABASE_URL;/);
    assert.match(source, /dynamic = "force-dynamic"/);
});

// LB-COT-02: página pública de cotización (datos ficticios): cerrada por omisión, sin caché ni indexación,
// excepción de middleware mínima y módulos nuevos sin dependencia de Supabase.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");

before(() => {
    mock.module("next/navigation", { namedExports: { notFound: () => { throw new Error("NOT_FOUND"); }, redirect: (t: string) => { throw new Error("REDIRECT:" + t); } } });
});

function matcher() {
    const m = read("src/middleware.ts").match(/matcher:\s*\[\s*"((?:[^"\\]|\\.)*)"/);
    assert.ok(m);
    return new RegExp("^" + JSON.parse(`"${m[1]}"`) + "$");
}

test("middleware: solo /cotizacion y /cotizacion/<token> quedan abiertos; lo privado sigue protegido", () => {
    const re = matcher();
    for (const open of ["/cotizacion", "/cotizacion/", "/cotizacion/abc", "/cotizacion/demo-vigente"]) assert.equal(re.test(open), false, `${open} debería estar abierto`);
    for (const closed of ["/cotizaciones", "/cotizacionx/abc", "/panel/cotizaciones", "/panel/cotizaciones/1", "/panel/cotizacion/abc", "/api/quotes", "/api/quotes/1/send", "/api/cotizacion/abc", "/panel", "/login/../panel", "/x/cotizacion/abc"]) {
        if (closed === "/login/../panel") continue; // las rutas se normalizan antes del middleware
        assert.equal(re.test(closed), true, `${closed} debería estar protegido`);
    }
    // las excepciones previas siguen intactas
    for (const open of ["/login", "/api/public/availability"]) assert.equal(re.test(open), false);
    for (const closed of ["/api/publicfoo", "/api/users", "/api/me", "/"]) assert.equal(re.test(closed), true);
});

test("página: sin QUOTE_PUBLIC_DEMO responde 404 a cualquier token (cerrada por omisión)", async () => {
    delete process.env.QUOTE_PUBLIC_DEMO;
    const { default: Page } = await import("../src/app/cotizacion/[token]/page");
    for (const t of ["demo-vigente", "cualquier-cosa", "A".repeat(43)]) await assert.rejects(() => Page({ params: Promise.resolve({ token: t }) }), /NOT_FOUND/);
});

test("página: con la bandera solo sirve escenarios ficticios conocidos; el resto 404", async () => {
    process.env.QUOTE_PUBLIC_DEMO = "1";
    try {
        const { default: Page } = await import("../src/app/cotizacion/[token]/page");
        const el: any = await Page({ params: Promise.resolve({ token: "demo-vigente" }) });
        assert.equal(el.props.demoScenario, "demo-vigente");
        assert.equal(el.props.view.state, "pendiente");
        assert.match(el.props.view.company_name, /Ficticia/);
        for (const t of ["A".repeat(43), "__proto__", "constructor", "hasOwnProperty", "demo-otra"]) await assert.rejects(() => Page({ params: Promise.resolve({ token: t }) }), /NOT_FOUND/, t);
    } finally { delete process.env.QUOTE_PUBLIC_DEMO; }
});

test("escenarios ficticios: vigente, aceptada, rechazada, vencida; sin datos personales en la vista", async () => {
    const { demoPublicView, simulateDecision } = await import("../src/lib/quotes/demoFixtures");
    assert.deepEqual(["demo-vigente", "demo-aceptada", "demo-rechazada", "demo-vencida", "demo-conflicto"].map((s) => demoPublicView(s as any).state), ["pendiente", "aceptada", "rechazada", "vencida", "pendiente"]);
    const json = JSON.stringify(demoPublicView("demo-vigente"));
    assert.ok(!/ejemplo\.invalid|Persona Ficticia|76\.000/.test(json));
    assert.equal(demoPublicView("demo-vigente").total, 756000);
    assert.deepEqual(simulateDecision("demo-vigente", "aceptar"), { result: "registrada", decision: "aceptar", conversion: "pendiente_asignacion" });
    assert.deepEqual(simulateDecision("demo-conflicto", "aceptar"), { result: "conflicto" });
    assert.deepEqual(simulateDecision("demo-vencida", "aceptar"), { result: "vencida" });
});

test("página privada: noindex, sin referrer y OpenGraph propio; encabezados no-store en next.config", async () => {
    const mod: any = await import("../src/app/cotizacion/[token]/page");
    assert.equal(mod.metadata.robots.index, false);
    assert.equal(mod.metadata.robots.follow, false);
    assert.equal(mod.metadata.referrer, "no-referrer");
    assert.equal(mod.dynamic, "force-dynamic");
    assert.equal(mod.metadata.openGraph.images, undefined);
    const cfg: any = (await import("../next.config")).default;
    const rules = await cfg.headers();
    const h = rules.find((r: any) => r.source === "/cotizacion/:path*");
    assert.ok(h, "faltan encabezados de /cotizacion");
    const map = Object.fromEntries(h.headers.map((x: any) => [x.key, x.value]));
    assert.match(map["Cache-Control"], /no-store/);
    assert.match(map["X-Robots-Tag"], /noindex/);
    assert.equal(map["Referrer-Policy"], "no-referrer");
    assert.equal(map["X-Frame-Options"], "DENY");
});

test("un GET nunca decide: no hay route handlers bajo /cotizacion y el componente de demostración no usa red", () => {
    const walk = (d: string, out: string[] = []) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };
    const files = walk(join(root, "src/app/cotizacion"));
    assert.ok(files.every((f) => !/route\.tsx?$/.test(f)), "no debe haber route.ts bajo /cotizacion (GET con efectos)");
    const page = read("src/app/cotizacion/[token]/page.tsx");
    assert.doesNotMatch(page, /supabase|fetch\(|cookies\(|headers\(|console\./);
    const ui = read("src/components/quotes/QuoteReview.tsx");
    // Único acceso a la red permitido: el POST de la decisión (modo real), con el token en el cuerpo y no en la URL
    assert.equal((ui.match(/fetch\(/g) ?? []).length, 1);
    assert.match(ui, /fetch\("\/api\/public\/quote-decision", \{\s*method: "POST"/);
    assert.doesNotMatch(ui, /XMLHttpRequest|sendBeacon|supabase|localStorage|console\.|gtag|analytics/i);
});

test("motor y lógica pública funcionan sin Supabase ni red (sin importar clientes de base de datos ni correo)", () => {
    for (const f of ["conversion", "stateMachine", "publicToken", "publicQuote", "demoFixtures"]) {
        const src = read(`src/lib/quotes/${f}.ts`);
        assert.doesNotMatch(src, /from "[^"]*(supabase|repository|deps|resend|email)[^"]*"/i, f);
        assert.doesNotMatch(src, /process\.env|fetch\(/, f);
    }
});

test("modo demostración: imposible en producción aunque se copie la variable (NODE_ENV / VERCEL_ENV)", async () => {
    const { demoEnabled, acceptanceEnabled, conversionEnabled } = await import("../src/lib/quotes/acceptanceConfig");
    assert.equal(demoEnabled({ QUOTE_PUBLIC_DEMO: "1" }), true);
    assert.equal(demoEnabled({ QUOTE_PUBLIC_DEMO: "1", NODE_ENV: "production" }), false);
    assert.equal(demoEnabled({ QUOTE_PUBLIC_DEMO: "1", VERCEL_ENV: "production" }), false);
    assert.equal(demoEnabled({ QUOTE_PUBLIC_DEMO: "true" }), false);
    assert.equal(demoEnabled({}), false);
    // aceptación real: exige bandera Y pepper de al menos 16 caracteres
    assert.equal(acceptanceEnabled({}), false);
    assert.equal(acceptanceEnabled({ QUOTE_ACCEPTANCE_ENABLED: "1" }), false);
    assert.equal(acceptanceEnabled({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: "corto" }), false);
    assert.equal(acceptanceEnabled({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: "x".repeat(16) }), true);
    assert.equal(conversionEnabled({}), false);
    assert.equal(conversionEnabled({ QUOTE_CONVERSION_ENABLED: "1" }), true);
    // la página real responde 404 con la demo bajo producción
    process.env.QUOTE_PUBLIC_DEMO = "1"; (process.env as any).NODE_ENV = "production";
    try {
        const { default: Page } = await import("../src/app/cotizacion/[token]/page");
        await assert.rejects(() => Page({ params: Promise.resolve({ token: "demo-vigente" }) }), /NOT_FOUND/);
    } finally { delete process.env.QUOTE_PUBLIC_DEMO; (process.env as any).NODE_ENV = "test"; }
});

test("AuthProvider no se monta en la página pública; el resto de la app lo conserva", async () => {
    const { isPublicPath } = await import("../src/components/auth/AuthBoundary");
    for (const p of ["/cotizacion/abc", "/cotizacion", "/cotizacion/"]) assert.equal(isPublicPath(p), true, p);
    for (const p of ["/login", "/panel", "/panel/cotizaciones", "/cotizaciones", "/cotizacionx/abc", "/api/me", "/", null, undefined]) assert.equal(isPublicPath(p as any), false, String(p));
    const layout = read("src/app/layout.tsx");
    assert.match(layout, /<AuthBoundary>/); assert.doesNotMatch(layout, /<AuthProvider>/);
    const boundary = read("src/components/auth/AuthBoundary.tsx");
    assert.match(boundary, /isPublicPath\(pathname\)\) return <>\{children\}<\/>/);
    // la página pública y su componente no usan el contexto de autenticación ni /api/me
    assert.doesNotMatch(read("src/components/quotes/QuoteReview.tsx") + read("src/app/cotizacion/[token]/page.tsx"), /useAuth|AuthContext|\/api\/me|supabase\.auth/);
});

// LB-COT-02 (2.ª intervención): aceptación electrónica con repositorios EN MEMORIA (nada toca Supabase ni envía correos).
// La semántica transaccional real (bloqueos, atomicidad) se prueba en la base aislada: tests/db/run.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuote, sendQuote, type QuoteDeps, type QuoteRow, type SendEmailParams } from "../src/lib/quotes/service";
import { makeLinkProvider, handleDecisionRequest, createRateLimiter, MAX_BODY_BYTES, type DecisionHttpRequest, type DecisionHttpDeps } from "../src/lib/quotes/acceptance";
import { createMemoryStore } from "../src/lib/quotes/memoryStore";
import { loadPublicView, processPublicDecision } from "../src/lib/quotes/publicQuote";
import { hashToken, isWellFormedToken } from "../src/lib/quotes/publicToken";
import type { RateTable } from "../src/lib/quotes/calc";

const PEPPER = "pimienta-de-prueba-0123456789";
const rates: RateTable = { single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 };
const input = { company_name: "Empresa Ficticia", contact_email: "ana@example.invalid", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble" as const, rooms: 1 }] };

function world(clock = { now: new Date("2026-12-01T15:00:00Z") }) {
    const quotes = new Map<number, QuoteRow>(); const sent: SendEmailParams[] = []; let n = 0;
    const store = createMemoryStore(quotes, () => clock.now);
    const link = makeLinkProvider({ repo: store, baseUrl: "https://app.example.invalid", pepper: PEPPER });
    const deps: QuoteDeps = {
        now: () => clock.now,
        repo: {
            getRates: async () => rates,
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: n } as QuoteRow; quotes.set(q.id, q); return q; },
            getQuote: async (id) => quotes.get(id) ?? null,
            updateQuote: async (id, p, o) => { const cur = quotes.get(id)!; if (o?.expectStatus && cur.status !== o.expectStatus) return null; const q = { ...cur, ...p }; quotes.set(id, q); return q; },
            deleteQuote: async () => {},
        },
        renderPdf: async () => Buffer.from("%PDF"),
        sendEmail: async (p) => { sent.push(p); return { simulated: false, providerMessageId: "re_1" }; },
        ...link,
    };
    return { deps, store, quotes, sent, clock };
}
const tokenOf = (url: string) => url.split("/cotizacion/")[1];

// ---------- emisión de enlaces ----------
test("el envío emite un token nuevo: solo se guarda su hash, ligado a versión y vigencia; la URL solo lleva el token", async () => {
    const { deps, store, sent } = world();
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    const url = sent[0].reviewUrl!; const tok = tokenOf(url);
    assert.ok(isWellFormedToken(tok)); assert.equal(url, `https://app.example.invalid/cotizacion/${tok}`);
    assert.equal(store.tokens.length, 1);
    assert.equal(store.tokens[0].token_hash, hashToken(tok, PEPPER)); assert.notEqual(store.tokens[0].token_hash, tok);
    assert.ok(!JSON.stringify(store.tokens).includes(tok), "el token no se almacena en claro");
    assert.doesNotMatch(url, /ana@|Ficticia|COT-|\?/); // sin correo, empresa, número ni parámetros
});

test("reenvío: el enlace nuevo reemplaza al anterior; si el correo falla o es simulado, el nuevo se revoca y el anterior sigue vivo", async () => {
    const { deps, store, sent } = world();
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    const t1 = tokenOf(sent[0].reviewUrl!);
    await sendQuote(deps, q.id); // reenvío real
    const t2 = tokenOf(sent[1].reviewUrl!);
    assert.notEqual(t1, t2);
    assert.ok(store.tokens[0].revoked_at, "el anterior quedó revocado"); assert.equal(store.tokens[1].revoked_at, null);
    // correo con error: el token recién emitido se revoca
    deps.sendEmail = async () => { throw new Error("proveedor caído"); };
    await assert.rejects(() => sendQuote(deps, q.id), /proveedor caído/);
    assert.equal(store.tokens.length, 3); assert.ok(store.tokens[2].revoked_at); assert.equal(store.tokens[1].revoked_at, null, "el vigente no se tocó");
    // simulado
    deps.sendEmail = async () => ({ simulated: true });
    await sendQuote(deps, q.id);
    assert.ok(store.tokens[3].revoked_at); assert.equal(store.tokens[1].revoked_at, null);
});

test("una cotización aceptada NO recibe enlace nuevo (no se puede decidir otra vez)", async () => {
    const { deps, store, sent, quotes } = world();
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    quotes.set(q.id, { ...quotes.get(q.id)!, status: "aceptada" });
    const before = store.tokens.length;
    await sendQuote(deps, q.id);
    assert.equal(store.tokens.length, before); assert.equal(sent[1].reviewUrl, undefined);
});

// ---------- GET: lectura sin efectos ----------
test("GET sin efectos: abrir el enlace (también por escáneres) no consume el token ni cambia el estado", async () => {
    const { deps, store, sent, quotes } = world();
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    const tok = tokenOf(sent[0].reviewUrl!);
    const snapshot = JSON.stringify([quotes.get(q.id), store.tokens, store.events]);
    for (let i = 0; i < 5; i++) {
        const v = await loadPublicView({ store, pepper: PEPPER, now: () => deps.now!() }, tok);
        assert.equal(v?.state, "pendiente");
    }
    assert.equal(JSON.stringify([quotes.get(q.id), store.tokens, store.events]), snapshot);
    assert.equal(store.tokens[0].used_at, null);
});

test("vista pública: token malo/desconocido/revocado => null (404 indistinguible); versión cambiada => no disponible; sin datos personales", async () => {
    const { deps, store, sent, quotes } = world();
    const q = await createQuote(deps, { ...input, contact_name: "Persona Ficticia", company_rut: "76.000.000-0" });
    await sendQuote(deps, q.id);
    const tok = tokenOf(sent[0].reviewUrl!);
    const d = { store, pepper: PEPPER, now: () => deps.now!() };
    assert.equal(await loadPublicView(d, "corto"), null);
    assert.equal(await loadPublicView(d, "A".repeat(43)), null);
    const v = await loadPublicView(d, tok);
    assert.ok(v, "hay vista"); assert.doesNotMatch(JSON.stringify(v), /ana@|Persona Ficticia|76\.000|"id"|contact_/);
    // el contenido cambia después de emitir el enlace (no debería poder, pero si ocurre: no se muestra como vigente)
    quotes.set(q.id, { ...quotes.get(q.id)!, total: 1 });
    const alt = await loadPublicView(d, tok);
    assert.ok(alt === null || alt.state === "no_disponible", "importes que ya no cuadran con lo enviado: no se sirve como vigente");
    quotes.set(q.id, { ...quotes.get(q.id)!, total: q.total });
    store.tokens[0].revoked_at = "2026-12-02T00:00:00Z";
    assert.equal(await loadPublicView(d, tok), null);
});

// ---------- manejador HTTP del POST ----------
function req(body: unknown, over: Partial<{ method: string; headers: Record<string, string>; raw: string; big: boolean }> = {}): DecisionHttpRequest {
    const h: Record<string, string> = { origin: "https://app.example.invalid", "content-type": "application/json", "x-forwarded-for": "203.0.113.9, 10.0.0.1", "user-agent": "Mozilla/5.0 prueba", ...(over.headers ?? {}) };
    const text = over.raw ?? JSON.stringify(body);
    return { method: over.method ?? "POST", header: (n) => h[n.toLowerCase()] ?? null, readBody: async (max) => (Buffer.byteLength(text) > max ? null : text) };
}
async function ready() {
    const w = world(); const q = await createQuote(w.deps, input); await sendQuote(w.deps, q.id);
    const tok = tokenOf(w.sent[0].reviewUrl!);
    const http: DecisionHttpDeps = { store: w.store, pepper: PEPPER, allowedOrigins: ["https://app.example.invalid"], now: () => w.clock.now, allow: createRateLimiter(100, 60_000) };
    return { ...w, q, tok, http };
}

test("POST: GET/PUT/DELETE => 405; otro origen => 403; sin JSON => 415; cuerpo grande => 413; JSON inválido => 400", async () => {
    const { tok, http, quotes, q } = await ready();
    for (const m of ["GET", "PUT", "DELETE", "PATCH", "HEAD"]) assert.equal((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }, { method: m }), http)).status, 405, m);
    assert.equal((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }, { headers: { origin: "https://malo.invalid" } }), http)).status, 403);
    assert.equal((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }, { headers: { origin: "" , "sec-fetch-site": "cross-site" } }), http)).status, 403);
    assert.equal((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }, { headers: { "content-type": "text/plain" } }), http)).status, 415);
    assert.equal((await handleDecisionRequest(req(null, { raw: "x".repeat(MAX_BODY_BYTES + 1) }), http)).status, 413);
    assert.equal((await handleDecisionRequest(req(null, { raw: "{no json" }), http)).status, 400);
    assert.equal((await handleDecisionRequest(req(null, { raw: "[1,2]" }), http)).status, 400);
    assert.equal(quotes.get(q.id)!.status, "enviada", "nada de lo anterior decidió algo");
});

test("POST: el navegador NO puede aportar importes, estados, ids de reserva ni asignaciones (clave desconocida => 400, sin efecto)", async () => {
    const { tok, http, quotes, q, store } = await ready();
    for (const extra of [{ total: 1 }, { net: 1 }, { status: "aceptada" }, { reservation_id: 5 }, { room_id: 3 }, { assignments: {} }, { quote_id: 1 }, { conversion_status: "reservas_generadas" }]) {
        const r = await handleDecisionRequest(req({ token: tok, decision: "aceptar", ...extra }), http);
        assert.equal(r.status, 400, JSON.stringify(extra));
    }
    assert.equal(quotes.get(q.id)!.status, "enviada"); assert.equal(store.tokens[0].used_at, null);
    assert.equal(quotes.get(q.id)!.total, q.total);
});

test("POST: aceptación registrada; origen con huellas (no IP ni agente en claro); doble aceptación idempotente; rechazar después no cambia nada", async () => {
    const { tok, http, store, quotes, q } = await ready();
    const r = await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http);
    assert.deepEqual([r.status, r.body], [200, { result: "registrada", decision: "aceptar" }]);
    assert.equal(quotes.get(q.id)!.status, "aceptada"); assert.equal(quotes.get(q.id)!.accepted_via, "cliente"); assert.equal(quotes.get(q.id)!.conversion_status, "pendiente_asignacion");
    const d = store.decisions[0];
    assert.match(d.origin.ip_hash!, /^[0-9a-f]{32}$/); assert.match(d.origin.ua_hash!, /^[0-9a-f]{32}$/);
    assert.ok(!JSON.stringify(store.decisions).includes("203.0.113.9") && !JSON.stringify(store.decisions).includes("Mozilla"));
    assert.deepEqual((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http)).body, { result: "ya_respondida", decision: "aceptar" });
    assert.deepEqual((await handleDecisionRequest(req({ token: tok, decision: "rechazar", reason: "ahora no" }), http)).body, { result: "ya_respondida", decision: "aceptar" });
    assert.equal(store.decisions.length, 1);
    assert.ok(!JSON.stringify(r.body).match(/ana@|Ficticia|total|id/), "la respuesta pública no incluye datos de la cotización");
});

test("POST: token incorrecto, revocado, vencido => respuesta genérica 404 (sin revelar el motivo)", async () => {
    const { tok, http, store, clock } = await ready();
    const bad = await handleDecisionRequest(req({ token: "B".repeat(43), decision: "aceptar" }), http);
    assert.deepEqual([bad.status, bad.body], [404, { result: "invalida" }]);
    assert.equal((await handleDecisionRequest(req({ token: "corto", decision: "aceptar" }), http)).status, 404);
    assert.equal((await handleDecisionRequest(req({ token: tok, decision: "borrar" }), http)).status, 404);
    store.tokens[0].revoked_at = "2026-12-02T00:00:00Z";
    const revoked = await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http);
    assert.deepEqual([revoked.status, revoked.body], [404, { result: "invalida" }], "revocado y desconocido son indistinguibles");
    store.tokens[0].revoked_at = null;
    clock.now = new Date("2026-12-20T15:00:00Z"); // vigencia (hasta 8 dic) superada
    const old = await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http);
    assert.equal(old.body.result === "vencida" || old.body.result === "invalida", true);
});

test("POST: protección contra abuso (límite por huella de IP) responde 429 con Retry-After", async () => {
    const { tok, http } = await ready();
    http.allow = createRateLimiter(3, 60_000);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await handleDecisionRequest(req({ token: "C".repeat(43), decision: "aceptar" }), http)).status);
    assert.deepEqual(codes, [404, 404, 404, 429, 429]);
    assert.equal((await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http)).headers?.["Retry-After"], "60");
});

test("aceptar y rechazar SIMULTÁNEOS: gana uno; el otro recibe «ya respondida»; un solo evento y una sola decisión", async () => {
    for (const order of [["aceptar", "rechazar"], ["rechazar", "aceptar"]] as const) {
        const { tok, http, store, quotes, q } = await ready();
        const [a, b] = await Promise.all(order.map((d) => handleDecisionRequest(req({ token: tok, decision: d }), http)));
        const results = [a.body.result, b.body.result].sort();
        assert.deepEqual(results, ["registrada", "ya_respondida"]);
        assert.equal(store.decisions.length, 1);
        assert.equal(store.events.filter((e) => /_cliente$/.test(e.e.type)).length, 1);
        const winner = a.body.result === "registrada" ? order[0] : order[1];
        assert.equal(quotes.get(q.id)!.status, winner === "aceptar" ? "aceptada" : "rechazada");
        assert.equal((a.body.result === "ya_respondida" ? a : b).body.decision, winner, "el perdedor ve la decisión ganadora");
    }
});

test("rechazo con motivo: se sanea y se recorta; el motivo no aparece en la respuesta", async () => {
    const { tok, http, store } = await ready();
    const r = await handleDecisionRequest(req({ token: tok, decision: "rechazar", reason: "  precio\u0007 alto " + "x".repeat(900) }), http);
    assert.equal(r.status, 200); assert.equal(JSON.stringify(r.body).includes("precio"), false);
    assert.ok(store.decisions[0].reason!.startsWith("precio alto") && store.decisions[0].reason!.length === 500 && !/\u0007/.test(store.decisions[0].reason!));
});

test("modificación de importes desde el navegador: aunque llegue, lo aceptado es lo guardado en el servidor", async () => {
    const { tok, http, quotes, q } = await ready();
    const before = quotes.get(q.id)!.total;
    await handleDecisionRequest(req({ token: tok, decision: "aceptar", total: 1 }), http); // rechazado por clave desconocida
    await handleDecisionRequest(req({ token: tok, decision: "aceptar" }), http);
    assert.equal(quotes.get(q.id)!.total, before);
});

test("processPublicDecision sigue siendo idempotente con la nueva firma del almacén", async () => {
    const { tok, store, clock } = await ready();
    const d = { store, pepper: PEPPER, now: () => clock.now };
    assert.equal((await processPublicDecision(d, { token: tok, decision: "aceptar" })).result, "registrada");
    assert.equal((await processPublicDecision(d, { token: tok, decision: "aceptar" })).result, "ya_respondida");
});

test("la ruta HTTP real: solo POST, cerrada sin bandera, sin tokens en logs", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/app/api/public/quote-decision/route.ts", import.meta.url), "utf8");
    assert.match(src, /export async function POST/);
    assert.doesNotMatch(src, /export (async )?function (GET|PUT|PATCH|DELETE)|console\./);
    assert.match(src, /if \(!acceptanceEnabled\(\)\) return NextResponse\.json\(\{ result: "invalida" \}, \{ status: 404/);
    const rt = readFileSync(new URL("../src/lib/quotes/acceptanceRuntime.ts", import.meta.url), "utf8");
    assert.doesNotMatch(rt, /console\./);
    const { acceptanceEnabled } = await import("../src/lib/quotes/acceptanceConfig");
    delete process.env.QUOTE_ACCEPTANCE_ENABLED;
    assert.equal(acceptanceEnabled(), false);
    const { sendDeps } = await import("../src/lib/quotes/acceptanceRuntime");
    assert.equal(sendDeps().reviewLink, undefined, "sin bandera el envío es exactamente el de siempre (sin enlaces)");
});

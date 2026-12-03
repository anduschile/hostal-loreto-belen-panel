// LB-COT-02: tokens públicos (generación, hash, versión, vigencia, revocación) y decisión del cliente con almacén en memoria.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateToken, hashToken, hashesEqual, isWellFormedToken, quoteVersionHash, checkToken, tokenExpiry, buildReviewUrl, type QuoteTokenRecord } from "../src/lib/quotes/publicToken";
import { processPublicDecision, buildPublicQuoteView, sanitizeReason, ACCEPTANCE_NOTE, type PublicQuoteStore, type PublicDecision } from "../src/lib/quotes/publicQuote";
import type { QuoteRow } from "../src/lib/quotes/service";

const quote = (over: Partial<QuoteRow> = {}): QuoteRow => ({
    id: 1, number: 12, company_id: 3, company_name: "Empresa Ficticia SpA", company_rut: "76.000.000-0", contact_name: "Ana Ficticia", contact_email: "ana@example.com",
    check_in: "2026-12-07", check_out: "2026-12-10",
    lines: [{ occupancy: "doble", rooms: 1, nights: 3, dates: ["2026-12-07", "2026-12-08", "2026-12-09"], rate_override: 50000, rate_with_iva: 60000, passengers: ["Pedro Secreto / Luis Secreto"] }],
    discount_type: "ninguno", discount_value: 0, discount_label: null, gross: 151261, discount: 0, net: 151261, iva: 28739, total: 180000,
    validity_days: 7, valid_until: "2026-12-14", conditions: "Incluye desayuno.\nBaño privado.", notes: null, status: "enviada", sent_at: "2026-12-05T10:00:00Z", ...over,
});

test("token: 256 bits, base64url, único, forma validada", () => {
    const a = generateToken(), b = generateToken();
    assert.notEqual(a, b);
    assert.equal(a.length, 43);
    assert.ok(isWellFormedToken(a));
    for (const bad of ["", "abc", "x".repeat(44), "x".repeat(42) + "!", null, undefined, 123, "../../etc/passwd"]) assert.equal(isWellFormedToken(bad), false);
});

test("hash: determinista, distinto con pepper, no contiene el token, comparación en tiempo constante", () => {
    const t = generateToken();
    assert.equal(hashToken(t), hashToken(t));
    assert.notEqual(hashToken(t), hashToken(t, "pepper"));
    assert.ok(!hashToken(t).includes(t.slice(0, 8)));
    assert.equal(hashToken(t).length, 64);
    assert.ok(hashesEqual(hashToken(t), hashToken(t)));
    assert.equal(hashesEqual(hashToken(t), hashToken(generateToken())), false);
    assert.equal(hashesEqual("", ""), false);
});

test("versión: cambia con lo comercial, no con estado ni contacto; estable ante orden de claves", () => {
    const base = quoteVersionHash(quote());
    assert.equal(quoteVersionHash(quote({ status: "aceptada", contact_email: "otro@example.com", sent_at: null })), base);
    assert.notEqual(quoteVersionHash(quote({ total: 181000 })), base);
    assert.notEqual(quoteVersionHash(quote({ conditions: "Otra." })), base);
    const l = quote().lines[0];
    assert.equal(quoteVersionHash(quote({ lines: [{ ...l }] })), base);
    const reordered = JSON.parse(JSON.stringify(l, ["rate_with_iva", "passengers", "rate_override", "dates", "nights", "rooms", "occupancy"]));
    assert.equal(quoteVersionHash(quote({ lines: [reordered] })), base);
});

const rec = (q: QuoteRow, over: Partial<QuoteTokenRecord> = {}, tok = generateToken()): { tok: string; rec: QuoteTokenRecord } => ({
    tok, rec: { id: 1, quote_id: q.id, token_hash: hashToken(tok), version_hash: quoteVersionHash(q), expires_at: tokenExpiry(q.valid_until!), revoked_at: null, used_at: null, ...over },
});

test("checkToken: válido, expirado, revocado, versión distinta, ya usado, inexistente", () => {
    const q = quote(), now = new Date("2026-12-06T12:00:00Z");
    const { rec: r } = rec(q);
    assert.deepEqual(checkToken(r, quoteVersionHash(q), now), { ok: true });
    assert.deepEqual(checkToken(null, "x", now), { ok: false, reason: "no_encontrado" });
    assert.deepEqual(checkToken({ ...r, revoked_at: "2026-12-06T00:00:00Z" }, quoteVersionHash(q), now), { ok: false, reason: "revocado" });
    assert.deepEqual(checkToken(r, quoteVersionHash(quote({ total: 1 })), now), { ok: false, reason: "version_distinta" });
    assert.deepEqual(checkToken(r, quoteVersionHash(q), new Date("2026-12-20T00:00:00Z")), { ok: false, reason: "expirado" });
    const used = { ...r, used_at: "2026-12-06T01:00:00Z" };
    assert.deepEqual(checkToken(used, quoteVersionHash(q), now), { ok: true }); // ver sí
    assert.deepEqual(checkToken(used, quoteVersionHash(q), now, { forDecision: true }), { ok: false, reason: "ya_usado" });
});

test("enlace: solo el token en la ruta; sin correo, nombre ni número", () => {
    const t = generateToken();
    const u = buildReviewUrl("https://app.example.cl/", t);
    assert.equal(u, `https://app.example.cl/cotizacion/${t}`);
    assert.ok(!/@|COT-|Ficticia|\?/.test(u));
});

// ---------- almacén en memoria ----------
function memStore(q: QuoteRow, tokenRec: QuoteTokenRecord) {
    const st = { quote: q, rec: tokenRec, decided: null as PublicDecision | null, events: 0, reason: null as string | null, conversion: null as string | null };
    const store: PublicQuoteStore = {
        findTokenByHash: async (h) => (h === st.rec.token_hash ? st.rec : null),
        getQuote: async (id) => (id === st.quote.id ? st.quote : null),
        getRecordedDecision: async () => st.decided,
        recordDecision: async (a) => {
            if (st.quote.status !== "enviada" || st.rec.used_at) return false; // compare-and-set
            st.quote = { ...st.quote, status: a.decision === "aceptar" ? "aceptada" : "rechazada" };
            st.rec = { ...st.rec, used_at: a.at };
            st.decided = a.decision; st.events++; st.reason = a.reason; st.conversion = a.conversion;
            return true;
        },
    };
    return { st, store };
}
const NOW = () => new Date("2026-12-06T12:00:00Z");

test("decisión: aceptar registra una vez; repetirla es idempotente (no duplica eventos)", async () => {
    const q = quote(); const { tok, rec: r } = rec(q); const { st, store } = memStore(q, r);
    const a = await processPublicDecision({ store, now: NOW }, { token: tok, decision: "aceptar" });
    assert.deepEqual({ ...a, quote_id: undefined, reason: undefined }, { result: "registrada", decision: "aceptar", conversion: "pendiente_asignacion", quote_id: undefined, reason: undefined });
    const b = await processPublicDecision({ store, now: NOW }, { token: tok, decision: "aceptar" });
    assert.deepEqual(b, { result: "ya_respondida", decision: "aceptar" });
    assert.equal(st.events, 1);
    // intentar la decisión contraria después: informa la respuesta existente, no la cambia
    assert.deepEqual(await processPublicDecision({ store, now: NOW }, { token: tok, decision: "rechazar" }), { result: "ya_respondida", decision: "aceptar" });
    assert.equal(st.quote.status, "aceptada");
});

test("decisión: rechazar guarda motivo saneado y no pide conversión", async () => {
    const q = quote(); const { tok, rec: r } = rec(q); const { st, store } = memStore(q, r);
    const out = await processPublicDecision({ store, now: NOW }, { token: tok, decision: "rechazar", reason: "  Muy caro\u0000\u0007 " + "x".repeat(900) });
    assert.deepEqual({ ...out, quote_id: undefined, reason: undefined }, { result: "registrada", decision: "rechazar", conversion: "sin_reservas", quote_id: undefined, reason: undefined });
    assert.ok(st.reason!.startsWith("Muy caro") && st.reason!.length === 500 && !/[\u0000-\u001f]/.test(st.reason!));
    assert.equal(sanitizeReason("   "), null);
    assert.equal(sanitizeReason({}), null);
});

test("decisión: token inválido, revocado, expirado o mal formado → respuesta genérica «invalida» sin tocar nada", async () => {
    const q = quote(); const { tok, rec: r } = rec(q);
    for (const [label, token, over] of [
        ["mal formado", "corto", {}], ["desconocido", generateToken(), {}], ["revocado", tok, { revoked_at: "2026-12-01T00:00:00Z" }], ["expirado", tok, { expires_at: "2026-12-01T00:00:00Z" }],
    ] as const) {
        const { st, store } = memStore(q, { ...r, ...over });
        assert.deepEqual(await processPublicDecision({ store, now: NOW }, { token, decision: "aceptar" }), { result: "invalida" }, label);
        assert.equal(st.events, 0); assert.equal(st.quote.status, "enviada");
    }
    const { store } = memStore(q, r);
    assert.deepEqual(await processPublicDecision({ store, now: NOW }, { token: tok, decision: "borrar" }), { result: "invalida" });
});

test("decisión: cotización vencida → «vencida»; cotización modificada → «conflicto»", async () => {
    const q = quote({ valid_until: "2026-12-05" }); const { tok, rec: r } = rec(q, { expires_at: "2026-12-30T00:00:00Z" });
    const a = memStore(q, r);
    assert.deepEqual(await processPublicDecision({ store: a.store, now: NOW }, { token: tok, decision: "aceptar" }), { result: "vencida" });
    assert.equal(a.st.events, 0);

    const q2 = quote(); const t2 = rec(q2);
    const b = memStore({ ...q2, total: q2.total + 5000 }, t2.rec);
    assert.deepEqual(await processPublicDecision({ store: b.store, now: NOW }, { token: t2.tok, decision: "aceptar" }), { result: "conflicto" });
});

test("decisión concurrente: dos aceptaciones simultáneas → un solo evento", async () => {
    const q = quote(); const { tok, rec: r } = rec(q); const { st, store } = memStore(q, r);
    const res = await Promise.all([1, 2, 3, 4].map(() => processPublicDecision({ store, now: NOW }, { token: tok, decision: "aceptar" })));
    assert.equal(res.filter((x) => x.result === "registrada").length, 1);
    assert.equal(st.events, 1);
    assert.ok(res.every((x) => x.result === "registrada" || x.result === "ya_respondida" || x.result === "conflicto"));
});

test("decisión: protección frente a abuso (limitador inyectado)", async () => {
    const q = quote(); const { tok, rec: r } = rec(q); const { st, store } = memStore(q, r);
    assert.deepEqual(await processPublicDecision({ store, now: NOW, allow: async () => false }, { token: tok, decision: "aceptar" }), { result: "limitada" });
    assert.equal(st.events, 0);
});

test("vista pública: sin correo, RUT, pasajeros ni ids; no afirma reserva confirmada; refleja vigencia", () => {
    const q = quote();
    const v = buildPublicQuoteView(q, [151261], new Date("2026-12-06T12:00:00Z"));
    const json = JSON.stringify(v);
    for (const secret of ["ana@example.com", "76.000.000-0", "Secreto", "Ana Ficticia", '"id"', "company_id"]) assert.ok(!json.includes(secret), secret);
    assert.equal(v.state, "pendiente");
    assert.equal(v.code, "COT-0012");
    assert.equal(v.total, 180000);
    assert.match(v.acceptance_note, /NO es todavía una reserva confirmada/);
    assert.equal(v.acceptance_note, ACCEPTANCE_NOTE);
    assert.equal(buildPublicQuoteView(q, [1], new Date("2026-12-30T12:00:00Z")).state, "vencida");
    assert.equal(buildPublicQuoteView(quote({ status: "borrador" }), [1]).state, "no_disponible");
    assert.equal(buildPublicQuoteView(quote({ status: "aceptada" }), [1]).state, "aceptada");
});

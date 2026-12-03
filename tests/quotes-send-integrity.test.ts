// LB-COT-02 (correcciones de la revisión independiente): integridad del ENVÍO. Vigencia coherente entre el PDF adjunto, la versión
// ligada al enlace, la cotización guardada, la página pública y el PDF descargable; y concurrencia entre edición, envíos y respuesta del
// cliente. Todo con repositorios en memoria y datos ficticios (los bloqueos reales de la base se prueban en tests/db/run.mjs S13–S15).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuote, sendQuote, updateQuoteDraft, type QuoteDeps, type QuoteRow, type SendEmailParams } from "../src/lib/quotes/service";
import { makeLinkProvider } from "../src/lib/quotes/acceptance";
import { createMemoryStore } from "../src/lib/quotes/memoryStore";
import { loadPublicPdfSource, loadPublicView, processPublicDecision } from "../src/lib/quotes/publicQuote";
import { generateToken, hashToken } from "../src/lib/quotes/publicToken";
import type { QuoteEvent } from "../src/lib/quotes/stateMachine";
import type { RateTable } from "../src/lib/quotes/calc";

const PEPPER = "pimienta-de-prueba-0123456789";
const rates: RateTable = { single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 };
const input = { company_name: "Empresa Ficticia", contact_email: "ana@example.invalid", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble" as const, rooms: 1 }] };
const tokenOf = (p: SendEmailParams) => decodeURIComponent(p.reviewUrl!.split("/").pop()!);

/** Mundo en memoria con marca de versión (updated_at) que cambia en CADA escritura, como la base. */
function world(clock = { now: new Date("2026-12-01T15:00:00Z") }) {
    const quotes = new Map<number, QuoteRow>(); const events: QuoteEvent[] = []; const sent: SendEmailParams[] = []; const pdfs: (string | null)[] = [];
    const calls = { claims: 0, finals: 0, providerCalls: 0 };
    let n = 0, ver = 0;
    const store = createMemoryStore(quotes, () => clock.now);
    const bump = (q: QuoteRow): QuoteRow => ({ ...q, updated_at: `v${++ver}` });
    const hooks: { onProvider?: () => Promise<void>; failFinalWrite?: boolean; providerThrows?: boolean; simulated?: boolean; live?: boolean; onRender?: () => Promise<void> } = {};
    const deps: QuoteDeps = {
        now: () => clock.now,
        emailLive: () => hooks.live ?? true,
        repo: {
            getRates: async () => rates,
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = bump({ ...r, id: ++n, number: n } as QuoteRow); quotes.set(q.id, q); return { ...q }; },
            getQuote: async (id) => (quotes.get(id) ? { ...quotes.get(id)! } : null),
            updateQuote: async (id, p, o) => {
                const cur = quotes.get(id)!;
                const isFinal = Object.keys(p).length > 0 && "sent_at" in p; if (isFinal) calls.finals++; else if (Object.keys(p).length === 0) calls.claims++;
                if (isFinal && hooks.failFinalWrite) throw new Error("conexión con la base interrumpida");
                if (o?.expectStatus && cur.status !== o.expectStatus) return null;
                if (o?.expectUpdatedAt && cur.updated_at !== o.expectUpdatedAt) return null;
                const q = bump({ ...cur, ...p }); quotes.set(id, q); return { ...q };
            },
            deleteQuote: async () => {},
            recordEvent: async (_id, e) => { events.push(e); },
        },
        renderPdf: async (quote) => { await hooks.onRender?.(); pdfs.push(quote.valid_until); return Buffer.from(`%PDF vigencia=${quote.valid_until}`); },
        sendEmail: async (p) => {
            calls.providerCalls++; await hooks.onProvider?.();
            if (hooks.providerThrows) throw new Error("Error enviando email: dominio no verificado");
            const sim = !!hooks.simulated || hooks.live === false; sent.push(p); return { simulated: sim, providerMessageId: sim ? undefined : `re_${sent.length}` };
        },
        ...makeLinkProvider({ repo: store, baseUrl: "https://app.example.invalid", pepper: PEPPER }),
    };
    return { deps, quotes, store, events, sent, pdfs, calls, hooks, clock };
}

// ───────────────────────────── 1. Vigencia del PDF enviado ─────────────────────────────
test("borrador creado 19 días antes: PDF adjunto, versión del enlace, cotización guardada, página pública y PDF descargable comparten la MISMA vigencia", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const w = world(clock);
    const q = await createQuote(w.deps, input);
    assert.equal(q.valid_until, "2026-12-08", "el borrador nace con la vigencia desde su creación");
    clock.now = new Date("2026-12-20T15:00:00Z"); // 19 días después
    await sendQuote(w.deps, q.id);
    const stored = w.quotes.get(q.id)!;
    assert.equal(stored.valid_until, "2026-12-27", "guardada: desde el ENVÍO");
    assert.deepEqual(w.pdfs, ["2026-12-27"], "el PDF del primer envío se renderiza con la vigencia que quedará guardada (no la del borrador)");
    assert.equal(w.sent[0].pdfBuffer.toString(), "%PDF vigencia=2026-12-27", "el adjunto lleva esa vigencia");
    const token = tokenOf(w.sent[0]);
    const view = await loadPublicView({ store: w.store, pepper: PEPPER, now: () => clock.now }, token);
    assert.equal(view?.state, "pendiente", "el enlace corresponde a la versión enviada (la huella usa la vigencia final)");
    assert.equal(view?.valid_until, "2026-12-27", "página pública");
    const src = await loadPublicPdfSource({ store: w.store, pepper: PEPPER, now: () => clock.now }, token);
    assert.equal(src?.quote.valid_until, "2026-12-27", "el PDF descargable se genera desde la misma cotización guardada");
    assert.equal((await w.deps.renderPdf(src!.quote, src!.calc)).toString(), w.sent[0].pdfBuffer.toString(), "y su vigencia impresa coincide con la del adjunto");
});

test("reenvío: el PDF conserva la vigencia ya guardada (no se renueva)", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const w = world(clock);
    const q = await createQuote(w.deps, input);
    await sendQuote(w.deps, q.id);
    clock.now = new Date("2026-12-04T10:00:00Z");
    await sendQuote(w.deps, q.id);
    assert.deepEqual(w.pdfs, ["2026-12-08", "2026-12-08"]);
    assert.equal(w.quotes.get(q.id)!.valid_until, "2026-12-08");
    assert.equal(w.sent[1].pdfBuffer.toString(), w.sent[0].pdfBuffer.toString());
});

test("envío simulado y error del proveedor: no se escribe nada (ni vigencia, ni estado, ni versión) y el enlace emitido se revoca", async () => {
    const clock = { now: new Date("2026-12-20T15:00:00Z") };
    for (const mode of ["simulado-sin-correo-real", "simulado-por-resultado", "error-proveedor"] as const) {
        const w = world(clock);
        const q = await createQuote(w.deps, input);
        const before = { ...w.quotes.get(q.id)! };
        if (mode === "simulado-sin-correo-real") w.hooks.live = false;
        if (mode === "simulado-por-resultado") w.hooks.simulated = true;
        if (mode === "error-proveedor") w.hooks.providerThrows = true;
        const run = sendQuote(w.deps, q.id);
        if (mode === "error-proveedor") await assert.rejects(() => run, /dominio no verificado/); else assert.equal((await run).simulated, true);
        const after = w.quotes.get(q.id)!;
        assert.equal(after.status, "borrador", mode); assert.equal(after.valid_until, before.valid_until, mode); assert.equal(after.sent_at, null, mode);
        if (mode === "simulado-sin-correo-real") assert.equal(after.updated_at, before.updated_at, "sin correo real ni siquiera se reserva la versión");
        assert.ok(w.store.tokens.every((t) => t.revoked_at), `${mode}: ningún enlace queda activo`);
        assert.equal(w.events.length, 0, mode);
    }
});

// ───────────────────────────── 2. Concurrencia ─────────────────────────────
test("edición entre la lectura y el envío: no se envía NADA (ni correo ni enlace) y el borrador conserva la edición", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    w.hooks.onRender = async () => { w.hooks.onRender = undefined; await updateQuoteDraft(w.deps, q.id, { ...input, lines: [{ occupancy: "triple", rooms: 2 }] }); }; // otra persona edita mientras se genera el PDF
    await assert.rejects(() => sendQuote(w.deps, q.id), /cambió mientras se preparaba el envío/);
    assert.equal(w.sent.length, 0); assert.equal(w.calls.providerCalls, 0); assert.equal(w.store.tokens.length, 0);
    assert.equal(w.quotes.get(q.id)!.status, "borrador");
    assert.equal(w.quotes.get(q.id)!.lines[0].occupancy, "triple", "la edición NO se pierde");
    // al reintentar (ahora sí con la versión nueva) se envía lo que está guardado
    await sendQuote(w.deps, q.id);
    assert.equal(w.sent.length, 1); assert.match(w.sent[0].lineSummaries![0], /triple/i);
});

test("dos primeros envíos simultáneos: sale UN solo correo, un solo enlace activo y el otro envío se detiene antes del proveedor", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    const r = await Promise.allSettled([sendQuote(w.deps, q.id), sendQuote(w.deps, q.id)]);
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    assert.match(String((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason), /cambió mientras se preparaba el envío/);
    assert.equal(w.calls.providerCalls, 1, "el perdedor jamás llegó al proveedor de correo");
    assert.equal(w.store.tokens.filter((t) => !t.revoked_at).length, 1);
    assert.equal(w.quotes.get(q.id)!.status, "enviada");
});

test("dos reenvíos simultáneos (uno con otro destinatario): un solo correo; el destino guardado es el del correo que salió", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    await sendQuote(w.deps, q.id);
    w.sent.length = 0; w.calls.providerCalls = 0;
    const r = await Promise.allSettled([sendQuote(w.deps, q.id, { toEmail: "uno@example.invalid" }), sendQuote(w.deps, q.id, { toEmail: "dos@example.invalid" })]);
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(w.calls.providerCalls, 1); assert.equal(w.sent.length, 1);
    assert.equal(w.quotes.get(q.id)!.contact_email, w.sent[0].toEmail, "destinatario guardado = destinatario del correo");
    assert.equal(w.store.tokens.filter((t) => !t.revoked_at).length, 1, "un solo enlace activo, el del envío autorizado");
});

test("reenvío con cambio de destinatario: el enlace nuevo queda ligado al nuevo destinatario y el anterior se revoca", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    await sendQuote(w.deps, q.id);
    const old = tokenOf(w.sent[0]);
    await sendQuote(w.deps, q.id, { toEmail: "nuevo@example.invalid" });
    assert.equal(w.quotes.get(q.id)!.contact_email, "nuevo@example.invalid");
    assert.equal(await loadPublicView({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, old), null, "el enlace anterior ya no sirve");
    const view = await loadPublicView({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, tokenOf(w.sent[1]));
    assert.equal(view?.state, "pendiente");
    const active = w.store.tokens.filter((t) => !t.revoked_at); assert.equal(active.length, 1);
    assert.equal(active[0].token_hash, hashToken(tokenOf(w.sent[1]), PEPPER));
});

test("reenvío y aceptación del cliente a la vez: la respuesta gana, el reenvío no la pisa y su enlace queda revocado", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    await sendQuote(w.deps, q.id);
    const old = tokenOf(w.sent[0]);
    w.hooks.onProvider = async () => { // el cliente acepta (enlace anterior) mientras el correo del reenvío está en el proveedor
        const out = await processPublicDecision({ store: w.store, pepper: PEPPER, now: () => w.clock.now }, { token: old, decision: "aceptar", limitKey: "k", origin: {} });
        assert.equal(out.result, "registrada");
    };
    await assert.rejects(() => sendQuote(w.deps, q.id, { toEmail: "otro@example.invalid" }), /cambió mientras se enviaba/);
    const s = w.quotes.get(q.id)!;
    assert.equal(s.status, "aceptada"); assert.equal(s.contact_email, "ana@example.invalid", "el destinatario del reenvío fallido no se guardó");
    assert.ok(w.store.tokens.every((t) => t.revoked_at || t.used_at), "no queda ningún enlace utilizable para decidir de nuevo");
});

test("esquema sin migración 02 (sin bloqueo en la base): una edición DURANTE el envío no pasa inadvertida; el estado no queda «enviada» con otro contenido", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    w.hooks.onProvider = async () => { w.hooks.onProvider = undefined; await updateQuoteDraft(w.deps, q.id, { ...input, lines: [{ occupancy: "single", rooms: 3 }] }); };
    await assert.rejects(() => sendQuote(w.deps, q.id), /cambió mientras se enviaba/);
    const s = w.quotes.get(q.id)!;
    assert.equal(s.status, "borrador", "no se marcó «enviada» con un contenido distinto del que viajó");
    assert.ok(w.store.tokens.every((t) => t.revoked_at), "el enlace del correo se revocó");
});

// ───────────────── Proveedor acepta, la base falla; sin reenvíos automáticos ─────────────────
test("el proveedor acepta el correo pero falla el registro: error explícito, UN solo intento de correo, el enlace NO se revoca y un nuevo clic no duplica", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    w.hooks.failFinalWrite = true;
    await assert.rejects(() => sendQuote(w.deps, q.id), (e: Error) => /proveedor aceptó el correo/.test(e.message) && /NO se pudo registrar/.test(e.message) && /No lo reenvíes/.test(e.message));
    assert.equal(w.calls.providerCalls, 1); assert.equal(w.calls.finals, 1, "la escritura final se intentó una sola vez (sin reintentos automáticos)");
    assert.ok(w.store.tokens.some((t) => !t.revoked_at), "el enlace entregado no se revoca: si el estado sí se guardó, el cliente puede responder");
    // el operador vuelve a hacer clic enseguida: el envío en curso lo detiene ANTES del proveedor
    w.hooks.failFinalWrite = false;
    await assert.rejects(() => sendQuote(w.deps, q.id), /ENVIO_EN_CURSO/);
    assert.equal(w.calls.providerCalls, 1, "no se duplicó el correo");
});

test("tras cerrar bien el envío, los pasos de cierre que fallan se informan como advertencia y no deshacen el envío", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    w.deps.repo.recordEvent = async () => { throw new Error("historial no disponible"); };
    const r = await sendQuote(w.deps, q.id);
    assert.equal(r.quote.status, "enviada");
    assert.ok(r.warnings.some((x) => /historial/.test(x)));
    assert.equal(w.calls.providerCalls, 1);
});

test("el enlace nunca se emite para una cotización aceptada: el reenvío informativo no reserva ni emite tokens", async () => {
    const w = world();
    const q = await createQuote(w.deps, input);
    w.quotes.set(q.id, { ...w.quotes.get(q.id)!, status: "aceptada", updated_at: "vX" });
    await sendQuote(w.deps, q.id);
    assert.equal(w.store.tokens.length, 0); assert.equal(w.sent[0].reviewUrl, undefined);
    assert.equal(generateToken().length > 20, true);
});

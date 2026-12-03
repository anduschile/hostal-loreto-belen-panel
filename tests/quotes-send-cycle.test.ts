// LB-COT-02: ciclo de envío con correo simulado e inyección de dependencias (nada sale, nada toca Supabase).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createQuote, sendQuote, changeQuoteStatusManually, type QuoteDeps, type QuoteRow, type SendEmailParams } from "../src/lib/quotes/service";
import { buildQuoteEmail } from "../src/lib/email/sendQuoteEmail";
import type { QuoteEvent } from "../src/lib/quotes/stateMachine";
import type { RateTable } from "../src/lib/quotes/calc";

const rates: RateTable = { single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 };
const input = { company_name: "Empresa Ficticia", contact_email: "ana@example.com", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble" as const, rooms: 1 }] };

function mem(clock = { now: new Date("2026-12-01T15:00:00Z") }) {
    const store = new Map<number, QuoteRow>(); const events: { id: number; e: QuoteEvent }[] = []; const sent: SendEmailParams[] = []; let n = 0;
    const deps: QuoteDeps = {
        now: () => clock.now,
        repo: {
            getRates: async () => rates,
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: n } as QuoteRow; store.set(q.id, q); return q; },
            getQuote: async (id) => store.get(id) ?? null,
            updateQuote: async (id, p, o) => { const cur = store.get(id)!; if (o?.expectStatus && cur.status !== o.expectStatus) return null; const q = { ...cur, ...p }; store.set(id, q); return q; },
            deleteQuote: async () => {},
            recordEvent: async (id, e) => { events.push({ id, e }); },
        },
        renderPdf: async () => Buffer.from("%PDF-fake"),
        sendEmail: async (p) => { sent.push(p); return { simulated: false, providerMessageId: "re_abc123" }; },
    };
    return { deps, store, events, sent, clock };
}

test("simulado: no cambia estado, vigencia ni fecha de envío y no registra eventos", async () => {
    const { deps, store, events } = mem();
    deps.sendEmail = async () => ({ simulated: true });
    const q = await createQuote(deps, input);
    const r = await sendQuote(deps, q.id);
    assert.equal(r.simulated, true);
    const s = store.get(q.id)!;
    assert.equal(s.status, "borrador"); assert.equal(s.sent_at, null); assert.equal(s.valid_until, q.valid_until);
    assert.equal(events.length, 0);
});

test("error del proveedor: se propaga y no deja rastro (ni estado, ni sent_at, ni evento)", async () => {
    const { deps, store, events } = mem();
    deps.sendEmail = async () => { throw new Error("Error enviando email: dominio no verificado"); };
    const q = await createQuote(deps, input);
    await assert.rejects(() => sendQuote(deps, q.id), /dominio no verificado/);
    assert.equal(store.get(q.id)!.status, "borrador"); assert.equal(store.get(q.id)!.sent_at, null); assert.equal(events.length, 0);
});

test("primer envío real: pasa a enviada, registra destinatario/momento/id del proveedor y la entrega queda «no confirmada»", async () => {
    const { deps, store, events } = mem();
    const q = await createQuote(deps, input);
    const r = await sendQuote(deps, q.id, { toEmail: "otra@example.com" });
    assert.equal(r.simulated, false); assert.equal(r.providerMessageId, "re_abc123"); assert.equal(r.recipient, "otra@example.com");
    assert.equal(store.get(q.id)!.status, "enviada"); assert.equal(store.get(q.id)!.sent_at, "2026-12-01T15:00:00.000Z");
    assert.equal(r.quote.status, "enviada"); // el panel recibe la cotización ya actualizada
    assert.deepEqual(events.map((x) => [x.e.type, x.e.detail]), [["enviada", { to: "otra@example.com", provider_message_id: "re_abc123", delivery: "no_confirmada" }]]);
});

test("la vigencia corre desde el ENVÍO, no desde la creación del borrador", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps, store } = mem(clock);
    const q = await createQuote(deps, input);
    assert.equal(q.valid_until, "2026-12-08");
    clock.now = new Date("2026-12-20T15:00:00Z"); // el borrador se envía 19 días después
    await sendQuote(deps, q.id);
    assert.equal(store.get(q.id)!.valid_until, "2026-12-27");
});

test("la fecha de vigencia usa el día de Chile (23:30 en Chile ya es el día siguiente en UTC)", async () => {
    const { deps } = mem({ now: new Date("2026-12-02T02:30:00Z") }); // 1 dic 23:30 en Chile (UTC−3)
    const q = await createQuote(deps, input);
    assert.equal(q.valid_until, "2026-12-08"); // 1 dic + 7, no 2 dic + 7
});

test("reenvío real: conserva estado y vigencia, actualiza sent_at y registra «reenviada»", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps, store, events } = mem(clock);
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    const vig = store.get(q.id)!.valid_until;
    clock.now = new Date("2026-12-03T10:00:00Z");
    await sendQuote(deps, q.id);
    const s = store.get(q.id)!;
    assert.equal(s.status, "enviada"); assert.equal(s.valid_until, vig); assert.equal(s.sent_at, "2026-12-03T10:00:00.000Z");
    assert.deepEqual(events.map((x) => x.e.type), ["enviada", "reenviada"]);
});

test("no se envía una cotización rechazada, vencida o con vigencia pasada; el correo no se toca", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps, store, sent } = mem(clock);
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    sent.length = 0;
    store.set(q.id, { ...store.get(q.id)!, status: "rechazada" });
    await assert.rejects(() => sendQuote(deps, q.id, { toEmail: "x@example.com" }), /rechazada/);
    store.set(q.id, { ...store.get(q.id)!, status: "vencida" });
    await assert.rejects(() => sendQuote(deps, q.id), /venció/);
    store.set(q.id, { ...store.get(q.id)!, status: "enviada" });
    clock.now = new Date("2026-12-30T15:00:00Z");
    await assert.rejects(() => sendQuote(deps, q.id, { toEmail: "x@example.com" }), /venció/);
    assert.equal(sent.length, 0);
    assert.equal(store.get(q.id)!.contact_email, "ana@example.com"); // no cambió el destino por un envío rechazado
});

test("reenvío de una aceptada: copia informativa, conserva estado, sin enlace de respuesta", async () => {
    const { deps, store, sent } = mem();
    deps.reviewLink = async () => "https://app.example.cl/cotizacion/TOKEN";
    const q = await createQuote(deps, input);
    store.set(q.id, { ...store.get(q.id)!, status: "aceptada" });
    await sendQuote(deps, q.id);
    assert.equal(store.get(q.id)!.status, "aceptada");
    assert.equal(sent[0].reviewUrl, undefined);
});

test("el enlace de revisión llega al correo solo en borrador/enviada y se pasa tal cual al proveedor", async () => {
    const { deps, sent } = mem();
    deps.reviewLink = async () => "https://app.example.cl/cotizacion/TOKEN";
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    assert.equal(sent[0].reviewUrl, "https://app.example.cl/cotizacion/TOKEN");
});

test("correo: botón «Revisar y responder» con enlace https, PDF adjunto; sin enlace no hay botón; enlaces peligrosos se descartan", () => {
    const p = { toEmail: "a@example.com", code: "COT-0001", contactName: "Ana", pdfBuffer: Buffer.from("x") };
    const withLink = buildQuoteEmail({ ...p, reviewUrl: "https://app.example.cl/cotizacion/abc_DEF-123" });
    assert.match(withLink.html, /href="https:\/\/app\.example\.cl\/cotizacion\/abc_DEF-123"/);
    assert.match(withLink.html, /Revisar y responder la cotización/);
    assert.equal(withLink.attachments[0].filename, "cotizacion_COT-0001.pdf");
    assert.ok(!withLink.html.includes('href="#"'));
    assert.doesNotMatch(buildQuoteEmail(p).html, /Revisar y responder/);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x/y", "no es url", 'https://x.cl/"><script>']) {
        const h = buildQuoteEmail({ ...p, reviewUrl: bad }).html;
        assert.ok(!/<script>|javascript:/.test(h), bad);
    }
    assert.doesNotMatch(buildQuoteEmail({ ...p, reviewUrl: "https://x.cl/a" }).html, /ana@example/); // el correo del destinatario no va en el cuerpo
});

test("cambio manual de recepción: solo enviada→aceptada/rechazada/vencida; queda como evento de RECEPCIÓN", async () => {
    const { deps, store, events } = mem();
    const q = await createQuote(deps, input);
    await assert.rejects(() => changeQuoteStatusManually(deps, q.id, "aceptada"), /enviarse antes/); // borrador no se acepta
    await sendQuote(deps, q.id);
    const a = await changeQuoteStatusManually(deps, q.id, "aceptada");
    assert.equal(a.status, "aceptada");
    assert.equal(events.at(-1)!.e.type, "aceptada_recepcion"); assert.equal(events.at(-1)!.e.actor, "recepcion");
    await assert.rejects(() => changeQuoteStatusManually(deps, q.id, "enviada"), /no puede pasar|ya no admite/); // no se reabre
    await assert.rejects(() => changeQuoteStatusManually(deps, q.id, "rechazada"), /no puede pasar a rechazada/);
    assert.equal(store.get(q.id)!.status, "aceptada");
});

// ---------- LB-COT-02 (2.ª intervención): verificaciones puntuales ----------
import { stayStarted, effectiveStatus, transitionCommercial } from "../src/lib/quotes/stateMachine";
import { tokenExpiry } from "../src/lib/quotes/publicToken";

test("borrador antiguo con vigencia ya pasada SÍ se envía por primera vez y renueva la vigencia", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps, store } = mem(clock);
    const q = await createQuote(deps, input); // valid_until 2026-12-08
    clock.now = new Date("2026-12-20T15:00:00Z"); // la vigencia inicial ya pasó, la estadía (feb-2027) aún no
    assert.equal(effectiveStatus(q, clock.now), "borrador"); // un borrador no «vence»
    const r = await sendQuote(deps, q.id);
    assert.equal(r.quote.status, "enviada");
    assert.equal(store.get(q.id)!.valid_until, "2026-12-27");
});

test("tres fechas distintas: vigencia del borrador, vigencia de lo enviado y fechas de alojamiento", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps } = mem(clock);
    const q = await createQuote(deps, input);
    // alojamiento pasado: el borrador NO se envía aunque su vigencia sea futura
    clock.now = new Date("2027-02-02T15:00:00Z");
    assert.equal(stayStarted(q, clock.now), true);
    await assert.rejects(() => sendQuote(deps, q.id), /fechas de alojamiento ya pasaron/);
    // enviada vencida: mensaje de vencimiento, no de fechas
    clock.now = new Date("2026-12-01T15:00:00Z");
    await sendQuote(deps, q.id);
    clock.now = new Date("2026-12-09T15:00:00Z");
    await assert.rejects(() => sendQuote(deps, q.id), /venció/);
});

test("vigencia = ÚLTIMO día válido inclusive, en hora de Chile", () => {
    const q = { status: "enviada" as const, valid_until: "2026-12-08", check_in: "2027-02-01" };
    assert.equal(effectiveStatus(q, new Date("2026-12-09T02:59:00Z")), "enviada"); // 8 dic 23:59 en Chile (UTC−3)
    assert.equal(effectiveStatus(q, new Date("2026-12-09T03:00:00Z")), "vencida"); // 9 dic 00:00 en Chile
    // invierno (UTC−4)
    const w = { status: "enviada" as const, valid_until: "2026-07-08", check_in: "2027-02-01" };
    assert.equal(effectiveStatus(w, new Date("2026-07-09T03:59:00Z")), "enviada");
    assert.equal(effectiveStatus(w, new Date("2026-07-09T04:00:00Z")), "vencida");
});

test("el vencimiento del enlace coincide con el fin del último día válido (verano e invierno)", () => {
    assert.equal(tokenExpiry("2026-12-08"), "2026-12-09T03:00:00.000Z");
    assert.equal(tokenExpiry("2026-07-08"), "2026-07-09T04:00:00.000Z");
});

test("aceptada: reenviar es copia informativa sin enlace para decidir otra vez", async () => {
    const clock = { now: new Date("2026-12-01T15:00:00Z") };
    const { deps, store, sent } = mem(clock);
    let links = 0;
    deps.reviewLink = async () => { links++; return "https://x.invalid/cotizacion/t"; };
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id);
    assert.equal(links, 1); assert.ok(sent[0].reviewUrl);
    await changeQuoteStatusManually(deps, q.id, "aceptada");
    const r = await sendQuote(deps, q.id);
    assert.equal(links, 1); // no se emitió otro enlace
    assert.equal(sent[1].reviewUrl, undefined);
    assert.equal(r.quote.status, "aceptada"); assert.equal(store.get(q.id)!.status, "aceptada");
});

test("concurrencia: aceptar mientras se envía no pisa el resultado (compare-and-set)", async () => {
    const { deps, store } = mem();
    const q = await createQuote(deps, input);
    await sendQuote(deps, q.id); // enviada
    // el correo de un REENVÍO está en vuelo y, durante ese tiempo, recepción acepta
    deps.sendEmail = async () => { await changeQuoteStatusManually(deps, q.id, "aceptada"); return { simulated: false, providerMessageId: "re_x" }; };
    await assert.rejects(() => sendQuote(deps, q.id), /cambió de estado mientras se enviaba/);
    assert.equal(store.get(q.id)!.status, "aceptada");
});

test("concurrencia: editar un borrador que se envió en paralelo falla y no altera lo enviado", async () => {
    const { deps, store } = mem();
    const q = await createQuote(deps, input);
    const original = JSON.stringify({ lines: q.lines, total: q.total });
    // simula que el envío ganó la carrera entre la lectura y la escritura de la edición
    const realUpdate = deps.repo.updateQuote;
    deps.repo.updateQuote = async (id, p, o) => { await realUpdate(id, { status: "enviada" }); return realUpdate(id, p, o); };
    const { updateQuoteDraft } = await import("../src/lib/quotes/service");
    await assert.rejects(() => updateQuoteDraft(deps, q.id, { ...input, lines: [{ occupancy: "single" as const, rooms: 5 }] }), /cambió de estado mientras se editaba/);
    const s = store.get(q.id)!;
    assert.equal(JSON.stringify({ lines: s.lines, total: s.total }), original);
});

test("envío fallido o simulado no cambia destinatario; el real sí lo guarda", async () => {
    const { deps, store } = mem();
    const q = await createQuote(deps, input);
    deps.sendEmail = async () => ({ simulated: true });
    await sendQuote(deps, q.id, { toEmail: "nuevo@example.com" });
    assert.equal(store.get(q.id)!.contact_email, "ana@example.com");
    deps.sendEmail = async () => { throw new Error("falla"); };
    await assert.rejects(() => sendQuote(deps, q.id, { toEmail: "nuevo@example.com" }), /falla/);
    assert.equal(store.get(q.id)!.contact_email, "ana@example.com");
    deps.sendEmail = async () => ({ simulated: false, providerMessageId: "re_1" });
    await sendQuote(deps, q.id, { toEmail: "nuevo@example.com" });
    assert.equal(store.get(q.id)!.contact_email, "nuevo@example.com");
});

// LB-COT-02 (3.ª intervención): avisos por correo con dependencias inyectadas y correo SIMULADO (nada se envía de verdad).
import { test } from "node:test";
import assert from "node:assert/strict";
import { notifyDecision, notifyReservationsGenerated, type NotificationDeps, type NotificationMessage, type NotifyKind } from "../src/lib/quotes/notifications";
import { handleDecisionRequest, type DecisionHttpDeps, type DecisionHttpRequest } from "../src/lib/quotes/acceptance";
import type { QuoteRow } from "../src/lib/quotes/service";

const Q = { id: 5, number: 21, company_name: "Empresa Ficticia", contact_email: "cliente@example.invalid", total: 756000 } as QuoteRow;

function fakeDeps(over: Partial<NotificationDeps> = {}) {
    const sent: NotificationMessage[] = []; const claims = new Set<string>(); const records: { kind: NotifyKind; result: string }[] = [];
    const deps: NotificationDeps = {
        internalTo: "reservas@example.invalid",
        mail: async (m) => { sent.push(m); return { simulated: true }; },
        claim: async (id, k) => { const key = `${id}:${k}`; if (claims.has(key)) return false; claims.add(key); return true; },
        record: async (_id, kind, r) => { records.push({ kind, result: r.result }); },
        ...over,
    };
    return { deps, sent, records };
}

test("aceptar: confirma al cliente (sin prometer reserva) y avisa al hostal", async () => {
    const { deps, sent } = fakeDeps();
    const out = await notifyDecision(deps, Q, "aceptar", null);
    assert.deepEqual(out.map((o) => [o.kind, o.result]), [["aceptacion_cliente", "simulado"], ["aceptacion_interna", "simulado"]]);
    const cli = sent.find((m) => m.kind === "aceptacion_cliente")!;
    assert.equal(cli.to, "cliente@example.invalid");
    assert.match(cli.text, /NO es una reserva confirmada|todavía NO es una reserva/i);
    assert.match(cli.text, /asign/i);
    assert.doesNotMatch(cli.text + cli.html, /cotizacion\/[A-Za-z0-9_-]{20,}|token/i, "ningún enlace con token");
    const internal = sent.find((m) => m.kind === "aceptacion_interna")!;
    assert.equal(internal.to, "reservas@example.invalid");
    assert.match(internal.text, /Empresa Ficticia/); assert.match(internal.text, /No se ha creado ninguna reserva/);
});

test("rechazar: solo avisa al hostal, con el motivo opcional; no escribe al cliente", async () => {
    const { deps, sent } = fakeDeps();
    await notifyDecision(deps, Q, "rechazar", "Las fechas cambiaron");
    assert.deepEqual(sent.map((m) => m.kind), ["rechazo_interna"]);
    assert.match(sent[0].text, /Las fechas cambiaron/);
    const none = fakeDeps(); await notifyDecision(none.deps, { ...Q, id: 6 }, "rechazar", null);
    assert.match(none.sent[0].text, /no indicó un motivo/);
});

test("el HTML escapa texto del cliente (motivo, empresa)", async () => {
    const { deps, sent } = fakeDeps();
    await notifyDecision(deps, { ...Q, company_name: "<img src=x onerror=1>" } as QuoteRow, "rechazar", "<script>alert(1)</script>");
    assert.doesNotMatch(sent[0].html, /<script>|<img src=x/);
});

test("repetir la solicitud no duplica correos (reclamo atómico por cotización y tipo), ni siquiera en paralelo", async () => {
    const { deps, sent } = fakeDeps();
    await Promise.all([notifyDecision(deps, Q, "aceptar", null), notifyDecision(deps, Q, "aceptar", null), notifyDecision(deps, Q, "aceptar", null)]);
    assert.equal(sent.filter((m) => m.kind === "aceptacion_cliente").length, 1);
    assert.equal(sent.filter((m) => m.kind === "aceptacion_interna").length, 1);
    const again = await notifyDecision(deps, Q, "aceptar", null);
    assert.ok(again.every((o) => o.result === "duplicado"));
});

test("una falla de correo, de reclamo o de historial NUNCA lanza ni deshace nada; queda registrada", async () => {
    const f1 = fakeDeps({ mail: async () => { throw new Error("Resend caído"); } });
    const out = await notifyDecision(f1.deps, Q, "aceptar", null);
    assert.ok(out.every((o) => o.result === "fallido"));
    assert.ok(f1.records.every((r) => r.result === "fallido"));
    await assert.doesNotReject(() => notifyDecision(fakeDeps({ claim: async () => { throw new Error("base caída"); } }).deps, Q, "aceptar", null));
    await assert.doesNotReject(() => notifyDecision(fakeDeps({ record: async () => { throw new Error("sin historial"); } }).deps, Q, "aceptar", null));
});

test("sin destinatario interno configurado el aviso se OMITE (sin valor por omisión) y queda registrado", async () => {
    const { deps, sent, records } = fakeDeps({ internalTo: null });
    const out = await notifyDecision(deps, Q, "aceptar", null);
    assert.deepEqual(sent.map((m) => m.kind), ["aceptacion_cliente"]);
    assert.ok(out.some((o) => o.kind === "aceptacion_interna" && o.result === "omitido"));
    assert.ok(records.some((r) => r.kind === "aceptacion_interna" && r.result === "omitido"));
    // sin correo de contacto válido, tampoco se escribe al cliente
    const f = fakeDeps(); const o2 = await notifyDecision(f.deps, { ...Q, id: 9, contact_email: "no-es-correo" } as QuoteRow, "aceptar", null);
    assert.ok(o2.some((o) => o.kind === "aceptacion_cliente" && o.result === "omitido")); assert.ok(!f.sent.some((m) => m.kind === "aceptacion_cliente"));
});

test("reservas generadas: confirmación DIFERENCIADA con códigos y fechas asignadas; una sola vez", async () => {
    const { deps, sent } = fakeDeps();
    const rs = [{ code: "R-1041", check_in: "2026-12-14", check_out: "2026-12-17" }, { code: "R-1042", check_in: "2026-12-14", check_out: "2026-12-19" }];
    await notifyReservationsGenerated(deps, Q, rs, "Las reservas quedan pendientes de la confirmación final del hostal.");
    await notifyReservationsGenerated(deps, Q, rs, "x");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, "reservas_cliente");
    assert.match(sent[0].text, /R-1041/); assert.match(sent[0].text, /R-1042/); assert.match(sent[0].text, /14-12-2026|14\/12\/2026|14 de diciembre/i);
    assert.notEqual(sent[0].subject, (await (async () => { const f = fakeDeps(); await notifyDecision(f.deps, Q, "aceptar", null); return f.sent[0].subject; })()));
    assert.deepEqual(await notifyReservationsGenerated(fakeDeps().deps, Q, [], "x"), []);
});

// ---- integración con el manejador HTTP: el aviso sale solo cuando ESTA petición registró la decisión ----
function http(body: unknown): DecisionHttpRequest {
    const text = JSON.stringify(body);
    return { method: "POST", header: (n) => ({ origin: "https://app.example.invalid", "content-type": "application/json", "content-length": String(text.length) } as Record<string, string>)[n.toLowerCase()] ?? null, readBody: async () => text };
}
test("manejador HTTP (flujo completo en memoria): onRegistered solo cuando ESTA petición registra; si falla, 200 igual; la repetición no avisa", async () => {
    const { createQuote, sendQuote } = await import("../src/lib/quotes/service");
    const { makeLinkProvider } = await import("../src/lib/quotes/acceptance");
    const { createMemoryStore } = await import("../src/lib/quotes/memoryStore");
    const PEPPER = "pimienta-de-prueba-0123456789"; const now = new Date("2026-12-01T15:00:00Z");
    const quotes = new Map<number, QuoteRow>(); let n = 0; let url = "";
    const store = createMemoryStore(quotes, () => now);
    const deps: any = {
        now: () => now,
        repo: { getRates: async () => ({ single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 }), getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "x" }), getCompanyDiscount: async () => null,
            insertQuote: async (r: any) => { const q = { ...r, id: ++n, number: n }; quotes.set(q.id, q); return q; }, getQuote: async (id: number) => quotes.get(id) ?? null,
            updateQuote: async (id: number, p: any) => { const q = { ...quotes.get(id)!, ...p }; quotes.set(id, q); return q; }, deleteQuote: async () => {} },
        renderPdf: async () => Buffer.from("%PDF"), sendEmail: async (p: any) => { url = p.reviewUrl; return { simulated: false, providerMessageId: "x" }; },
        ...makeLinkProvider({ repo: store, baseUrl: "https://app.example.invalid", pepper: PEPPER }),
    };
    const q = await createQuote(deps, { company_name: "Empresa Ficticia", contact_email: "a@example.invalid", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble", rooms: 1 }] });
    await sendQuote(deps, q.id);
    const token = url.split("/cotizacion/")[1];
    const calls: any[] = [];
    const hdeps: DecisionHttpDeps = { store, pepper: PEPPER, allowedOrigins: ["https://app.example.invalid"], now: () => now, onRegistered: async (i) => { calls.push(i); throw new Error("correo caído"); } };
    const first = await handleDecisionRequest(http({ token, decision: "aceptar" }), hdeps);
    assert.equal(first.status, 200); assert.equal(first.body.result, "registrada");
    assert.deepEqual(Object.keys(first.body).sort(), ["decision", "result"], "la respuesta no filtra ids ni motivo");
    assert.deepEqual(calls, [{ quoteId: q.id, decision: "aceptar", reason: null }]);
    const again = await handleDecisionRequest(http({ token, decision: "aceptar" }), hdeps);
    assert.equal(again.body.result, "ya_respondida"); assert.equal(calls.length, 1, "una repetición NO dispara avisos");
});

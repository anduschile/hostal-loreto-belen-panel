// LB-COT-02 (preparación de publicación): GARANTÍAS REALES de los avisos por correo. Todo con correo simulado y datos ficticios.
// Modelo: «a lo sumo una vez» (reclamar → enviar → registrar). Estos tests fijan qué pasa en cada falla y qué requiere intervención manual.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { notifyDecision, type NotificationDeps, type NotificationMessage, type NotifyKind } from "../src/lib/quotes/notifications";
import type { QuoteRow } from "../src/lib/quotes/service";

const Q = { id: 9, number: 30, company_name: "Empresa Ficticia", contact_email: "cliente@example.invalid", total: 100000 } as QuoteRow;
function world(over: Partial<NotificationDeps> = {}) {
    const sent: NotificationMessage[] = []; const claims = new Set<string>(); const records: { kind: NotifyKind; result: string }[] = [];
    const deps: NotificationDeps = {
        internalTo: "reservas@example.invalid",
        mail: async (m) => { sent.push(m); return { simulated: false, providerMessageId: "id-ficticio" }; },
        claim: async (id, k) => { const key = `${id}:${k}`; if (claims.has(key)) return false; claims.add(key); return true; },
        record: async (_i, kind, r) => { records.push({ kind, result: r.result }); },
        ...over,
    };
    return { deps, sent, records, claims };
}

test("repetir la aceptación: segundo intento = «duplicado», sin correo nuevo", async () => {
    const w = world();
    await notifyDecision(w.deps, Q, "aceptar", null);
    const again = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(again.every((o) => o.result === "duplicado")); assert.equal(w.sent.length, 2);
});

test("el proveedor falla: queda «fallido», NO se reintenta solo (reintentar = «duplicado») → requiere aviso manual de recepción", async () => {
    let fail = true;
    const w = world({ mail: async (m) => { if (fail) throw new Error("proveedor caído"); return { providerMessageId: "x" }; } });
    const first = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(first.every((o) => o.result === "fallido"));
    fail = false;
    const retry = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(retry.every((o) => o.result === "duplicado"), "el reclamo persiste: ni siquiera con el proveedor recuperado se reenvía automáticamente");
    assert.equal(w.sent.length, 0);
    assert.ok(w.records.some((r) => r.result === "fallido"), "la falla queda en el historial para que recepción lo vea");
});

test("el proveedor ACEPTA el mensaje pero falla el registro posterior: el resultado es «enviado», no hay reenvío y nada lanza", async () => {
    const w = world({ record: async () => { throw new Error("historial no disponible"); } });
    const first = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(first.every((o) => o.result === "enviado"));
    const retry = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(retry.every((o) => o.result === "duplicado")); assert.equal(w.sent.length, 2, "exactamente un correo por destinatario");
});

test("el reclamo falla (base caída) ANTES de enviar: no se envía nada y un reintento posterior SÍ puede enviar (no quedó reclamo)", async () => {
    let down = true; const w0 = world();
    const w = world({ claim: async (i, k) => { if (down) throw new Error("base caída"); return w0.deps.claim(i, k); } });
    const first = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(first.every((o) => o.result === "fallido")); assert.equal(w.sent.length, 0);
    down = false;
    const retry = await notifyDecision(w.deps, Q, "aceptar", null);
    assert.ok(retry.every((o) => o.result === "simulado" || o.result === "enviado")); assert.equal(w.sent.length, 2);
});

test("un error de correo no puede provocar una conversión ni revertir la aceptación: los módulos de avisos no importan ni invocan la conversión ni escriben estados", () => {
    for (const f of ["src/lib/quotes/notifications.ts", "src/lib/quotes/notificationsRuntime.ts"]) {
        const src = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
        assert.doesNotMatch(src, /conversionService|conversionRuntime|convertQuote|hostal_quote_generate_reservations|hostal_quote_record_decision|set_status_manual|updateQuote/, `${f} no debe tocar conversión ni estados`);
    }
    const route = readFileSync("src/app/api/quotes/[id]/convert/route.ts", "utf8");
    assert.match(route, /after\(/, "el aviso de conversión corre DESPUÉS de responder y sin afectar el resultado");
});

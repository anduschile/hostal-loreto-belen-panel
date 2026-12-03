// LB-COT-02 — Almacén EN MEMORIA que reproduce la semántica de las RPC SQL (migración 02) para pruebas y demostraciones.
// No toca ninguna base. La semántica real (bloqueos, transacción) se prueba en la base aislada: tests/db/run.mjs.
import type { PublicQuoteStore, PublicDecision } from "./publicQuote";
import type { QuoteTokenRecord } from "./publicToken";
import type { QuoteRow } from "./service";
import { isExpired, stayStarted, type QuoteEvent } from "./stateMachine";

export type MemoryStore = PublicQuoteStore & {
    quotes: Map<number, QuoteRow>;
    tokens: QuoteTokenRecord[];
    events: { quote_id: number; e: QuoteEvent }[];
    issueLink(a: { quoteId: number; tokenHash: string; versionHash: string; expiresAt: string; expectedUpdatedAt?: string | null }): Promise<number>;
    replaceLinks(quoteId: number, keepTokenId: number | null): Promise<number>;
    revokeLink(tokenId: number): Promise<void>;
    decisions: { quoteId: number; decision: PublicDecision; reason: string | null; origin: Record<string, string | undefined> }[];
};

/** `quotes` puede ser el mismo Map que usa otro repositorio en memoria (así envío y respuesta ven la misma cotización). */
export function createMemoryStore(quotes: QuoteRow[] | Map<number, QuoteRow> = [], now: () => Date = () => new Date()): MemoryStore {
    const qmap = quotes instanceof Map ? quotes : new Map(quotes.map((q) => [q.id, q] as const));
    const tokens: QuoteTokenRecord[] = [];
    const events: { quote_id: number; e: QuoteEvent }[] = [];
    const decisions: MemoryStore["decisions"] = [];
    let tid = 0;
    const confirmed = new Set<number>(); const created = new Map<number, number>();
    // Cola simple: serializa las decisiones como el bloqueo de fila de la base (una a la vez, en orden de llegada).
    let chain: Promise<unknown> = Promise.resolve();
    const serial = <T,>(fn: () => Promise<T>): Promise<T> => { const r = chain.then(fn, fn); chain = r.catch(() => undefined); return r; };

    return {
        quotes: qmap, tokens, events, decisions,
        async findTokenByHash(h) { return tokens.find((t) => t.token_hash === h) ?? null; },
        async getQuote(id) { return qmap.get(id) ?? null; },
        async getRecordedDecision(id) { const q = qmap.get(id); return q?.status === "aceptada" ? "aceptar" : q?.status === "rechazada" ? "rechazar" : null; },
        async issueLink(a) {
            const q = qmap.get(a.quoteId);
            if (!q || (q.status !== "borrador" && q.status !== "enviada")) throw new Error("ESTADO_INVALIDO");
            // Mismas reglas que la RPC SQL: el enlace se liga a la versión reservada y solo hay un envío en curso a la vez (10 min).
            if (a.expectedUpdatedAt != null && q.updated_at !== a.expectedUpdatedAt) throw new Error("VERSION_CAMBIADA");
            if (tokens.some((t) => t.quote_id === a.quoteId && !t.revoked_at && !confirmed.has(t.id) && now().getTime() - (created.get(t.id) ?? 0) < 10 * 60_000)) throw new Error("ENVIO_EN_CURSO");
            const rec: QuoteTokenRecord = { id: ++tid, quote_id: a.quoteId, token_hash: a.tokenHash, version_hash: a.versionHash, expires_at: a.expiresAt, revoked_at: null, used_at: null };
            tokens.push(rec); created.set(rec.id, now().getTime()); return rec.id;
        },
        async replaceLinks(quoteId, keep) {
            if (keep != null) confirmed.add(keep);
            let n = 0; for (const t of tokens) if (t.quote_id === quoteId && !t.revoked_at && t.id !== keep) { t.revoked_at = now().toISOString(); n++; }
            if (n) events.push({ quote_id: quoteId, e: { type: "enlace_revocado", actor: "sistema", at: now().toISOString(), detail: { count: n } } });
            return n;
        },
        async revokeLink(id) { const t = tokens.find((x) => x.id === id); if (t && !t.revoked_at) t.revoked_at = now().toISOString(); },
        recordDecision(a) {
            return serial(async () => {
                const q = qmap.get(a.quoteId); const t = tokens.find((x) => x.id === a.tokenId);
                if (!q || !t || q.status !== "enviada" || t.used_at || t.revoked_at || t.version_hash !== a.versionHash) return false;
                if (isExpired(q.valid_until, now()) || stayStarted(q, now())) return false;
                q.status = a.decision === "aceptar" ? "aceptada" : "rechazada";
                q.responded_at = a.at; q.rejection_reason = a.reason;
                if (a.decision === "aceptar") { q.accepted_via = "cliente"; q.conversion_status = "pendiente_asignacion"; }
                t.used_at = a.at; q.updated_at = `decision-${t.id}`; // la base renueva la marca de versión en cada escritura
                decisions.push({ quoteId: q.id, decision: a.decision, reason: a.reason, origin: a.origin });
                events.push({ quote_id: q.id, e: { type: a.decision === "aceptar" ? "aceptada_cliente" : "rechazada_cliente", actor: "cliente", at: a.at, detail: { via: "enlace_correo", firma_electronica_certificada: false } } });
                return true;
            });
        },
    };
}

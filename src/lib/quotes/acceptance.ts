// LB-COT-02 — Aceptación electrónica: emisión de enlaces (lado envío) y manejador HTTP de la decisión (lado público).
// Módulo sin base de datos ni red: todo entra por interfaces. La implementación real sobre Supabase vive en acceptanceRuntime.ts.
//
// Qué acredita: la POSESIÓN del enlace enviado al destinatario. No identifica a la persona que responde ni es firma electrónica
// certificada: el registro lo dice así (origen «enlace_correo» + huellas de IP/agente, nunca valores en claro).

import { buildReviewUrl, generateToken, hashToken, quoteVersionHash, tokenExpiry } from "./publicToken";
import { processPublicDecision, type DecisionOutcome, type PublicQuoteStore } from "./publicQuote";
import type { QuoteDeps, QuoteRow } from "./service";

/** Lo que además de leer/decidir necesita el lado de envío: emitir, reemplazar y revocar enlaces. */
export interface LinkRepo {
    /** `expectedUpdatedAt`: versión de la fila que el envío reservó; la base rechaza el enlace si la cotización ya no está en esa versión. */
    issueLink(a: { quoteId: number; tokenHash: string; versionHash: string; recipientHash: string; expiresAt: string; actorRef?: string; expectedUpdatedAt?: string | null }): Promise<number>;
    replaceLinks(quoteId: number, keepTokenId: number | null): Promise<number>;
    revokeLink(tokenId: number): Promise<void>;
}

/**
 * Conecta el envío de cotizaciones con los enlaces: un token NUEVO por envío, ligado a la versión (contenido + vigencia tras el
 * envío) y al destinatario (hash). Si el correo no sale se revoca el nuevo; si sale se revocan los anteriores (reemplazo).
 * Una cotización aceptada nunca recibe enlace: sendQuote no llama a reviewLink en ese caso.
 */
export function makeLinkProvider(a: { repo: LinkRepo; baseUrl: string; pepper: string; actorRef?: string }): Pick<QuoteDeps, "reviewLink" | "onLinkResult"> {
    return {
        async reviewLink(quote, ctx) {
            if (!ctx.validUntil) return null; // sin vigencia no hay vencimiento del enlace: no se emite
            const token = generateToken();
            const versionHash = quoteVersionHash({ ...(quote as QuoteRow), valid_until: ctx.validUntil });
            const tokenId = await a.repo.issueLink({
                quoteId: quote.id,
                tokenHash: hashToken(token, a.pepper),
                versionHash,
                recipientHash: hashToken(ctx.recipient.trim().toLowerCase(), a.pepper),
                expiresAt: tokenExpiry(ctx.validUntil),
                actorRef: a.actorRef,
                expectedUpdatedAt: ctx.expectedUpdatedAt ?? null,
            });
            return { url: buildReviewUrl(a.baseUrl, token), tokenId };
        },
        async onLinkResult(r) {
            if (r.tokenId == null) return;
            if (r.sent) await a.repo.replaceLinks(r.quoteId, r.tokenId);
            else await a.repo.revokeLink(r.tokenId);
        },
    };
}

// ---------------------------------------------------------------------------
// Manejador HTTP de la decisión (POST). Puro: recibe lo mínimo de la petición y devuelve estado + cuerpo.
// ---------------------------------------------------------------------------

export const MAX_BODY_BYTES = 2048;

export type DecisionHttpRequest = {
    method: string;
    header(name: string): string | null;
    /** Lee el cuerpo sin pasar de `max` bytes; devuelve null si lo excede. */
    readBody(max: number): Promise<string | null>;
};
export type DecisionHttpResponse = { status: number; body: { result: string; decision?: string }; headers?: Record<string, string> };

export type DecisionHttpDeps = {
    store: PublicQuoteStore;
    pepper: string;
    /** Orígenes aceptados para el POST (misma página). */
    allowedOrigins: string[];
    now?: () => Date;
    /** Límite de abuso por clave anonimizada. */
    allow?: (key: string) => Promise<boolean>;
    /**
     * Se invoca SOLO cuando ESTA petición registró la decisión (no en repeticiones). Sus errores jamás alteran la respuesta:
     * la decisión ya está confirmada en la base. Pensado para los avisos por correo.
     */
    onRegistered?: (info: { quoteId: number; decision: "aceptar" | "rechazar"; reason: string | null }) => Promise<void> | void;
};

const generic = (status: number, result = "invalida"): DecisionHttpResponse => ({ status, body: { result } });

/** Límite en memoria (por instancia): ventana deslizante. Complementa —no sustituye— una regla de firewall en el borde. */
export function createRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
    const hits = new Map<string, number[]>();
    return async (key: string): Promise<boolean> => {
        const t = now(); const arr = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
        if (arr.length >= max) { hits.set(key, arr); return false; }
        arr.push(t); hits.set(key, arr);
        if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((x) => t - x < windowMs)) hits.delete(k);
        return true;
    };
}

/** Huella corta y no reversible de un dato de origen (IP, agente). Con pepper: no sirve para reconstruir el dato. */
export const fingerprint = (value: string | null, pepper: string) => (value ? hashToken(value.trim().slice(0, 300), pepper).slice(0, 32) : undefined);

export async function handleDecisionRequest(req: DecisionHttpRequest, deps: DecisionHttpDeps): Promise<DecisionHttpResponse> {
    if (req.method !== "POST") return { status: 405, body: { result: "invalida" }, headers: { Allow: "POST" } };

    // Solo la propia página: un POST de otro origen (CSRF, formulario ajeno, escáner) se descarta.
    const origin = req.header("origin");
    const site = req.header("sec-fetch-site");
    const sameOrigin = origin ? deps.allowedOrigins.includes(origin) : site === "same-origin";
    if (!sameOrigin) return generic(403);

    if (!/^application\/json\b/i.test(req.header("content-type") ?? "")) return generic(415);
    const declared = Number(req.header("content-length") ?? 0);
    if (declared > MAX_BODY_BYTES) return generic(413);
    const text = await req.readBody(MAX_BODY_BYTES);
    if (text === null) return generic(413);

    let body: any;
    try { body = JSON.parse(text); } catch { return generic(400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return generic(400);
    // Lista blanca de claves: el navegador NO puede aportar importes, estados, ids ni asignaciones.
    const allowed = new Set(["token", "decision", "reason"]);
    if (Object.keys(body).some((k) => !allowed.has(k))) return generic(400);

    const ip = (req.header("x-forwarded-for") ?? "").split(",")[0]?.trim() || req.header("x-real-ip");
    const ipHash = fingerprint(ip ?? null, deps.pepper);
    const out: DecisionOutcome = await processPublicDecision(
        { store: deps.store, now: deps.now, pepper: deps.pepper, allow: deps.allow },
        { token: body.token, decision: body.decision, reason: body.reason, limitKey: ipHash ?? "anon", origin: { ip_hash: ipHash, ua_hash: fingerprint(req.header("user-agent"), deps.pepper) } },
    );
    switch (out.result) {
        case "registrada":
            if (deps.onRegistered && out.quote_id != null) {
                try { await deps.onRegistered({ quoteId: out.quote_id, decision: out.decision, reason: out.reason ?? null }); } catch { /* ya confirmada: no se deshace ni se informa error */ }
            }
            return { status: 200, body: { result: "registrada", decision: out.decision } };
        case "ya_respondida": return { status: 200, body: { result: "ya_respondida", decision: out.decision } };
        case "vencida": return { status: 200, body: { result: "vencida" } };
        case "conflicto": return { status: 409, body: { result: "conflicto" } };
        case "limitada": return { status: 429, body: { result: "limitada" }, headers: { "Retry-After": "60" } };
        default: return generic(404); // inválida: sin detalle de por qué
    }
}

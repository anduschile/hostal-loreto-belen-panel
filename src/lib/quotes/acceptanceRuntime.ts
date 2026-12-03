// LB-COT-02 — Implementación REAL (Supabase, solo servidor) de los almacenes de aceptación. SOLO se usa con
// QUOTE_ACCEPTANCE_ENABLED=1, que exige haber aplicado las migraciones 01-03. Hoy NO están aplicadas: no activar.
// (Solo servidor: usa la service_role. Nunca importar desde un componente cliente.)
import { createClient } from "../supabase/server";
import { getAppBaseUrl } from "../config/appUrl";
import { acceptanceEnabled } from "./acceptanceConfig";
import { makeLinkProvider, type LinkRepo } from "./acceptance";
import type { PublicQuoteStore } from "./publicQuote";
import type { QuoteTokenRecord } from "./publicToken";
import type { QuoteDeps, QuoteRow } from "./service";
import { quoteDeps } from "./deps";

export const tokenPepper = () => process.env.QUOTE_TOKEN_PEPPER ?? "";

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

export const supabaseAcceptanceStore: PublicQuoteStore & LinkRepo = {
    async findTokenByHash(hash) {
        const { data, error } = await createClient().from("hostal_quote_access_tokens")
            .select("id, quote_id, token_hash, version_hash, expires_at, revoked_at, used_at").eq("token_hash", hash).maybeSingle();
        fail(error);
        return (data as QuoteTokenRecord) ?? null;
    },
    async getQuote(id) {
        const { data, error } = await createClient().from("hostal_quotes").select("*").eq("id", id).maybeSingle();
        fail(error);
        return (data as QuoteRow) ?? null;
    },
    async recordDecision(a) {
        // La base repite TODAS las validaciones dentro de una transacción con la cotización bloqueada (migración 02).
        const { data, error } = await createClient().rpc("hostal_quote_record_decision", {
            p_token_hash: a.tokenHash, p_version_hash: a.versionHash, p_decision: a.decision, p_reason: a.reason, p_origin: a.origin, p_now: a.at,
        });
        fail(error);
        return (data as { result?: string } | null)?.result === "registrada";
    },
    async getRecordedDecision(quoteId) {
        const { data, error } = await createClient().from("hostal_quotes").select("status").eq("id", quoteId).maybeSingle();
        fail(error);
        return data?.status === "aceptada" ? "aceptar" : data?.status === "rechazada" ? "rechazar" : null;
    },
    async getReservationStatuses(quoteId) {
        const { data, error } = await createClient().from("hostal_reservations").select("status").eq("quote_id", quoteId);
        fail(error);
        return ((data ?? []) as { status: string }[]).map((r) => String(r.status));
    },
    async issueLink(a) {
        const { data, error } = await createClient().rpc("hostal_quote_issue_link", {
            p_quote_id: a.quoteId, p_token_hash: a.tokenHash, p_version_hash: a.versionHash, p_recipient_hash: a.recipientHash, p_expires_at: a.expiresAt, p_actor_ref: a.actorRef ?? null, p_expected_updated_at: a.expectedUpdatedAt ?? null,
        });
        fail(error);
        return Number(data);
    },
    async replaceLinks(quoteId, keep) {
        const { data, error } = await createClient().rpc("hostal_quote_replace_links", { p_quote_id: quoteId, p_keep: keep, p_reason: "reemplazado" });
        fail(error);
        return Number(data ?? 0);
    },
    async revokeLink(tokenId) {
        const { error } = await createClient().rpc("hostal_quote_revoke_link", { p_token_id: tokenId, p_reason: "no_enviado" });
        fail(error);
    },
};

/** Dependencias del envío: con la bandera apagada son EXACTAMENTE las de siempre (sin enlaces, sin tokens, sin tocar la base). */
export function sendDeps(): QuoteDeps {
    if (!acceptanceEnabled()) return quoteDeps;
    return { ...quoteDeps, ...makeLinkProvider({ repo: supabaseAcceptanceStore, baseUrl: getAppBaseUrl(), pepper: tokenPepper() }) };
}

// LB-COT-02 — Carga de la vista pública REAL (solo lectura). Solo se invoca con QUOTE_ACCEPTANCE_ENABLED=1.
import { loadPublicView, type PublicQuoteView } from "./publicQuote";
import { createRateLimiter } from "./acceptance";

// Límite por instancia para las LECTURAS de la página (cada una consulta la base). La regla durable va en el firewall del borde.
const allowRead = createRateLimiter(30, 60_000);

/**
 * Lee la cotización a la que da acceso el token. NO consume el token ni escribe nada. null => enlace no válido (404).
 * Superado el límite por IP también devuelve null: la respuesta es indistinguible de un enlace inválido.
 */
export async function loadLiveView(token: string): Promise<PublicQuoteView | null> {
    const { headers } = await import("next/headers");
    const h = await headers();
    const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h.get("x-real-ip") || "anon";
    if (!(await allowRead(ip))) return null;
    const { supabaseAcceptanceStore, tokenPepper } = await import("./acceptanceRuntime");
    return loadPublicView({ store: supabaseAcceptanceStore, pepper: tokenPepper() }, token);
}

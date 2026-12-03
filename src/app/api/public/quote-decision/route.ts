import { NextResponse, after } from "next/server";
import { acceptanceEnabled } from "@/lib/quotes/acceptanceConfig";
import { createRateLimiter, handleDecisionRequest, type DecisionHttpRequest } from "@/lib/quotes/acceptance";
import { getAppBaseUrl } from "@/lib/config/appUrl";

// POST público: el cliente acepta o rechaza una cotización con el enlace recibido por correo (LB-COT-02).
//  - Cerrado por omisión: sin QUOTE_ACCEPTANCE_ENABLED=1 responde 404 y NO importa ni toca la base de datos.
//  - Solo POST (no se exporta GET): una petición GET jamás decide nada. Cuerpo ≤ 2 KB, application/json, mismo origen.
//  - No registra tokens ni datos personales; las respuestas son genéricas.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
const allow = createRateLimiter(10, 60_000); // por instancia; la regla durable va en el firewall del borde

async function readLimited(req: Request, max: number): Promise<string | null> {
    if (!req.body) return "";
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = []; let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { await reader.cancel(); return null; }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
}

export async function POST(req: Request) {
    if (!acceptanceEnabled()) return NextResponse.json({ result: "invalida" }, { status: 404, headers: NO_STORE });
    const { supabaseAcceptanceStore, tokenPepper } = await import("@/lib/quotes/acceptanceRuntime");
    const adapter: DecisionHttpRequest = { method: req.method, header: (n) => req.headers.get(n), readBody: (max) => readLimited(req, max) };
    const base = getAppBaseUrl();
    const out = await handleDecisionRequest(adapter, {
        store: supabaseAcceptanceStore, pepper: tokenPepper(), allowedOrigins: [new URL(base).origin], allow,
        // Avisos por correo DESPUÉS de responder: una falla de correo no cambia ni demora la respuesta ya confirmada.
        onRegistered: ({ quoteId, decision, reason }) => {
            after(async () => {
                try {
                    const [{ notifyDecision }, { supabaseNotificationDeps }] = await Promise.all([import("@/lib/quotes/notifications"), import("@/lib/quotes/notificationsRuntime")]);
                    const quote = await supabaseAcceptanceStore.getQuote(quoteId);
                    if (quote) await notifyDecision(supabaseNotificationDeps(), quote, decision, reason);
                } catch { /* sin registro de datos personales */ }
            });
        },
    });
    return NextResponse.json(out.body, { status: out.status, headers: { ...NO_STORE, ...(out.headers ?? {}) } });
}

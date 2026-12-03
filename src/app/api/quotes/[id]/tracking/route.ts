import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { quoteDeps } from "@/lib/quotes/deps";
import { acceptanceEnabled, conversionEnabled } from "@/lib/quotes/acceptanceConfig";
import { loadTracked } from "@/lib/quotes/trackingRuntime";

export const dynamic = "force-dynamic";

// Seguimiento de una cotización: envío, respuesta, historial y reservas vinculadas (solo lectura).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;
    try {
        const quote = await quoteDeps.repo.getQuote(Number((await params).id));
        if (!quote) return NextResponse.json({ ok: false, error: "No encontrada" }, { status: 404 });
        return NextResponse.json({ ok: true, data: await loadTracked(quote), flags: { acceptance: acceptanceEnabled(), conversion: conversionEnabled() } });
    } catch {
        return NextResponse.json({ ok: false, error: "No se pudo cargar el seguimiento" }, { status: 500 });
    }
}

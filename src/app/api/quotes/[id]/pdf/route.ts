import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { quoteDeps } from "@/lib/quotes/deps";
import { calcForRow, frozenAmounts } from "@/lib/quotes/service";
import { formatQuoteCode } from "@/lib/quotes/calc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Descarga del PDF de una cotización (no envía nada).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;

    try {
        const quote = await quoteDeps.repo.getQuote(Number((await params).id));
        if (!quote) return NextResponse.json({ ok: false, error: "No encontrada" }, { status: 404 });
        // Mismas cifras que la página pública (importes congelados); solo cotizaciones históricas sin tarifas congeladas caen a las vigentes.
        const calc = frozenAmounts(quote) ?? calcForRow(quote, await quoteDeps.repo.getRates());
        const pdf = await quoteDeps.renderPdf(quote, calc);
        return new NextResponse(new Uint8Array(pdf), {
            headers: {
                "Content-Type": "application/pdf",
                "Content-Disposition": `attachment; filename="cotizacion_${formatQuoteCode(quote.number)}.pdf"`,
            },
        });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
    }
}

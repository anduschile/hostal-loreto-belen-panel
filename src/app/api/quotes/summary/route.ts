import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { quoteSummary } from "@/lib/quotes/trackingRuntime";

export const dynamic = "force-dynamic";

// Indicadores del listado de cotizaciones (solo lectura). Los conteos se calculan en la base sobre TODAS las filas del período
// declarado, nunca sobre la lista paginada que muestra la tabla.
export async function GET() {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;
    try {
        return NextResponse.json({ ok: true, data: await quoteSummary() });
    } catch {
        return NextResponse.json({ ok: false, error: "No se pudieron calcular los indicadores" }, { status: 500 });
    }
}

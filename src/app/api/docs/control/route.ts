import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { loadSummary } from "@/lib/docs/dashboard";
import { featureOff, notAvailable, fail } from "@/lib/docs/http";

export const dynamic = "force-dynamic";

// GET: resumen actualizado del control documental (la pantalla lo consulta cada ~60 s mientras permanece abierta).
// Solo lectura. Si el cálculo falla responde error: la pantalla conserva lo último que pudo comprobar y lo avisa; nunca muestra ceros por un fallo.
export async function GET() {
    const auth = await requirePermission("docs:read");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const now = new Date();
        return NextResponse.json({ ok: true, summary: await loadSummary(now), checkedAt: now.toISOString() }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) { return fail(e); }
}

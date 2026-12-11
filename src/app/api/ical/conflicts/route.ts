import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/server";
import { icalEnabled } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// GET /api/ical/conflicts — ocupaciones importadas que se cruzan con otra reserva de la misma habitación (sin datos personales).
export async function GET() {
    const auth = await requirePermission("ical:read");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json({ ok: false, enabled: false, error: "La sincronización iCal no está activa en este entorno" }, { status: 503 });
    const r = await serverDb().rpc("hostal_ical_conflicts");
    if (r.error) {
        console.error("[ical] conflictos: error de base");
        return NextResponse.json({ ok: false, error: "No se pudieron leer los conflictos" }, { status: 500 });
    }
    return NextResponse.json({ ok: true, data: Array.isArray(r.data) ? r.data : [] });
}

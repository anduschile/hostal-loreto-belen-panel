import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/server";
import { icalEnabled } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";
import { syncCalendar } from "@/lib/ical/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// POST /api/ical/calendars/[id]/sync — sincronización manual de UN calendario. Nunca devuelve la URL ni el contenido del feed.
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("ical:sync");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json({ ok: false, error: "La sincronización iCal no está activa en este entorno" }, { status: 503 });
    const { id } = await ctx.params;
    if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "Identificador inválido" }, { status: 400 });
    const outcome = await syncCalendar(serverDb(), id, { trigger: "manual" });
    return NextResponse.json({ ok: outcome.status !== "error", outcome });
}

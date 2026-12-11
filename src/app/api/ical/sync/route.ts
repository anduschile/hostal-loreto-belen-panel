import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { icalEnabled } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";
import { syncMany } from "@/lib/ical/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

// POST /api/ical/sync — sincroniza TODOS los calendarios activos con URL de importación (botón «Sincronizar todo»).
export async function POST() {
    const auth = await requirePermission("ical:sync");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json({ ok: false, error: "La sincronización iCal no está activa en este entorno" }, { status: 503 });
    const list = await createClient().from("hostal_ical_calendars").select("id").eq("is_active", true).not("import_url", "is", null).order("last_sync_at", { ascending: true, nullsFirst: true });
    if (list.error) return NextResponse.json({ ok: false, error: "No se pudieron leer los calendarios" }, { status: 500 });
    const results = await syncMany(serverDb(), (list.data ?? []).map((r: { id: string }) => r.id), { trigger: "manual" });
    return NextResponse.json({ ok: results.every((r) => r.status !== "error"), results });
}

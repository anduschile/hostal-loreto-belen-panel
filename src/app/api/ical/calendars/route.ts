import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { icalEnabled, cronToken, ICAL_CHANNELS } from "@/lib/ical/config";
import { validateImportUrl, IcalFetchError } from "@/lib/ical/ssrf";
import { CALENDAR_COLUMNS, importUrlInUse, listAdminData, publicBaseUrl, toClient, type CalendarRow } from "@/lib/ical/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DISABLED = { ok: false, error: "La sincronización iCal no está activa en este entorno" };

// GET /api/ical/calendars — habitaciones y estado de sus calendarios. La URL de exportación completa solo la ve el superadmin.
export async function GET(req: Request) {
    const auth = await requirePermission("ical:read");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json({ ...DISABLED, enabled: false }, { status: 503 });
    try {
        const data = await listAdminData({ withSecrets: auth.role === "superadmin", baseUrl: publicBaseUrl(req.url) });
        return NextResponse.json({ ok: true, enabled: true, cron_configured: cronToken() !== null, data });
    } catch (e) {
        console.error("[ical] listar calendarios:", e instanceof Error ? e.message : "desconocido");
        return NextResponse.json({ ok: false, error: "No se pudieron leer los calendarios" }, { status: 500 });
    }
}

const CreateSchema = z.object({
    room_id: z.number().int().positive(),
    channel: z.enum(ICAL_CHANNELS),
    import_url: z.string().trim().max(2048).nullish(),
}).strict();

// POST /api/ical/calendars — crea un calendario INACTIVO para (habitación, canal).
export async function POST(req: Request) {
    const auth = await requirePermission("ical:admin");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json(DISABLED, { status: 503 });

    let raw: unknown;
    try { raw = await req.json(); } catch { return NextResponse.json({ ok: false, error: "Cuerpo inválido" }, { status: 400 }); }
    const parsed = CreateSchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos" }, { status: 400 });
    const { room_id, channel } = parsed.data;
    const importUrl = parsed.data.import_url ? parsed.data.import_url : null;
    if (importUrl) {
        try { validateImportUrl(importUrl, channel); }
        catch (e) { return NextResponse.json({ ok: false, error: e instanceof IcalFetchError ? e.message : "URL inválida" }, { status: 400 }); }
    }

    const db = createClient();
    const room = await db.from("hostal_rooms").select("id").eq("id", room_id).maybeSingle();
    if (room.error || !room.data) return NextResponse.json({ ok: false, error: "Habitación inexistente" }, { status: 400 });
    if (importUrl) {
        const used = await importUrlInUse(db, importUrl);
        if (used === "error") return NextResponse.json({ ok: false, error: "No se pudo verificar la URL" }, { status: 500 });
        if (used) return NextResponse.json({ ok: false, error: "Esa URL ya está asignada a otra habitación: un anuncio por habitación, no por categoría" }, { status: 409 });
    }
    const ins = await db.from("hostal_ical_calendars").insert({ room_id, channel, import_url: importUrl, is_active: false }).select(CALENDAR_COLUMNS).single();
    if (ins.error) {
        if (ins.error.code === "23505") return NextResponse.json({ ok: false, error: "Esa habitación ya tiene un calendario de ese canal" }, { status: 409 });
        console.error("[ical] crear calendario:", ins.error.code ?? "sin código");
        return NextResponse.json({ ok: false, error: "No se pudo crear el calendario" }, { status: 500 });
    }
    return NextResponse.json({ ok: true, data: toClient(ins.data as CalendarRow, { withSecrets: true, baseUrl: publicBaseUrl(req.url), activeBlocks: 0 }) }, { status: 201 });
}

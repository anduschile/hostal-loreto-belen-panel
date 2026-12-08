import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { icalEnabled } from "@/lib/ical/config";
import { validateImportUrl, IcalFetchError } from "@/lib/ical/ssrf";
import { CALENDAR_COLUMNS, importUrlInUse, newExportToken, publicBaseUrl, toClient, type CalendarRow } from "@/lib/ical/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PatchSchema = z.object({
    import_url: z.string().trim().max(2048).nullable().optional(),
    is_active: z.boolean().optional(),
    regenerate_token: z.literal(true).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: "Sin cambios" });

// PATCH /api/ical/calendars/[id] — URL de importación, activar/desactivar, regenerar el token de exportación.
// Desactivar NO libera las ocupaciones ya importadas (se conservan hasta revisarlas).
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("ical:admin");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return NextResponse.json({ ok: false, error: "La sincronización iCal no está activa en este entorno" }, { status: 503 });

    const { id } = await ctx.params;
    if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "Identificador inválido" }, { status: 400 });
    let raw: unknown;
    try { raw = await req.json(); } catch { return NextResponse.json({ ok: false, error: "Cuerpo inválido" }, { status: 400 }); }
    const parsed = PatchSchema.safeParse(raw);
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos" }, { status: 400 });

    const db = createClient();
    const cur = await db.from("hostal_ical_calendars").select("id, channel").eq("id", id).maybeSingle();
    if (cur.error) return NextResponse.json({ ok: false, error: "No se pudo leer el calendario" }, { status: 500 });
    if (!cur.data) return NextResponse.json({ ok: false, error: "Calendario inexistente" }, { status: 404 });

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.import_url !== undefined) {
        const u = parsed.data.import_url ? parsed.data.import_url : null;
        if (u) {
            try { validateImportUrl(u, cur.data.channel); }
            catch (e) { return NextResponse.json({ ok: false, error: e instanceof IcalFetchError ? e.message : "URL inválida" }, { status: 400 }); }
        }
        if (u) {
            const used = await importUrlInUse(db, u, id);
            if (used === "error") return NextResponse.json({ ok: false, error: "No se pudo verificar la URL" }, { status: 500 });
            if (used) return NextResponse.json({ ok: false, error: "Esa URL ya está asignada a otra habitación: un anuncio por habitación, no por categoría" }, { status: 409 });
        }
        patch.import_url = u;
        // Cambiar de URL reinicia el estado de la última sincronización (la anterior ya no corresponde a esta URL).
        patch.last_status = "never"; patch.last_error = null; patch.consecutive_failures = 0; patch.empty_feed_streak = 0;
    }
    if (parsed.data.is_active !== undefined) patch.is_active = parsed.data.is_active;
    if (parsed.data.regenerate_token) patch.export_token = newExportToken();

    const upd = await db.from("hostal_ical_calendars").update(patch).eq("id", id).select(CALENDAR_COLUMNS).single();
    if (upd.error) {
        console.error("[ical] actualizar calendario:", upd.error.code ?? "sin código");
        return NextResponse.json({ ok: false, error: "No se pudo actualizar el calendario" }, { status: 500 });
    }
    return NextResponse.json({ ok: true, data: toClient(upd.data as CalendarRow, { withSecrets: true, baseUrl: publicBaseUrl(req.url), activeBlocks: 0 }) });
}

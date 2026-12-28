import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { cronToken, ICAL_CHANNELS, icalEnabled, LIMITS } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";
import { syncMany } from "@/lib/ical/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const sha = (s: string) => createHash("sha256").update(s).digest();

/** Comparación en tiempo constante del Bearer contra la credencial configurada. */
function authorized(req: Request, expected: string): boolean {
    const h = req.headers.get("authorization") ?? "";
    const m = /^Bearer\s+(.+)$/i.exec(h.trim());
    return !!m && timingSafeEqual(sha(m[1].trim()), sha(expected));
}

// Alcance declarado por el invocador. Obligatorio: sin él no se sincroniza nada (tampoco mediante GET, que no lleva cuerpo).
const ScopeSchema = z.object({
    room_id: z.number().int().positive(),
    calendars: z.array(z.object({ id: z.string().uuid(), channel: z.enum(ICAL_CHANNELS) }).strict()).min(1).max(ICAL_CHANNELS.length),
}).strict().refine((s) => new Set(s.calendars.map((c) => c.id)).size === s.calendars.length
    && new Set(s.calendars.map((c) => c.channel)).size === s.calendars.length);

type ActiveCalendar = { id: string; room_id: number; channel: string; import_url: string | null; last_sync_at: string | null };
const rejected = (reason: string) => NextResponse.json({ ok: false, error: "Alcance no autorizado: no se sincronizó nada", reason }, { status: 409 });

// POST /api/public/ical-cron — sincronización PROGRAMADA del conjunto exacto de calendarios declarado (GitHub Actions).
// Credencial: Authorization: Bearer <ICAL_CRON_TOKEN> (o CRON_SECRET). Sin función activa o sin credencial configurada: 404 (no se revela nada).
// INT-64E7: ANTES de escribir exige que los calendarios ACTIVOS sean exactamente los declarados (misma habitación y canal) y que todos
// estén vencidos (LIMITS.cronMinAgeMinutes). Cualquier diferencia: 409 y cero escrituras. No devuelve URLs ni contenido de feeds.
async function run(req: Request) {
    const expected = cronToken();
    if (!icalEnabled() || !expected) return new NextResponse("No encontrado", { status: 404 });
    if (!authorized(req, expected)) return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });

    const parsed = ScopeSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Falta el alcance de calendarios: no se sincronizó nada" }, { status: 400 });
    const { room_id, calendars } = parsed.data;

    const list = await createClient().from("hostal_ical_calendars").select("id, room_id, channel, import_url, last_sync_at").eq("is_active", true);
    if (list.error) return NextResponse.json({ ok: false, error: "No se pudieron leer los calendarios" }, { status: 500 });
    const active = (list.data ?? []) as ActiveCalendar[];
    if (active.length !== calendars.length || !calendars.every((c) => active.some((a) => a.id === c.id && a.channel === c.channel && a.room_id === room_id && a.import_url))) return rejected("scope_mismatch");
    const cutoff = Date.now() - LIMITS.cronMinAgeMinutes * 60_000;
    if (active.some((a) => a.last_sync_at && !(Date.parse(a.last_sync_at) < cutoff))) return rejected("not_due");

    const results = await syncMany(serverDb(), calendars.map((c) => c.id), { trigger: "cron" });
    return NextResponse.json({
        ok: results.every((r) => r.status !== "error"), synced: results.length,
        scope: { room_id, channels: calendars.map((c) => c.channel).join(",") }, results,
    });
}

export async function GET(req: Request) { return run(req); }
export async function POST(req: Request) { return run(req); }

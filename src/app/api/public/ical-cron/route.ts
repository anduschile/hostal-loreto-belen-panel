import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cronToken, icalEnabled, LIMITS } from "@/lib/ical/config";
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

// GET|POST /api/public/ical-cron — sincronización PROGRAMADA de todos los calendarios activos (Vercel Cron, GitHub Actions, cron-job.org…).
// Credencial: Authorization: Bearer <ICAL_CRON_TOKEN> (o CRON_SECRET). Sin función activa o sin credencial configurada: 404 (no se revela nada).
// No sincroniza un calendario cuya última sincronización tenga menos de LIMITS.cronMinAgeMinutes. No devuelve URLs ni contenido de feeds.
async function run(req: Request) {
    const expected = cronToken();
    if (!icalEnabled() || !expected) return new NextResponse("No encontrado", { status: 404 });
    if (!authorized(req, expected)) return NextResponse.json({ ok: false, error: "No autorizado" }, { status: 401 });

    const cutoff = new Date(Date.now() - LIMITS.cronMinAgeMinutes * 60_000).toISOString();
    const list = await createClient().from("hostal_ical_calendars").select("id, last_sync_at").eq("is_active", true).not("import_url", "is", null)
        .or(`last_sync_at.is.null,last_sync_at.lt.${cutoff}`).order("last_sync_at", { ascending: true, nullsFirst: true });
    if (list.error) return NextResponse.json({ ok: false, error: "No se pudieron leer los calendarios" }, { status: 500 });

    const results = await syncMany(serverDb(), (list.data ?? []).map((r: { id: string }) => r.id), { trigger: "cron" });
    return NextResponse.json({ ok: results.every((r) => r.status !== "error"), synced: results.length, results });
}

export async function GET(req: Request) { return run(req); }
export async function POST(req: Request) { return run(req); }

import { buildIcs, type ExportEvent } from "@/lib/ical/builder";
import { icalEnabled } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const notFound = () => new Response("No encontrado", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

// GET /api/public/ical/<token>.ics — ocupación de UNA habitación para UN canal (Booking o Airbnb).
// La autorización ES el token (256 bits, uno por habitación y canal; regenerable). Token desconocido, calendario inactivo o
// función desactivada responden lo mismo (404): no se revela qué existe. Solo fechas: nunca nombres, teléfonos, notas ni importes.
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
    if (!icalEnabled()) return notFound();
    const { token: raw } = await ctx.params;
    const token = String(raw ?? "").replace(/\.ics$/i, "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(token)) return notFound();

    // INT-64C: tampoco exportar con el SQL anterior si aún falta la migración de integridad.
    const db = serverDb();
    const ready = await db.rpc("hostal_ical_review_ready");
    if (ready.error || ready.data !== true) return notFound();
    const r = await db.rpc("hostal_ical_export_events", { p_token: token });
    const d = r.data as { found?: boolean; active?: boolean; events?: ExportEvent[] } | null;
    if (r.error || !d?.found || !d.active) return notFound();

    return new Response(buildIcs(Array.isArray(d.events) ? d.events : []), {
        status: 200,
        headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": 'inline; filename="ocupacion.ics"',
            "Cache-Control": "private, max-age=300",
            "X-Robots-Tag": "noindex",
        },
    });
}

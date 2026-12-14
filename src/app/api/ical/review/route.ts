import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/server";
import { icalEnabled } from "@/lib/ical/config";
import { serverDb } from "@/lib/ical/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const disabled = () => NextResponse.json({ ok: false, error: "La integración iCal está desactivada" }, { status: 503 });

export async function GET() {
    const auth = await requirePermission("ical:read");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return disabled();
    const result = await serverDb().rpc("hostal_ical_review_data");
    if (result.error) return NextResponse.json({ ok: false, error: "La revisión todavía no está disponible en este entorno" }, { status: 503 });
    return NextResponse.json({ ok: true, data: result.data });
}

const schema = z.object({
    event_id: z.number().int().positive(),
    action: z.enum(["link", "copy", "independent", "reopen", "release"]),
    target_id: z.number().int().positive().nullable().optional(),
    expected_version: z.number().int().nonnegative(),
}).strict().superRefine((v, ctx) => {
    if ((v.action === "link" || v.action === "copy") && !v.target_id) ctx.addIssue({ code: "custom", message: "Falta el destino" });
    if (v.action !== "link" && v.action !== "copy" && v.target_id != null) ctx.addIssue({ code: "custom", message: "Destino inesperado" });
});

export async function POST(req: Request) {
    const auth = await requirePermission("ical:admin");
    if ("response" in auth) return auth.response;
    if (!icalEnabled()) return disabled();
    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "Cuerpo inválido" }, { status: 400 }); }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Acción inválida" }, { status: 400 });
    const v = parsed.data;
    const r = await serverDb().rpc("hostal_ical_review_event", {
        p_event_id: v.event_id, p_action: v.action, p_target_id: v.target_id ?? null,
        p_expected_version: v.expected_version, p_actor: auth.user.id,
    });
    if (r.error) {
        const stale = r.error.message.includes("REVISION_DESACTUALIZADA");
        const unavailable = /function|schema cache/i.test(r.error.message);
        const denied = r.error.message.includes("REVISION_NO_AUTORIZADA");
        const dependent = r.error.message.includes("RAIZ_CON_COPIAS_DEPENDIENTES");
        return NextResponse.json({ ok: false, error: dependent ? "Este evento tiene copias asociadas. Resuelve sus dependencias antes de convertirlo en copia." : stale ? "El evento cambió. Actualiza y vuelve a revisarlo." : unavailable ? "La revisión todavía no está disponible en este entorno" : "No se pudo confirmar la acción. Revisa fechas, estado y permisos." }, { status: denied ? 403 : unavailable ? 503 : 409 });
    }
    return NextResponse.json({ ok: true });
}

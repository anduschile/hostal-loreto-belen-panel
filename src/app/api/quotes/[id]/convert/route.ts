import { requirePermission } from "@/lib/auth/server";
import { NextResponse, after } from "next/server";
import { conversionEnabled } from "@/lib/quotes/acceptanceConfig";

// Conversión supervisada de una cotización ACEPTADA en reservas (LB-COT-02).
//  - Cerrada por omisión: sin QUOTE_CONVERSION_ENABLED=1 responde 404 y no toca la base. NUNCA es automática.
//  - GET: datos para la pantalla de asignación (solo lectura). POST: genera las reservas; el cuerpo solo puede traer
//    asignaciones explícitas {guest_id, room_id} por clave: importes, fechas y estados salen de la cotización guardada.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };

async function gateway() {
    return (await import("@/lib/quotes/conversionRuntime")).supabaseConversionGateway;
}

export async function GET(_req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;
    if (!conversionEnabled()) return NextResponse.json({ ok: false, error: "No disponible" }, { status: 404 });
    try {
        const { getAssignmentView } = await import("@/lib/quotes/conversionService");
        const view = await getAssignmentView(await gateway(), Number((await params).id));
        if (!view) return NextResponse.json({ ok: false, error: "No encontrada" }, { status: 404 });
        return NextResponse.json({ ok: true, data: view });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: "No se pudo cargar la asignación" }, { status: 500 });
    }
}

export async function POST(req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:convert");
    if ("response" in auth) return auth.response;
    if (!conversionEnabled()) return NextResponse.json({ ok: false, error: "No disponible" }, { status: 404 });
    try {
        const body = await req.json().catch(() => null);
        if (!body || typeof body !== "object") return NextResponse.json({ ok: false, error: "Solicitud inválida" }, { status: 400 });
        const { convertQuote } = await import("@/lib/quotes/conversionService");
        const out = await convertQuote(await gateway(), {
            quoteId: Number((await params).id),
            assignments: (body as any).assignments,
            confirmedEquivalences: (body as any).confirmedEquivalences,
            initialStatus: (body as any).initialStatus,
            actorRef: auth.user?.id,
        });
        // Aviso al cliente DESPUÉS de responder; una falla de correo no deshace la conversión ya confirmada.
        if (out.result === "generadas") {
            const initial = (body as any).initialStatus === "confirmed" ? "confirmed" : "pending";
            after(async () => { const { notifyConversionDone } = await import("@/lib/quotes/notificationsRuntime"); await notifyConversionDone(Number((await params).id), out.reservation_ids, initial); });
        }
        const status = out.result === "generadas" || out.result === "ya_generadas" ? 200 : out.result === "conflicto" ? 409 : out.result === "no_convertible" ? 409 : 422;
        return NextResponse.json({ ok: status === 200, ...out }, { status });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: "No se pudieron generar las reservas; no se creó ninguna." }, { status: 500 });
    }
}

import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { supabaseQuoteRepo } from "@/lib/quotes/repository";
import { changeQuoteStatusManually, deleteQuoteDraft, updateQuoteDraft } from "@/lib/quotes/service";
import { quoteDeps } from "@/lib/quotes/deps";
import { QUOTE_STATUSES } from "@/lib/quotes/calc";

export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;

    try {
        const quote = await supabaseQuoteRepo.getQuote(Number((await params).id));
        if (!quote) return NextResponse.json({ ok: false, error: "No encontrada" }, { status: 404 });
        return NextResponse.json({ ok: true, data: quote });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
    }
}

// Edición completa: solo borradores. Los totales se recalculan en el servidor.
export async function PUT(req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:write");
    if ("response" in auth) return auth.response;

    try {
        const q = await updateQuoteDraft(quoteDeps, Number((await params).id), await req.json());
        return NextResponse.json({ ok: true, data: q });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

// Cambio de estado manual de RECEPCIÓN. Pasa por la máquina de estados (LB-COT-02): solo desde «enviada» y con vigencia
// hacia aceptada / rechazada / vencida; no reabre estados terminales ni acepta borradores. No genera reservas.
export async function PATCH(req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:write");
    if ("response" in auth) return auth.response;

    try {
        const { status } = await req.json();
        if (!QUOTE_STATUSES.includes(status)) throw new Error("Estado no válido.");
        const q = await changeQuoteStatusManually(quoteDeps, Number((await params).id), status);
        return NextResponse.json({ ok: true, data: q });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

// Solo borradores.
export async function DELETE(_req: Request, { params }: Params) {
    const auth = await requirePermission("quotes:delete");
    if ("response" in auth) return auth.response;

    try {
        await deleteQuoteDraft(quoteDeps, Number((await params).id));
        return NextResponse.json({ ok: true });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

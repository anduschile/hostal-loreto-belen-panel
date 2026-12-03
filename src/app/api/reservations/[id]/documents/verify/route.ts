import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { actorRef } from "@/lib/docs/actor";
import { verifyPending } from "@/lib/docs/repository";
import { fail, featureOff, notAvailable, parseId } from "@/lib/docs/http";

export const dynamic = "force-dynamic";

// POST: repite la comprobación documental de un check-out que quedó «verificación pendiente» por un fallo técnico.
// Si el cálculo ahora funciona, la verificación queda resuelta; lo que falte sigue como alerta documental normal.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("docs:write");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const out = await verifyPending(id, await actorRef(auth.user));
        revalidatePath("/panel/dashboard"); revalidatePath("/panel/documentos");
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

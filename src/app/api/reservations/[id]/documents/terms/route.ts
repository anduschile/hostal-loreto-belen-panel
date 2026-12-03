import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { actorRef } from "@/lib/docs/actor";
import { adjustTerms } from "@/lib/docs/repository";
import { adjustTermsSchema } from "@/lib/validators/docs";
import { fail, featureOff, notAvailable, parseId, readJson } from "@/lib/docs/http";

export const dynamic = "force-dynamic";

// POST: ajuste JUSTIFICADO de los requisitos de ESTA operación (no cambia la empresa ni otras operaciones). Solo superadmin.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("docs:adjust");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const parsed = adjustTermsSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        const out = await adjustTerms(id, parsed.data, await actorRef(auth.user));
        revalidatePath("/panel/dashboard"); revalidatePath("/panel/documentos");
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

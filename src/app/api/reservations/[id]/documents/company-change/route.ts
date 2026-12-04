import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { actorRef } from "@/lib/docs/actor";
import { can } from "@/lib/auth/permissions";
import { resolveCompanyChange } from "@/lib/docs/repository";
import { companyChangeSchema } from "@/lib/validators/docs";
import { fail, featureOff, notAvailable, parseId, readJson } from "@/lib/docs/http";

export const dynamic = "force-dynamic";

// POST: resuelve EXPLÍCITAMENTE la revisión pendiente tras un cambio de empresa (con motivo; queda usuario y fecha en el historial).
//  · nuevas_condiciones: la reserva adopta las condiciones de la empresa actual (recepción puede hacerlo: no debilita ningún requisito).
//  · sin_seguimiento: excepción que retira el seguimiento de esa operación: solo quien puede ajustar requisitos (superadministrador).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("docs:write");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const parsed = companyChangeSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        if (parsed.data.action === "sin_seguimiento" && !can(auth.role, "docs:adjust")) {
            return NextResponse.json({ ok: false, error: "Solo el superadministrador puede retirar el seguimiento documental de una operación." }, { status: 403 });
        }
        const out = await resolveCompanyChange(id, parsed.data.action, parsed.data.reason, await actorRef(auth.user));
        revalidatePath("/panel/dashboard"); revalidatePath("/panel/documentos");
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

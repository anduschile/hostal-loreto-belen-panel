import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { actorRef } from "@/lib/docs/actor";
import { incorporateCurrent, incorporationScope } from "@/lib/docs/repository";
import { incorporateCurrentSchema } from "@/lib/validators/docs";
import { fail, featureOff, notAvailable, parseId, readJson } from "@/lib/docs/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

// GET: alcance PREVIO de la incorporación supervisada (cantidad y detalle). No modifica nada.
// Alcance: estadías vigentes de la empresa (alojados y confirmadas próximas) que aún no tienen condiciones. No incluye historia finalizada.
export async function GET(_req: Request, { params }: Ctx) {
    const auth = await requirePermission("companies:terms");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de empresa inválido" }, { status: 400 });
        const rows = await incorporationScope(id);
        return NextResponse.json({ ok: true, count: rows.length, rows: rows.slice(0, 50) });
    } catch (e) { return fail(e); }
}

// POST: incorpora esas estadías. Exige la cantidad que el usuario vio: si el alcance cambió, se rechaza (ALCANCE_CAMBIO).
// No marca ningún documento como recibido; registra usuario y origen en el historial.
export async function POST(req: Request, { params }: Ctx) {
    const auth = await requirePermission("companies:terms");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de empresa inválido" }, { status: 400 });
        const parsed = incorporateCurrentSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        const out = await incorporateCurrent(id, parsed.data.expected, await actorRef(auth.user));
        revalidatePath("/panel/dashboard"); revalidatePath("/panel/documentos");
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { actorRef } from "@/lib/docs/actor";
import { can } from "@/lib/auth/permissions";
import { addDocRef, getMissing, getPendingVerifications, getReservationSummary, getReservationTerms, invalidateDocRef, listRefs } from "@/lib/docs/repository";
import { docRefCreateSchema, docRefInvalidateSchema } from "@/lib/validators/docs";
import { fail, featureOff, notAvailable, parseId, readJson } from "@/lib/docs/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const refresh = () => { revalidatePath("/panel/dashboard"); revalidatePath("/panel/documentos"); };

// GET: ficha documental de la reserva (condiciones de la operación, documentos y lo que falta)
export async function GET(_req: Request, { params }: Ctx) {
    const auth = await requirePermission("docs:read");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const reservation = await getReservationSummary(id);
        if (!reservation) return NextResponse.json({ ok: false, error: "Reserva no encontrada" }, { status: 404 });
        const [terms, missing, refs, pending] = await Promise.all([getReservationTerms(id), getMissing(id), listRefs(id), getPendingVerifications()]);
        return NextResponse.json({ ok: true, data: { reservation, terms, missing, refs, can: { adjust: can(auth.role, "docs:adjust") }, verification_pending: pending.some((p) => p.reservation_id === id) } });
    } catch (e) { return fail(e); }
}

// POST: registrar una referencia documental (no marca la reserva como facturada ni toca montos)
export async function POST(req: Request, { params }: Ctx) {
    const auth = await requirePermission("docs:write");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const parsed = docRefCreateSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        const out = await addDocRef(id, parsed.data, await actorRef(auth.user));
        refresh();
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

// PATCH: invalidar una referencia (exige motivo; si el requisito queda sin cubrir, la alerta reaparece)
export async function PATCH(req: Request, { params }: Ctx) {
    const auth = await requirePermission("docs:write");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
        const parsed = docRefInvalidateSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        // El documento debe pertenecer a la reserva de la URL (no se invalida por id ajeno)
        if (!(await listRefs(id)).some((r) => r.id === parsed.data.ref_id)) return NextResponse.json({ ok: false, error: "El documento no pertenece a esta reserva" }, { status: 404 });
        const out = await invalidateDocRef(parsed.data.ref_id, parsed.data.reason, await actorRef(auth.user));
        refresh();
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

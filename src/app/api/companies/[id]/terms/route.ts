import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { actorRef } from "@/lib/docs/actor";
import { getCompanyTerms, setCompanyTerms } from "@/lib/docs/repository";
import { companyTermsSchema } from "@/lib/validators/docs";
import { fail, featureOff, notAvailable, parseId, readJson } from "@/lib/docs/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

// GET: condiciones comerciales y documentales de la empresa (por id). Empresa sin configurar => todo apagado.
export async function GET(_req: Request, { params }: Ctx) {
    const auth = await requirePermission("companies:read");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de empresa inválido" }, { status: 400 });
        return NextResponse.json({ ok: true, data: await getCompanyTerms(id) });
    } catch (e) { return fail(e); }
}

// PUT: modifica las condiciones. Configuración sensible: solo perfiles con «companies:terms» (matriz centralizada).
// Solo afecta a operaciones NUEVAS: cada reserva conserva la copia de las condiciones con que se acordó.
export async function PUT(req: Request, { params }: Ctx) {
    const auth = await requirePermission("companies:terms");
    if ("response" in auth) return auth.response;
    if (featureOff()) return notAvailable();
    try {
        const id = parseId((await params).id);
        if (!id) return NextResponse.json({ ok: false, error: "ID de empresa inválido" }, { status: 400 });
        const parsed = companyTermsSchema.safeParse(await readJson(req));
        if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        const out = await setCompanyTerms(id, { ...parsed.data, notes: parsed.data.notes ?? null }, await actorRef(auth.user));
        return NextResponse.json({ ok: true, ...out });
    } catch (e) { return fail(e); }
}

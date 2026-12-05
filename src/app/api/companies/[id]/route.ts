import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { companyUpdateSchema, parsePositiveId, discountError } from "@/lib/validators/companies";

const supabase = createClient();

// PATCH: Update company
export async function PATCH(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("companies:write");
    if ("response" in auth) return auth.response;

    try {
        const id = parsePositiveId((await params).id);
        if (!id) return NextResponse.json({ error: "ID de empresa inválido" }, { status: 400 });

        // SEG-04: lista explícita de campos (strict); id/created_at/updated_at los gestiona el servidor.
        const body = await req.json().catch(() => undefined);
        const parsed = companyUpdateSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        }

        // Descuento parcial: si llega solo tipo o solo valor, se valida la combinación efectiva con lo guardado.
        const d = parsed.data;
        if ((d.discount_type !== undefined) !== (d.discount_value !== undefined)) {
            const { data: current, error: curErr } = await supabase
                .from("hostal_companies")
                .select("discount_type, discount_value")
                .eq("id", id)
                .single();
            if (curErr || !current) {
                return NextResponse.json({ error: "Empresa no encontrada" }, { status: 404 });
            }
            const msg = discountError(d.discount_type ?? current.discount_type, d.discount_value ?? Number(current.discount_value));
            if (msg) return NextResponse.json({ error: msg }, { status: 400 });
        }

        const { error } = await supabase
            .from("hostal_companies")
            .update({
                ...parsed.data,
                updated_at: new Date().toISOString()
            })
            .eq("id", id);

        if (error) throw error;

        return NextResponse.json({ success: true });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

// DELETE: Deactivate company (Soft Delete preference) or Hard Delete
// User requested toggle functionality, so usually PATCH is enough, but strictly implementing DELETE
// to map to deactivation as requested in Option A.
export async function DELETE(
    req: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("companies:write");
    if ("response" in auth) return auth.response;

    try {
        const id = parsePositiveId((await params).id);
        if (!id) return NextResponse.json({ error: "ID de empresa inválido" }, { status: 400 });

        // Option A: Soft delete (set is_active = false)
        const { error } = await supabase
            .from("hostal_companies")
            .update({ is_active: false })
            .eq("id", id);

        if (error) throw error;

        return NextResponse.json({ success: true });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

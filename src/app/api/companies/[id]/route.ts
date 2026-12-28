import { requirePermission } from "@/lib/auth/server";
import { can } from "@/lib/auth/permissions";
import { COMMERCIAL_FIELDS, changesCommercialTerms } from "@/lib/companies/commercialTerms";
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

        // LB-COORD-32: sin el permiso de convenios no se cambia descuento, crédito, precios ni vigencia.
        if (!can(auth.role, "companies:discounts")) {
            const { data: stored, error: storedErr } = await supabase
                .from("hostal_companies")
                .select("discount_type, discount_value, credit_days, precio_preferencial, precio_normal, is_active")
                .eq("id", id)
                .maybeSingle();
            if (storedErr) throw storedErr;
            if (!stored) return NextResponse.json({ error: "Empresa no encontrada" }, { status: 404 });
            if (changesCommercialTerms(stored, parsed.data)) {
                return NextResponse.json({ error: "No tiene permiso para modificar descuentos ni convenios." }, { status: 403 });
            }
            // Lo que no cambió no se reescribe.
            for (const k of COMMERCIAL_FIELDS) delete (parsed.data as Record<string, unknown>)[k];
        }

        // Descuento parcial: si llega solo tipo o solo valor, se valida la combinación efectiva con lo guardado.
        // El UPDATE queda condicionado a que esos valores sigan vigentes (control optimista, sin migración):
        // así dos solicitudes simultáneas, válidas por separado, no pueden producir una combinación inválida.
        const d = parsed.data;
        let guard: { discount_type: string | null; discount_value: unknown } | null = null;
        if ((d.discount_type !== undefined) !== (d.discount_value !== undefined)) {
            const { data: current, error: curErr } = await supabase
                .from("hostal_companies")
                .select("discount_type, discount_value")
                .eq("id", id)
                .maybeSingle();
            if (curErr) throw curErr;
            if (!current) return NextResponse.json({ error: "Empresa no encontrada" }, { status: 404 });
            const msg = discountError(d.discount_type ?? current.discount_type, d.discount_value ?? Number(current.discount_value));
            if (msg) return NextResponse.json({ error: msg }, { status: 400 });
            guard = { discount_type: current.discount_type ?? null, discount_value: current.discount_value ?? null };
        }

        let q = supabase
            .from("hostal_companies")
            .update({
                ...parsed.data,
                updated_at: new Date().toISOString()
            })
            .eq("id", id);
        if (guard) {
            // null → .is(); valores no nulos → .eq()
            q = guard.discount_type === null ? q.is("discount_type", null) : q.eq("discount_type", guard.discount_type);
            q = guard.discount_value === null ? q.is("discount_value", null) : q.eq("discount_value", guard.discount_value as any);
        }
        const { data: updated, error } = await q.select("id");
        if (error) throw error;

        if (!updated || updated.length === 0) {
            if (guard) {
                return NextResponse.json(
                    { error: "La empresa fue modificada por otra solicitud mientras se guardaba. Recarga los datos e inténtalo de nuevo." },
                    { status: 409 }
                );
            }
            return NextResponse.json({ error: "Empresa no encontrada" }, { status: 404 });
        }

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
    const auth = await requirePermission("companies:discounts");
    if ("response" in auth) return auth.response;

    try {
        const id = parsePositiveId((await params).id);
        if (!id) return NextResponse.json({ error: "ID de empresa inválido" }, { status: 400 });

        // Option A: Soft delete (set is_active = false)
        const { data: updated, error } = await supabase
            .from("hostal_companies")
            .update({ is_active: false })
            .eq("id", id)
            .select("id");

        if (error) throw error;
        if (!updated || updated.length === 0) {
            return NextResponse.json({ error: "Empresa no encontrada" }, { status: 404 });
        }

        return NextResponse.json({ success: true });
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

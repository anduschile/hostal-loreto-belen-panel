import { requirePermission } from "@/lib/auth/server";
import { can } from "@/lib/auth/permissions";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";

// GET: List companies
export async function GET() {
    const auth = await requirePermission("companies:read");
    if ("response" in auth) return auth.response;

    try {
        const { data, error } = await supabaseAdmin
            .from("hostal_companies")
            .select("*")
            .order("name", { ascending: true });

        if (error) throw error;

        return NextResponse.json(data);
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

// POST: Create company
export async function POST(req: Request) {
    const auth = await requirePermission("companies:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();

        // Basic validation
        if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
            return NextResponse.json({ error: "El nombre de la empresa es obligatorio." }, { status: 400 });
        }

        // LB-COORD-32: descuentos y crédito solo para quien puede gestionar convenios.
        const asksTerms = (body.discount_type && body.discount_type !== "ninguno") || Number(body.discount_value) > 0 || Number(body.credit_days) > 0;
        if (asksTerms && !can(auth.role, "companies:discounts")) {
            return NextResponse.json({ error: "No tiene permiso para definir descuentos ni crédito de una empresa." }, { status: 403 });
        }

        // Sanitization and defaults
        const companyData = {
            name: body.name.trim(),
            rut: body.rut?.trim() || null,
            contact_name: body.contact_name?.trim() || null,
            contact_email: body.contact_email?.trim() || null,
            contact_phone: body.contact_phone?.trim() || null,
            notes: body.notes?.trim() || null,
            discount_type: ['porcentaje', 'monto_fijo', 'ninguno'].includes(body.discount_type)
                ? body.discount_type
                : 'ninguno',
            discount_value: body.discount_type === 'ninguno'
                ? 0
                : (Number(body.discount_value) || 0),
            credit_days: Number(body.credit_days) || 0,
            is_active: body.is_active !== undefined ? Boolean(body.is_active) : true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        const { data: created, error } = await supabaseAdmin
            .from("hostal_companies")
            .insert(companyData)
            .select("id")
            .single();

        if (error) {
            console.error("Supabase insert error:", error);
            // Return specific DB error if possible, otherwise generic
            return NextResponse.json({ error: error.message || "Error al insertar la empresa en la base de datos." }, { status: 400 });
        }

        return NextResponse.json({ success: true, id: created.id });
    } catch (error: any) {
        console.error("API Error:", error);
        return NextResponse.json({ error: error.message || "Error interno del servidor." }, { status: 500 });
    }
}

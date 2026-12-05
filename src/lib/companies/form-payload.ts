// SEG-04: al editar, formData parte del registro completo (id, created_at, updated_at, columnas documentales...).
// La API rechaza campos fuera de su contrato, así que se envía SOLO lo que el formulario edita; y al EDITAR solo lo que
// el usuario modificó, para no convertir un null histórico (p. ej. precio sin configurar) en 0 sin que nadie lo toque.
export const COMPANY_FORM_FIELDS = ["name", "rut", "contact_name", "contact_email", "contact_phone", "notes", "discount_type", "discount_value", "credit_days", "precio_preferencial", "precio_normal", "is_active"] as const;

export function buildCompanyPayload(f: Record<string, any>, original?: Record<string, any> | null) {
    const out: Record<string, unknown> = {};
    for (const k of COMPANY_FORM_FIELDS) {
        const v = f[k];
        if (original) {
            const o = original[k];
            if ((v ?? null) === (o ?? null)) continue; // sin cambios: se conserva lo guardado (incluido null)
        }
        out[k] = k === "name" ? String(v ?? "").trim() : v === undefined ? null : v;
    }
    if (!original) { // alta: valores por defecto
        out.discount_type = f.discount_type ?? "ninguno";
        out.discount_value = Number(f.discount_value) || 0;
        out.credit_days = Number(f.credit_days) || 0;
        out.precio_preferencial = Number(f.precio_preferencial) || 0;
        out.precio_normal = Number(f.precio_normal) || 0;
        out.is_active = f.is_active ?? true;
    }
    return out;
}


// LB-COORD-32 — campos que forman el convenio comercial de una empresa (PURO).
export const COMMERCIAL_FIELDS = ["discount_type", "discount_value", "credit_days", "precio_preferencial", "precio_normal", "is_active"] as const;

/** true si la actualización cambia alguno respecto de lo guardado (el formulario reenvía todos). */
export function changesCommercialTerms(stored: Record<string, unknown>, update: Record<string, unknown>): boolean {
    const norm = (k: string, v: unknown) =>
        k === "discount_type" ? String(v ?? "ninguno") : k === "is_active" ? String(v !== false) : String(Number(v ?? 0));
    return COMMERCIAL_FIELDS.some((k) => update[k] !== undefined && norm(k, update[k]) !== norm(k, stored[k]));
}

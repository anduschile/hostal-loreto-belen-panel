// LB-COORD-32 — Candado tarifario (módulo PURO). Decide qué total puede quedar guardado en una reserva.
// Regla base (PANEL-54): el importe acordado no se recalcula. Solo superadmin puede fijar otro, con motivo.

/** Canales cuyo precio lo define el canal, no la tarifa pública. */
export const OTA_SOURCES: ReadonlySet<string> = new Set(["booking", "airbnb", "expedia"]);

export type PriceShape = {
    fulfillment_type?: string | null;
    company_id?: number | null;
    status?: string | null;
    source?: string | null;
    room_id?: number | null;
};

/** Particular directa: la única a la que aplica la tarifa oficial. */
export function isParticularDirect(r: PriceShape): boolean {
    return (r.fulfillment_type ?? "INTERNAL") === "INTERNAL" && r.company_id == null && r.status !== "blocked"
        && !OTA_SOURCES.has(String(r.source ?? "").toLowerCase()) && !!r.room_id;
}

export type PriceDecision =
    | { ok: true; total: number | null; exception: boolean }
    | { ok: false; status: 403 | 400; code: "precio_bloqueado" | "motivo_requerido"; message: string; allowed: number[] };

/** Totales que se pueden elegir (además de conservar) al cambiar la duración de una particular directa. */
export function durationOptions(a: { oldTotal: number; oldNights: number; newNights: number; officialNightly: number | null }): number[] {
    const out: number[] = [];
    if (a.oldNights >= 1 && a.newNights >= 1 && a.oldNights !== a.newNights) {
        if (a.oldTotal > 0 && a.oldTotal % a.oldNights === 0) out.push((a.oldTotal / a.oldNights) * a.newNights); // tarifa acordada
        if (a.officialNightly) out.push(a.officialNightly * a.newNights); // tarifa oficial vigente
    }
    return [...new Set(out)];
}

/** Edición de una reserva existente. `requested` = undefined significa «no se envió precio»: se conserva. */
export function decideEditPrice(a: {
    isSuperadmin: boolean;
    stored: PriceShape & { total_price: number | null; nights: number };
    next: PriceShape & { nights: number };
    requested: number | undefined;
    officialNightly: number | null;
    reason: string | null;
}): PriceDecision {
    const stored = a.stored.total_price;
    const storedValue = stored ?? 0;
    if (a.requested === undefined || a.requested === storedValue) return { ok: true, total: stored, exception: false };
    const requested = a.requested;
    const particular = isParticularDirect(a.next);

    let allowed: number[] = [];
    if (storedValue > 0) {
        if (particular && isParticularDirect(a.stored)) {
            allowed = durationOptions({ oldTotal: storedValue, oldNights: a.stored.nights, newNights: a.next.nights, officialNightly: a.officialNightly });
            if (allowed.includes(requested)) return { ok: true, total: requested, exception: false };
        }
    } else if (a.next.status !== "blocked") {
        // Nunca se pactó un precio (0 o vacío): se admite ingresarlo por primera vez.
        if (!particular || !a.officialNightly) return { ok: true, total: requested, exception: false };
        allowed = [a.officialNightly * a.next.nights];
        if (allowed.includes(requested)) return { ok: true, total: requested, exception: false };
    }

    if (!a.isSuperadmin) {
        return { ok: false, status: 403, code: "precio_bloqueado", allowed, message: storedValue > 0
            ? "El precio acordado no se puede cambiar. Si corresponde una excepción, la autoriza un superadministrador."
            : "El primer precio de esta reserva debe ser la tarifa oficial vigente. Si corresponde una excepción, la autoriza un superadministrador." };
    }
    if (!a.reason?.trim()) {
        return { ok: false, status: 400, code: "motivo_requerido", allowed, message: "Indique el motivo del cambio de precio." };
    }
    return { ok: true, total: requested, exception: true };
}

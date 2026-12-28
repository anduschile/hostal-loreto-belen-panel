// LB-TAR-01 / WEB-67A — repositorio de la tarifa pública centralizada (hostal_public_rates).
// Fuente canónica única para reservas particulares directas y para la API pública de
// disponibilidad. NUNCA lee ni escribe hostal_quote_rates (cotizador empresarial) ni
// hostal_companies (convenios): son fuentes distintas a propósito.

import { createClient } from "@/lib/supabase/server";
import { ROOM_TYPES, type PublicRoomType } from "@/lib/public-api/schema";

export type PublicRateRow = {
    room_type: PublicRoomType;
    nightly_rate_clp: number;
    currency: string;
    updated_at: string;
    updated_by: string | null;
};

export type PublicRateHistoryRow = {
    id: number;
    room_type: string;
    old_rate_clp: number | null;
    new_rate_clp: number | null;
    actor: string;
    reason: string | null;
    changed_at: string;
};

/** Tarifas configuradas hoy, indexadas por tipo. Un tipo ausente = sin tarifa (nunca 0). */
export async function getPublicRates(): Promise<Record<PublicRoomType, PublicRateRow | null>> {
    const { data, error } = await createClient()
        .from("hostal_public_rates")
        .select("room_type, nightly_rate_clp, currency, updated_at, updated_by");
    if (error) throw new Error(error.message);

    const byType = Object.fromEntries(ROOM_TYPES.map((t) => [t, null])) as Record<PublicRoomType, PublicRateRow | null>;
    for (const row of data ?? []) {
        if ((ROOM_TYPES as readonly string[]).includes(row.room_type)) {
            byType[row.room_type as PublicRoomType] = row as PublicRateRow;
        }
    }
    return byType;
}

/** Tarifa pública final (CLP, con IVA) por noche para un tipo, o null si no hay ninguna configurada. */
export async function getPublicRate(roomType: string): Promise<number | null> {
    const { data, error } = await createClient().rpc("hostal_public_rate_clp", { p_room_type: roomType });
    if (error) throw new Error(error.message);
    const n = Number(data);
    // Defensivo: la función solo debe devolver null o un entero > 0. Cualquier otra cosa
    // (incluida una forma inesperada de la respuesta) se trata como "sin tarifa configurada",
    // nunca como un precio real.
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** Alta/edición: tarifa > 0 obligatoria. Deja registro en hostal_public_rates_history con `actor`. */
export async function setPublicRate(roomType: PublicRoomType, rateClp: number, actor: string, reason: string | null, expectedRateClp: number | null) {
    // LB-COORD-32: solo escribe si la tarifa sigue siendo la que la persona vio (RATE_CHANGED en caso contrario).
    const { data, error } = await createClient().rpc("hostal_admin_set_public_rate_checked", {
        p_room_type: roomType,
        p_rate_clp: Math.round(rateClp),
        p_actor: actor,
        p_reason: reason ?? null,
        p_expected_rate_clp: expectedRateClp,
    });
    if (error) throw new Error(error.message);
    return data as PublicRateRow;
}

/** Retira la tarifa de un tipo (vuelve a "sin tarifa configurada", nunca a 0). */
export async function clearPublicRate(roomType: PublicRoomType, actor: string, reason?: string | null) {
    const { error } = await createClient().rpc("hostal_admin_clear_public_rate", {
        p_room_type: roomType,
        p_actor: actor,
        p_reason: reason ?? null,
    });
    if (error) throw new Error(error.message);
}

export async function getPublicRateHistory(limit = 50): Promise<PublicRateHistoryRow[]> {
    const { data, error } = await createClient()
        .from("hostal_public_rates_history")
        .select("id, room_type, old_rate_clp, new_rate_clp, actor, reason, changed_at")
        .order("changed_at", { ascending: false })
        .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []) as PublicRateHistoryRow[];
}

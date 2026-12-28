// LB-COORD-32 — lecturas y registro que necesita el candado tarifario (service_role, solo servidor).
import { createClient } from "@/lib/supabase/server";
import { getPublicRate } from "@/lib/public-rates/repository";
import { ROOM_TYPES } from "@/lib/public-api/schema";

export type StoredPrice = {
    total_price: number | null;
    nights: number | null;
    company_id: number | null;
    company_name_snapshot: string | null;
    discount_type_snapshot: string | null;
    discount_value_snapshot: number | null;
    credit_days_snapshot: number | null;
};

export async function fetchStoredPrice(id: number): Promise<StoredPrice | null> {
    const { data, error } = await createClient()
        .from("hostal_reservations")
        .select("total_price, nights, company_id, company_name_snapshot, discount_type_snapshot, discount_value_snapshot, credit_days_snapshot")
        .eq("id", id)
        .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as StoredPrice | null) ?? null;
}

export async function officialNightlyRate(roomId: number | null | undefined): Promise<number | null> {
    if (!roomId) return null;
    const { data, error } = await createClient().from("hostal_rooms").select("room_type").eq("id", roomId).maybeSingle();
    if (error) throw new Error(error.message);
    const type = typeof data?.room_type === "string" ? data.room_type.toLowerCase() : null;
    return type && (ROOM_TYPES as readonly string[]).includes(type) ? getPublicRate(type) : null;
}

export type CompanySnapshots = Pick<StoredPrice, "company_name_snapshot" | "discount_type_snapshot" | "discount_value_snapshot" | "credit_days_snapshot">;

/** Condiciones del convenio leídas de la base: nunca se toman del navegador. */
export async function companySnapshots(companyId: number | null | undefined): Promise<CompanySnapshots> {
    const none = { company_name_snapshot: null, discount_type_snapshot: null, discount_value_snapshot: null, credit_days_snapshot: null };
    if (!companyId) return none;
    const { data, error } = await createClient().from("hostal_companies").select("name, discount_type, discount_value, credit_days").eq("id", companyId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return none;
    return {
        company_name_snapshot: data.name ?? null,
        discount_type_snapshot: data.discount_type ?? null,
        discount_value_snapshot: data.discount_value ?? null,
        credit_days_snapshot: data.credit_days ?? null,
    };
}

export async function recordPriceException(row: { reservation_id: number; actor: string; old_total: number | null; new_total: number | null; reason: string }) {
    const { error } = await createClient().from("hostal_reservation_price_audit").insert(row);
    if (error) throw new Error(`No se pudo registrar la excepción de precio: ${error.message}`);
}

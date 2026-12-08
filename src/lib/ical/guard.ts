// LB-35 — Guarda de frescura: la web pública NO ofrece ni acepta solicitudes para un tipo de habitación cuya ocupación
// importada de Booking/Airbnb no esté verificada recientemente. Falla CERRADO: ante cualquier duda, «no verificable».
//  · Solo cuenta un calendario ACTIVO y con URL de importación (una habitación aún no conectada no se ve afectada).
//  · Desactualizado = nunca sincronizó con éxito o su último éxito es más antiguo que ICAL_MAX_STALE_MINUTES (por omisión 120,
//    mínimo 30; la sincronización programada corre cada 30 min, así que tolera ~3 corridas fallidas).
//  · Con LB_ICAL_SYNC distinto de 1 no hace nada (comportamiento actual intacto).
import { icalEnabled, type Env } from "./config";

export const DEFAULT_MAX_STALE_MINUTES = 120;
export const MIN_MAX_STALE_MINUTES = 30;

// Cliente mínimo (el de Supabase en servidor; en pruebas, uno simulado).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = { from(table: string): any };

export type Freshness =
    | { enforced: false }
    | { enforced: true; unknown: true; staleTypes: Set<string> } // no se pudo verificar: se asume incierto TODO
    | { enforced: true; unknown: false; staleTypes: Set<string> };

export function maxStaleMinutes(env: Env = process.env): number {
    const n = Number((env.ICAL_MAX_STALE_MINUTES ?? "").trim());
    return Number.isFinite(n) && n >= MIN_MAX_STALE_MINUTES ? Math.floor(n) : DEFAULT_MAX_STALE_MINUTES;
}

export async function checkFreshness(db: Q, opts: { env?: Env; now?: number } = {}): Promise<Freshness> {
    const env = opts.env ?? process.env;
    if (!icalEnabled(env)) return { enforced: false };
    const now = opts.now ?? Date.now();
    try {
        const cals = await db.from("hostal_ical_calendars").select("room_id, last_success_at").eq("is_active", true).not("import_url", "is", null);
        if (cals.error) return { enforced: true, unknown: true, staleTypes: new Set() };
        const limit = now - maxStaleMinutes(env) * 60_000;
        const staleRooms = ((cals.data ?? []) as { room_id: number; last_success_at: string | null }[])
            .filter((c) => !c.last_success_at || !(Date.parse(c.last_success_at) >= limit))
            .map((c) => c.room_id);
        if (staleRooms.length === 0) return { enforced: true, unknown: false, staleTypes: new Set() };
        const rooms = await db.from("hostal_rooms").select("id, room_type").in("id", staleRooms);
        if (rooms.error) return { enforced: true, unknown: true, staleTypes: new Set() };
        return { enforced: true, unknown: false, staleTypes: new Set(((rooms.data ?? []) as { room_type: string }[]).map((r) => String(r.room_type).toLowerCase())) };
    } catch {
        return { enforced: true, unknown: true, staleTypes: new Set() };
    }
}

/** ¿Es incierta la disponibilidad de este tipo de habitación? */
export function isUncertain(f: Freshness, roomType: string): boolean {
    if (!f.enforced) return false;
    return f.unknown || f.staleTypes.has(roomType.toLowerCase());
}

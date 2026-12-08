// LB-35 — Lectura/escritura de la configuración de calendarios para las rutas de administración (servidor, service_role).
// Las URL privadas de importación y los tokens de exportación NUNCA salen de aquí hacia un navegador, salvo la URL de exportación
// completa para superadmin (la necesita para pegarla en Booking/Airbnb). La URL de importación solo se devuelve enmascarada.
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import type { SyncCounts } from "./sync";

export type CalendarRow = {
    id: string; room_id: number; channel: "booking" | "airbnb"; import_url: string | null; export_token: string; is_active: boolean;
    last_sync_at: string | null; last_success_at: string | null; last_status: "never" | "ok" | "error" | "held";
    last_error: string | null; consecutive_failures: number; last_counts: SyncCounts | null;
};

export const CALENDAR_COLUMNS = "id, room_id, channel, import_url, export_token, is_active, last_sync_at, last_success_at, last_status, last_error, consecutive_failures, last_counts";

/** «ical.booking.com/…a1b2»: reconoce el calendario sin revelar la ruta ni el token. */
export function maskImportUrl(url: string | null): string | null {
    if (!url) return null;
    try {
        const u = new URL(url);
        return `${u.hostname}/…${url.replace(/[?#&=/]+$/, "").slice(-4)}`;
    } catch {
        return "(URL guardada)";
    }
}

/** ¿Otro calendario ya usa esta misma URL de importación? (error típico: pegar el feed de una categoría en varias habitaciones). */
export async function importUrlInUse(db: ReturnType<typeof createClient>, url: string, excludeId?: string): Promise<boolean | "error"> {
    const r = await db.from("hostal_ical_calendars").select("id").eq("import_url", url);
    if (r.error) return "error";
    return ((r.data ?? []) as { id: string }[]).some((x) => x.id !== excludeId);
}

export function exportUrl(baseUrl: string, token: string): string {
    return `${baseUrl.replace(/\/+$/, "")}/api/public/ical/${token}.ics`;
}

export function newExportToken(): string {
    return randomBytes(32).toString("hex"); // 64 hex = 256 bits
}

export function publicBaseUrl(reqUrl: string, env: Record<string, string | undefined> = process.env): string {
    const fixed = (env.ICAL_PUBLIC_BASE_URL ?? "").trim();
    return /^https:\/\/[^\s/]+$/.test(fixed.replace(/\/+$/, "")) ? fixed.replace(/\/+$/, "") : new URL(reqUrl).origin;
}

/** Fila lista para el navegador. `withSecrets` (solo superadmin) añade la URL de exportación. */
export function toClient(row: CalendarRow, opts: { withSecrets: boolean; baseUrl: string; activeBlocks: number }) {
    return {
        id: row.id,
        room_id: row.room_id,
        channel: row.channel,
        has_import_url: !!row.import_url,
        import_url_masked: maskImportUrl(row.import_url),
        is_active: row.is_active,
        last_sync_at: row.last_sync_at,
        last_success_at: row.last_success_at,
        last_status: row.last_status,
        last_error: row.last_error,
        consecutive_failures: row.consecutive_failures,
        last_counts: row.last_counts,
        active_blocks: opts.activeBlocks,
        export_url: opts.withSecrets ? exportUrl(opts.baseUrl, row.export_token) : null,
    };
}

export async function listAdminData(opts: { withSecrets: boolean; baseUrl: string }) {
    const db = createClient();
    const [rooms, cals, blocks] = await Promise.all([
        db.from("hostal_rooms").select("id, code, name, room_type, status, is_archived").eq("is_archived", false).order("sort_order", { ascending: true }).order("id", { ascending: true }),
        db.from("hostal_ical_calendars").select(CALENDAR_COLUMNS).order("room_id", { ascending: true }).order("channel", { ascending: true }),
        db.from("hostal_ical_events").select("calendar_id").eq("state", "active").gte("end_date", new Date().toISOString().slice(0, 10)),
    ]);
    if (rooms.error) throw new Error("No se pudieron leer las habitaciones");
    if (cals.error) throw new Error("No se pudieron leer los calendarios");
    const counts = new Map<string, number>();
    for (const b of (blocks.data ?? []) as { calendar_id: string }[]) counts.set(b.calendar_id, (counts.get(b.calendar_id) ?? 0) + 1);
    return {
        rooms: ((rooms.data ?? []) as { id: number; code: string; name: string; room_type: string }[]).map((r) => ({ id: r.id, code: r.code, name: r.name, room_type: r.room_type })),
        calendars: ((cals.data ?? []) as CalendarRow[]).map((c) => toClient(c, { ...opts, activeBlocks: counts.get(c.id) ?? 0 })),
    };
}

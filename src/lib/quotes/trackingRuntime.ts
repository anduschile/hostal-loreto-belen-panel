// LB-COT-02 — Lecturas REALES (solo lectura, solo servidor) del seguimiento comercial: conteos para los indicadores,
// reservas vinculadas, historial y avisos operativos. Solo se usa con la aceptación o la conversión activas (migraciones 02-03
// aplicadas); con las banderas apagadas ninguna función toca columnas o tablas nuevas.
// Nunca importar desde un componente cliente.
import { createClient } from "../supabase/server";
import { acceptanceEnabled, conversionEnabled } from "./acceptanceConfig";
import { todayInChile, type ConversionStatus, type QuoteEvent } from "./stateMachine";
import { buildTrackedQuote, type TrackedQuote, type TrackedReservation } from "./trackingModel";
import { formatQuoteCode } from "./calc";
import type { QuoteRow } from "./service";

export const trackingEnabled = () => acceptanceEnabled() || conversionEnabled();

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

/** Período de los indicadores (por fecha de creación). Se declara en la respuesta y en pantalla. */
export const SUMMARY_DAYS = 90;

export type QuoteSummary = {
    /** Alcance declarado de los conteos: se calculan en la base sobre TODAS las filas del período, no sobre la lista paginada. */
    period: { days: number; since: string; basis: "fecha de creación" };
    period_counts: { creadas: number; enviadas_vigentes: number; aceptadas: number; rechazadas: number; vencidas: number };
    /** Pendientes de acción: NO dependen del período (una cotización aceptada sin asignar sigue pendiente aunque sea antigua). */
    attention: { pendientes_asignacion: number; conflictos: number; scope: "todas las cotizaciones aceptadas con el flujo electrónico, sin límite de período" } | null;
};

const count = async (q: any): Promise<number> => { const { count: c, error } = await q; fail(error); return c ?? 0; };
const head = () => createClient().from("hostal_quotes").select("id", { count: "exact", head: true });

export async function quoteSummary(now: Date = new Date()): Promise<QuoteSummary> {
    const today = todayInChile(now);
    const since = new Date(now.getTime() - SUMMARY_DAYS * 86400000).toISOString();
    const [creadas, vigentes, aceptadas, rechazadas, vencidas] = await Promise.all([
        count(head().gte("created_at", since)),
        count(head().gte("created_at", since).eq("status", "enviada").gte("valid_until", today)),
        count(head().gte("created_at", since).eq("status", "aceptada")),
        count(head().gte("created_at", since).eq("status", "rechazada")),
        // vencidas: marcadas, o enviadas cuya vigencia ya pasó (vencimiento perezoso)
        count(head().gte("created_at", since).or(`status.eq.vencida,and(status.eq.enviada,valid_until.lt.${today})`)),
    ]);
    let attention: QuoteSummary["attention"] = null;
    if (trackingEnabled()) {
        const [pend, conf] = await Promise.all([
            count(head().eq("status", "aceptada").not("accepted_via", "is", null).eq("conversion_status", "pendiente_asignacion")),
            count(head().eq("status", "aceptada").not("accepted_via", "is", null).eq("conversion_status", "conflicto_disponibilidad")),
        ]);
        attention = { pendientes_asignacion: pend, conflictos: conf, scope: "todas las cotizaciones aceptadas con el flujo electrónico, sin límite de período" };
    }
    return { period: { days: SUMMARY_DAYS, since, basis: "fecha de creación" }, period_counts: { creadas, enviadas_vigentes: vigentes, aceptadas, rechazadas, vencidas }, attention };
}

/** Reservas vinculadas por cotización (solo cuenta; el detalle va en loadTracked). */
export async function reservationCounts(quoteIds: number[]): Promise<Record<number, number>> {
    // hostal_reservations.quote_id lo crea la migración 03: sin la conversión activa NO se consulta (esquema 01+02 con la aceptación encendida).
    if (!conversionEnabled() || quoteIds.length === 0) return {};
    const { data, error } = await createClient().from("hostal_reservations").select("quote_id").in("quote_id", quoteIds);
    fail(error);
    const out: Record<number, number> = {};
    for (const r of (data ?? []) as { quote_id: number }[]) out[r.quote_id] = (out[r.quote_id] ?? 0) + 1;
    return out;
}

/** Seguimiento completo de una cotización: historial (tabla append-only) y reservas vinculadas. */
export async function loadTracked(quote: QuoteRow): Promise<TrackedQuote> {
    if (!trackingEnabled()) return buildTrackedQuote(quote, [], []);
    const db = createClient();
    // Las reservas vinculadas (columna quote_id, migración 03) solo se leen con la conversión activa.
    const withReservations = conversionEnabled();
    const none = { data: [], error: null } as { data: unknown[] | null; error: { message: string } | null };
    const [ev, rs, rooms] = await Promise.all([
        db.from("hostal_quote_events").select("type, actor, created_at, detail").eq("quote_id", quote.id).order("created_at", { ascending: true }).order("id", { ascending: true }),
        withReservations ? db.from("hostal_reservations").select("id, code, room_id, check_in, check_out, status, total_price").eq("quote_id", quote.id).order("check_in") : Promise.resolve(none),
        withReservations ? db.from("hostal_rooms").select("id, code") : Promise.resolve(none),
    ]);
    fail(ev.error); fail(rs.error); fail(rooms.error);
    const roomCode = new Map(((rooms.data ?? []) as { id: number; code: string }[]).map((r) => [r.id, r.code]));
    const events: QuoteEvent[] = ((ev.data ?? []) as any[]).map((e) => ({ type: e.type, actor: e.actor, at: e.created_at, detail: e.detail ?? undefined }));
    const reservations: TrackedReservation[] = ((rs.data ?? []) as any[]).map((r) => ({ id: r.id, code: r.code, room: roomCode.get(r.room_id) ?? String(r.room_id ?? "—"), check_in: r.check_in, check_out: r.check_out, status: String(r.status), total_price: r.total_price ?? 0 }));
    return buildTrackedQuote(quote, events, reservations);
}

export type AttentionItem = { id: number; code: string; company_name: string; responded_at: string | null; conversion: ConversionStatus };
export type AttentionList = { total: number; shown: number; items: AttentionItem[] };

/** Cotizaciones aceptadas que requieren intervención (dashboard). `total` es el conteo real; `items` está acotado a `limit`. */
export async function attentionList(limit = 8): Promise<AttentionList> {
    if (!trackingEnabled()) return { total: 0, shown: 0, items: [] };
    const { data, count: total, error } = await createClient().from("hostal_quotes")
        .select("id, number, company_name, responded_at, conversion_status", { count: "exact" })
        .eq("status", "aceptada").not("accepted_via", "is", null).in("conversion_status", ["pendiente_asignacion", "conflicto_disponibilidad"])
        .order("conversion_status", { ascending: false }) // conflicto_disponibilidad antes que pendiente_asignacion
        .order("responded_at", { ascending: true, nullsFirst: false }).limit(limit);
    fail(error);
    const items = ((data ?? []) as any[]).map((q) => ({ id: q.id, code: formatQuoteCode(q.number), company_name: q.company_name, responded_at: q.responded_at, conversion: q.conversion_status as ConversionStatus }));
    return { total: total ?? items.length, shown: items.length, items };
}

// LB-COT-02 — Repositorio FICTICIO en memoria para la conversión (pruebas y demostración). Reproduce las reglas de la RPC SQL
// (todo o nada, idempotencia, conflictos, sin overlap autorizado). La garantía real se prueba en la base aislada.
import type { ConversionGateway, ConversionItem, GenerateResult, GuestInfo, RoomInfo } from "./conversionService";
import type { QuoteRow } from "./service";
import { findOverlaps, type OverlapReservation } from "../reservations/overlap";

export type MemoryReservation = OverlapReservation & { code: string; quote_id?: number | null; quote_item_key?: string | null; guest_id?: number; total_price?: number; fulfillment_type: string; adults?: number; companions_json?: { name: string; document: string; guest_id?: number | null }[] };

export function createMemoryGateway(seed: { quotes: QuoteRow[]; rooms: RoomInfo[]; guests: GuestInfo[]; reservations?: MemoryReservation[] }, now: () => Date = () => new Date()) {
    const guests: GuestInfo[] = [...seed.guests];
    const quotes = new Map<number, QuoteRow>(seed.quotes.map((q): [number, QuoteRow] => [q.id, { ...q }]));
    const reservations: MemoryReservation[] = [...(seed.reservations ?? [])];
    const events: { quote_id: number; type: string; detail?: unknown }[] = [];
    let nextId = Math.max(0, ...reservations.map((r) => r.id)) + 1;
    /** Si se define, falla al insertar la reserva N-ésima (1-based): simula un error a mitad de la conversión. */
    const faults = { failAtInsert: 0 };

    const gw: ConversionGateway & { quotes: typeof quotes; reservations: MemoryReservation[]; events: typeof events; faults: typeof faults; addGuest(g: { full_name: string; document_number?: string | null }): GuestInfo } = {
        quotes, reservations, events, faults,
        addGuest(g) { const x: GuestInfo = { id: Math.max(0, ...guests.map((y) => y.id)) + 1, full_name: g.full_name, document_number: g.document_number ?? null, is_active: true }; guests.push(x); return x; },
        async getQuote(id) { return quotes.get(id) ? { ...quotes.get(id)! } : null; },
        async listRooms() { return seed.rooms; },
        async listGuests(ids) { return guests.filter((g) => ids.includes(g.id)); },
        async searchGuests(t) { const s = t.trim().toLowerCase(); return s.length < 2 ? [] : guests.filter((g) => g.full_name.toLowerCase().includes(s) || (g.document_number ?? "").toLowerCase().includes(s)).slice(0, 15); },
        async listReservations(from, to) { return reservations.filter((r) => r.check_in < to && from < r.check_out); },
        async generate({ quoteId, items, initialStatus }) {
            const q = quotes.get(quoteId)!;
            if (q.conversion_status === "reservas_generadas") return { result: "ya_generadas", reservation_ids: reservations.filter((r) => r.quote_id === quoteId).map((r) => r.id) };
            if (q.status !== "aceptada" || !q.accepted_via) throw new Error("NO_CONVERTIBLE");
            if (items.reduce((s, i) => s + i.total, 0) !== q.total || items.reduce((s, i) => s + i.net, 0) !== q.net) throw new Error("MONTOS_NO_CUADRAN");
            // conflictos contra lo existente y dentro del plan (sin ninguna excepción administrativa para el conversor)
            const conflicts: { key: string; room_id: number; with: (number | string)[] }[] = [];
            for (const it of items) {
                const hits = findOverlaps(reservations, { room_id: it.room_id, check_in: it.check_in, check_out: it.check_out }, now()).map((h) => h.id);
                const inPlan = items.filter((o) => o.key < it.key && o.room_id === it.room_id && o.check_in < it.check_out && it.check_in < o.check_out).map((o) => o.key);
                if (hits.length || inPlan.length) conflicts.push({ key: it.key, room_id: it.room_id, with: [...hits, ...inPlan] });
            }
            if (conflicts.length) {
                if (q.conversion_status === "pendiente_asignacion") q.conversion_status = "conflicto_disponibilidad";
                events.push({ quote_id: quoteId, type: "conversion_conflicto", detail: { conflicts } });
                return { result: "conflicto", conflicts };
            }
            // TODO O NADA: se inserta sobre una copia y solo se confirma al final
            const staged: MemoryReservation[] = []; let n = 0;
            for (const it of items as ConversionItem[]) {
                n++;
                if (faults.failAtInsert === n) throw new Error("fallo simulado durante la conversión");
                staged.push({ id: nextId + staged.length, code: `COT${String(q.number).padStart(4, "0")}-${String(n).padStart(2, "0")}`, status: initialStatus, room_id: it.room_id, guest_id: it.guest_id, check_in: it.check_in, check_out: it.check_out, fulfillment_type: "INTERNAL", quote_id: quoteId, quote_item_key: it.key, total_price: it.total, adults: it.adults, companions_json: it.companions.map((c) => ({ name: c.name, document: c.document, ...(c.guest_id !== null ? { guest_id: c.guest_id } : {}) })) });
            }
            nextId += staged.length; reservations.push(...staged);
            q.conversion_status = "reservas_generadas";
            events.push({ quote_id: quoteId, type: "conversion_completada", detail: { count: staged.length } });
            return { result: "generadas", reservation_ids: staged.map((s) => s.id) } as GenerateResult;
        },
    };
    return gw;
}

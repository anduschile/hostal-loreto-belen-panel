// LB-COT-02 — Pasarela REAL (Supabase, solo servidor, service_role) de la conversión supervisada. SOLO se usa con
// QUOTE_CONVERSION_ENABLED=1 y las migraciones 02-03 aplicadas (hoy NO aplicadas). Nunca importar desde un componente cliente.
import { createClient } from "../supabase/server";
import type { ConversionGateway, GuestInfo, RoomInfo } from "./conversionService";
import type { QuoteRow } from "./service";

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

export const supabaseConversionGateway: ConversionGateway = {
    async getQuote(id) {
        const { data, error } = await createClient().from("hostal_quotes").select("*").eq("id", id).maybeSingle();
        fail(error); return (data as QuoteRow) ?? null;
    },
    async listRooms() {
        const { data, error } = await createClient().from("hostal_rooms").select("id, code, name, room_type, capacity_adults, capacity_children, status, is_archived").order("sort_order");
        fail(error); return (data ?? []) as RoomInfo[];
    },
    async listGuests(ids) {
        if (!ids.length) return [];
        const { data, error } = await createClient().from("hostal_guests").select("id, full_name, document_id, is_active").in("id", ids);
        fail(error); return ((data ?? []) as any[]).map((g) => ({ id: g.id, full_name: g.full_name, document_number: g.document_id, is_active: g.is_active })) as GuestInfo[];
    },
    async searchGuests(text) {
        const t = text.trim().replace(/[%,()]/g, "");
        if (t.length < 2) return [];
        const { data, error } = await createClient().from("hostal_guests").select("id, full_name, document_id, is_active").eq("is_active", true).or(`full_name.ilike.%${t}%,document_id.ilike.%${t}%`).limit(15);
        fail(error); return ((data ?? []) as any[]).map((g) => ({ id: g.id, full_name: g.full_name, document_number: g.document_id, is_active: g.is_active })) as GuestInfo[];
    },
    async listReservations(from, to) {
        const { data, error } = await createClient().from("hostal_reservations")
            .select("id, code, room_id, fulfillment_type, status, check_in, check_out, hold_expires_at").lt("check_in", to).gt("check_out", from).not("room_id", "is", null);
        fail(error); return (data ?? []) as any[];
    },
    async generate({ quoteId, items, initialStatus, actorRef }) {
        // Una sola transacción en la base (todo o nada, idempotente, con el candado de inventario): migración 03.
        const { data, error } = await createClient().rpc("hostal_quote_generate_reservations", { p_quote_id: quoteId, p_items: items, p_initial_status: initialStatus, p_actor_ref: actorRef ?? null });
        fail(error);
        const r = data as { result: string; reservation_ids?: number[]; conflicts?: any[] };
        if (r.result === "conflicto") return { result: "conflicto", conflicts: r.conflicts ?? [] };
        return { result: r.result === "ya_generadas" ? "ya_generadas" : "generadas", reservation_ids: r.reservation_ids ?? [] };
    },
};

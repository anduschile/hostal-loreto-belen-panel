// LB-COT-02 — Modelo de SEGUIMIENTO comercial: convierte (cotización + historial + reservas vinculadas) en lo que muestra la pantalla.
// Puro. La misma función servirá con datos reales cuando existan las tablas (migraciones 02-03); hoy se alimenta con repositorios
// ficticios en memoria que ejecutan los flujos reales (envío, aceptación, conversión).
import { effectiveStatus, CONVERSION_LABELS, type ConversionStatus, type QuoteEvent } from "./stateMachine";
import { formatQuoteCode, type QuoteStatus } from "./calc";
import type { QuoteRow } from "./service";

export type TrackedReservation = { id: number; code: string; room: string; check_in: string; check_out: string; status: string; total_price: number };

export type TrackedQuote = {
    id: number;
    code: string;
    company_name: string;
    total: number;
    status: QuoteStatus; // estado comercial EFECTIVO (una enviada vencida se muestra como vencida)
    stored_status: QuoteStatus;
    conversion: ConversionStatus;
    conversion_label: string;
    send: null | {
        first_sent_at: string | null;
        last_sent_at: string;
        resends: number;
        to: string | null;
        provider_message_id: string | null;
        /** El proveedor ACEPTÓ el mensaje; la entrega NO está confirmada (falta el webhook del proveedor). */
        delivery: "no_confirmada" | "entregada" | "rebotada";
        delivery_label: string;
    };
    response: null | { at: string | null; decision: "aceptada" | "rechazada"; origin: "cliente" | "recepcion" | null; origin_label: string; reason: string | null };
    legacy_accepted: boolean; // aceptada antes del flujo: nunca genera reservas
    conflicts: { key: string; room_id: number }[];
    reservations: TrackedReservation[];
    events: { at: string; type: string; label: string; actor: string }[];
};

const DELIVERY_LABEL = { no_confirmada: "Aceptado por el proveedor de correo · entrega NO confirmada", entregada: "Entregado", rebotada: "Rebotó" } as const;
const ACTOR_LABEL = { recepcion: "Recepción", cliente: "Cliente", sistema: "Sistema" } as const;

export function eventLabel(e: QuoteEvent): string {
    const d = e.detail ?? {};
    switch (e.type) {
        case "enviada": return `Enviada${d.to ? ` a ${d.to}` : ""} · aceptada por el proveedor de correo`;
        case "reenviada": return `Reenviada${d.to ? ` a ${d.to}` : ""}`;
        case "aceptada_cliente": return "Aceptada por el cliente mediante el enlace (acredita posesión del enlace; no es firma electrónica certificada)";
        case "aceptada_recepcion": return "Aceptación registrada por recepción";
        case "rechazada_cliente": return `Rechazada por el cliente${d.has_reason ? " (con motivo)" : ""}`;
        case "rechazada_recepcion": return "Rechazo registrado por recepción";
        case "vencida": return "Vencida sin respuesta";
        case "conversion_pendiente": return "Conversión pendiente de asignación";
        case "conversion_conflicto": return "Conflicto de disponibilidad: no se generó ninguna reserva";
        case "conversion_completada": return `Reservas generadas${typeof d.count === "number" ? ` (${d.count})` : ""}`;
        case "enlace_emitido": return "Enlace de respuesta emitido";
        case "enlace_revocado": return "Enlaces anteriores revocados (reemplazados)";
        case "notificacion_reclamada": return "Aviso por correo reservado";
        case "notificacion_resultado": {
            const who = d.kind === "aceptacion_cliente" ? "al cliente (aceptación)" : d.kind === "reservas_cliente" ? "al cliente (reservas generadas)" : d.kind === "rechazo_interna" ? "al hostal (rechazo)" : "al hostal (aceptación)";
            const r = d.result === "enviado" ? "aceptado por el proveedor de correo" : d.result === "simulado" ? "modo simulado: NO salió" : d.result === "omitido" ? "omitido" : "FALLÓ (la respuesta del cliente igualmente quedó registrada)";
            return `Aviso ${who}: ${r}`;
        }
    }
}

export function buildTrackedQuote(q: QuoteRow, events: QuoteEvent[], reservations: TrackedReservation[], now: Date = new Date()): TrackedQuote {
    const evs = [...events].sort((a, b) => a.at.localeCompare(b.at));
    const sends = evs.filter((e) => e.type === "enviada" || e.type === "reenviada");
    const last = sends[sends.length - 1];
    const conflictEv = [...evs].reverse().find((e) => e.type === "conversion_conflicto");
    const conversion = (q.conversion_status ?? "sin_reservas") as ConversionStatus;
    const decided = q.status === "aceptada" || q.status === "rechazada";
    const delivery = ((last?.detail?.delivery as string) ?? "no_confirmada") as "no_confirmada" | "entregada" | "rebotada";
    return {
        id: q.id, code: formatQuoteCode(q.number), company_name: q.company_name, total: q.total,
        status: effectiveStatus(q, now), stored_status: q.status,
        conversion, conversion_label: CONVERSION_LABELS[conversion],
        send: last || q.sent_at ? {
            first_sent_at: q.first_sent_at ?? sends[0]?.at ?? q.sent_at,
            last_sent_at: (last?.at ?? q.sent_at)!,
            resends: Math.max(0, sends.length - 1),
            to: (last?.detail?.to as string) ?? null,
            provider_message_id: (last?.detail?.provider_message_id as string) ?? null,
            delivery, delivery_label: DELIVERY_LABEL[delivery],
        } : null,
        response: decided ? {
            at: q.responded_at ?? null, decision: q.status as "aceptada" | "rechazada", origin: q.accepted_via ?? (q.status === "rechazada" ? (evs.some((e) => e.type === "rechazada_cliente") ? "cliente" : "recepcion") : null),
            origin_label: q.status === "aceptada" ? (q.accepted_via === "cliente" ? "por el cliente (enlace)" : q.accepted_via === "recepcion" ? "por recepción" : "origen no registrado (anterior al flujo electrónico)") : evs.some((e) => e.type === "rechazada_cliente") ? "por el cliente (enlace)" : "por recepción",
            reason: q.rejection_reason ?? null,
        } : null,
        legacy_accepted: q.status === "aceptada" && !q.accepted_via,
        conflicts: ((conflictEv?.detail as any)?.conflicts ?? []).map((c: any) => ({ key: String(c.key), room_id: Number(c.room_id) })),
        reservations,
        events: evs.filter((e) => e.type !== "notificacion_reclamada").map((e) => ({ at: e.at, type: e.type, label: eventLabel(e), actor: ACTOR_LABEL[e.actor] })),
    };
}

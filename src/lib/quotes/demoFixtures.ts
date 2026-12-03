// LB-COT-02 — Cotizaciones FICTICIAS para diseñar la página pública y el seguimiento comercial.
// Ningún dato es real: empresas, personas y correos son inventados. No se conecta a Supabase.
// La página pública solo las usa si QUOTE_PUBLIC_DEMO=1 (por omisión, /cotizacion/* responde 404).

import { buildPublicQuoteView, type DecisionOutcome, type PublicDecision, type PublicQuoteView } from "./publicQuote";
import { calculateQuote, rangeDates, recurringDates } from "./calc";
import { frozenAmounts, type QuoteRow } from "./service";
import type { ConversionStatus } from "./stateMachine";

export const DEMO_NOW = new Date("2026-12-06T15:00:00Z");

const base = (over: Partial<QuoteRow>): QuoteRow => ({
    id: 1, number: 1, company_id: null, company_name: "Constructora Ficticia Austral SpA", company_rut: "76.000.000-0", contact_name: "Contacto Ficticio", contact_email: "contacto@ejemplo.invalid",
    check_in: "2026-12-14", check_out: "2026-12-30",
    lines: [
        { occupancy: "doble", rooms: 2, nights: 5, dates: rangeDates("2026-12-14", "2026-12-19"), rate_override: 50420, rate_with_iva: 60000, passengers: ["Persona Ficticia A / Persona Ficticia B", "Persona Ficticia C"] },
        { occupancy: "single", rooms: 1, nights: 6, dates: recurringDates("2026-12-14", "2027-01-01", [1, 2]), rate_override: 33613, rate_with_iva: 40000 },
    ],
    discount_type: "porcentaje", discount_value: 10, discount_label: "Descuento convenio", gross: 0, discount: 0, net: 0, iva: 0, total: 0,
    validity_days: 7, valid_until: "2026-12-12", conditions: "Habitaciones con baño privado.\nIncluye desayuno.\nIncluye estacionamiento privado sin costo, sujeto a disponibilidad.", notes: null,
    status: "enviada", sent_at: "2026-12-05T13:00:00Z", ...over,
});

// Los importes salen del MISMO cálculo que usa el sistema real (calculateQuote): ningún total se escribe a mano, así que
// líneas, subtotal, descuento, neto, IVA y total cuadran exactamente (antes un subtotal fijo y líneas redondeadas por separado
// producían $1 de diferencia).
const fixTotals = (q: QuoteRow): QuoteRow => {
    const c = calculateQuote({ lines: q.lines, rates: { single: 0, doble: 0, triple: 0, cuadruple: 0 }, discount_type: q.discount_type, discount_value: q.discount_value });
    return { ...q, gross: c.gross, discount: c.discount, net: c.net, iva: c.iva, total: c.total };
};

export type DemoScenario = "demo-vigente" | "demo-aceptada" | "demo-asignada" | "demo-confirmada" | "demo-rechazada" | "demo-vencida" | "demo-conflicto";

const QUOTES: Record<DemoScenario, QuoteRow> = {
    "demo-vigente": fixTotals(base({ number: 21, valid_until: "2026-12-12" })),
    "demo-aceptada": fixTotals(base({ number: 22, status: "aceptada", accepted_via: "cliente", conversion_status: "pendiente_asignacion" })),
    "demo-asignada": fixTotals(base({ number: 26, status: "aceptada", accepted_via: "cliente", conversion_status: "reservas_generadas" })),
    "demo-confirmada": fixTotals(base({ number: 27, status: "aceptada", accepted_via: "cliente", conversion_status: "reservas_generadas" })),
    "demo-rechazada": fixTotals(base({ number: 23, status: "rechazada" })),
    "demo-vencida": fixTotals(base({ number: 24, valid_until: "2026-12-01" })),
    "demo-conflicto": fixTotals(base({ number: 25 })),
};

export function isDemoScenario(t: string): t is DemoScenario {
    return Object.prototype.hasOwnProperty.call(QUOTES, t);
}

export function demoPublicView(s: DemoScenario): PublicQuoteView {
    const q = QUOTES[s];
    const calc = frozenAmounts(q)!; // misma función que la página real y el PDF
    return buildPublicQuoteView(q, calc.lines.map((l) => l.subtotal), DEMO_NOW, { reservationStatuses: s === "demo-confirmada" ? ["confirmed", "confirmed", "confirmed"] : s === "demo-asignada" ? ["pending", "pending", "pending"] : undefined });
}

/** Simula (sin red ni escritura) lo que respondería el servidor real a la decisión del cliente. */
export function simulateDecision(s: DemoScenario, decision: PublicDecision): DecisionOutcome {
    if (s === "demo-conflicto") return { result: "conflicto" };
    if (s === "demo-vencida") return { result: "vencida" };
    if (s === "demo-aceptada" || s === "demo-asignada" || s === "demo-confirmada") return { result: "ya_respondida", decision: "aceptar" };
    if (s === "demo-rechazada") return { result: "ya_respondida", decision: "rechazar" };
    return { result: "registrada", decision, conversion: decision === "aceptar" ? "pendiente_asignacion" : "sin_reservas" };
}

// ---------- Seguimiento comercial (diseño del panel) ----------

export type DemoTrackedQuote = {
    id: number; code: string; company: string; total: number; status: "borrador" | "enviada" | "aceptada" | "rechazada" | "vencida";
    conversion: ConversionStatus; sent_at: string | null; responded_at: string | null; accepted_via: "cliente" | "recepcion" | null; reservations: string[];
    events: { at: string; label: string; actor: string }[];
};

export const DEMO_TRACKED: DemoTrackedQuote[] = [
    { id: 1, code: "COT-0021", company: "Constructora Ficticia Austral SpA", total: 756000, status: "enviada", conversion: "sin_reservas", sent_at: "2026-12-05T13:00:00Z", responded_at: null, accepted_via: null, reservations: [],
      events: [{ at: "2026-12-05T13:00:00Z", label: "Enviada (aceptada por el proveedor de correo)", actor: "Recepción" }] },
    { id: 2, code: "COT-0022", company: "Minera Ejemplo Patagonia Ltda.", total: 1240000, status: "aceptada", conversion: "pendiente_asignacion", sent_at: "2026-12-02T10:00:00Z", responded_at: "2026-12-03T16:20:00Z", accepted_via: "cliente", reservations: [],
      events: [{ at: "2026-12-02T10:00:00Z", label: "Enviada", actor: "Recepción" }, { at: "2026-12-03T16:20:00Z", label: "Aceptada por el cliente (enlace)", actor: "Cliente" }, { at: "2026-12-03T16:20:00Z", label: "Conversión pendiente de asignación", actor: "Sistema" }] },
    { id: 3, code: "COT-0023", company: "Servicios Ficticios del Sur SA", total: 480000, status: "aceptada", conversion: "conflicto_disponibilidad", sent_at: "2026-12-01T09:00:00Z", responded_at: "2026-12-01T18:00:00Z", accepted_via: "cliente", reservations: [],
      events: [{ at: "2026-12-01T09:00:00Z", label: "Enviada", actor: "Recepción" }, { at: "2026-12-01T18:00:00Z", label: "Aceptada por el cliente (enlace)", actor: "Cliente" }, { at: "2026-12-01T18:01:00Z", label: "Conflicto de disponibilidad (hab. 4, 7–9 dic)", actor: "Sistema" }] },
    { id: 4, code: "COT-0019", company: "Transportes Ejemplo Ltda.", total: 360000, status: "aceptada", conversion: "reservas_generadas", sent_at: "2026-11-25T09:00:00Z", responded_at: "2026-11-26T11:00:00Z", accepted_via: "recepcion", reservations: ["R-1041", "R-1042", "R-1043"],
      events: [{ at: "2026-11-25T09:00:00Z", label: "Enviada", actor: "Recepción" }, { at: "2026-11-26T11:00:00Z", label: "Aceptada por recepción (llamada telefónica)", actor: "Recepción" }, { at: "2026-11-26T11:30:00Z", label: "3 reservas generadas", actor: "Recepción" }] },
    { id: 5, code: "COT-0018", company: "Agroexportadora Ficticia SpA", total: 210000, status: "rechazada", conversion: "sin_reservas", sent_at: "2026-11-20T09:00:00Z", responded_at: "2026-11-21T08:00:00Z", accepted_via: null, reservations: [],
      events: [{ at: "2026-11-20T09:00:00Z", label: "Enviada", actor: "Recepción" }, { at: "2026-11-21T08:00:00Z", label: "Rechazada por el cliente (motivo: fechas cambiaron)", actor: "Cliente" }] },
    { id: 6, code: "COT-0017", company: "Consultora Ejemplo Ltda.", total: 150000, status: "vencida", conversion: "sin_reservas", sent_at: "2026-11-10T09:00:00Z", responded_at: null, accepted_via: null, reservations: [],
      events: [{ at: "2026-11-10T09:00:00Z", label: "Enviada", actor: "Recepción" }, { at: "2026-11-18T00:00:00Z", label: "Vencida (sin respuesta)", actor: "Sistema" }] },
    { id: 7, code: "COT-0024", company: "Nueva Empresa Ficticia SpA", total: 90000, status: "borrador", conversion: "sin_reservas", sent_at: null, responded_at: null, accepted_via: null, reservations: [], events: [] },
];

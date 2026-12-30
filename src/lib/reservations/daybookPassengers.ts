// LB-COORD-42: conteo de pasajeros del Libro del Día.
// Fuente canónica de ocupación = adults + children (reserva). companions_json es el registro NOMINAL de
// acompañantes (excluye al titular, que está en guest_id). Nunca se suman acompañantes a la ocupación declarada:
// se comparan y, si difieren, solo se advierte. No altera reservas, tarifas ni facturación.
import { reservationTooltipFacts, type TooltipReservation } from "./tooltipFacts";

export type PassengerInput = TooltipReservation & { id?: number; room_id?: number | null; fulfillment_type?: string | null; guest_id?: number | null };

export type PassengerBreakdown = {
    adults: number;
    children: number;
    declared: number;            // adultos + niños declarados (ocupación prevista)
    companionNames: string[];
    companionsRegistered: number; // acompañantes con o sin nombre
    holder: number;               // 1 si hay titular
    registered: number;           // titular + acompañantes registrados
    nights: number;
    gap: number;                  // registered - declared
    discrepancy: "none" | "missing" | "extra";
};

const DAY = 86_400_000;
export function nightsBetween(checkIn: string, checkOut: string): number {
    const a = Date.parse(String(checkIn).slice(0, 10) + "T00:00:00Z"), b = Date.parse(String(checkOut).slice(0, 10) + "T00:00:00Z");
    return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / DAY)) : 0;
}

const n = (v: unknown) => { const x = Number(v ?? 0); return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0; };

export function passengerBreakdown(r: PassengerInput): PassengerBreakdown {
    const f = reservationTooltipFacts(r);
    const adults = n(r.adults), children = n(r.children), declared = adults + children;
    const companionsRegistered = f.companionNames.length + f.unnamedCompanions;
    const holder = r.guest_name && r.guest_name.trim() ? 1 : 0;
    const registered = holder + companionsRegistered;
    const gap = registered - declared;
    // Sin acompañantes registrados y 1 pasajero declarado: es una reserva individual normal, no hay discrepancia.
    const discrepancy = gap === 0 ? "none" : gap < 0 ? "missing" : "extra";
    return { adults, children, declared, companionNames: f.companionNames, companionsRegistered, holder, registered, nights: nightsBetween(r.check_in, r.check_out), gap, discrepancy };
}

export function discrepancyMessage(b: PassengerBreakdown): string | null {
    if (b.discrepancy === "none") return null;
    if (b.discrepancy === "missing") return `Faltan ${-b.gap} pasajero(s) por registrar: declarados ${b.declared}, registrados ${b.registered}. Solo informativo.`;
    return `Hay ${b.gap} persona(s) registrada(s) más que la ocupación declarada (${b.declared} declarados, ${b.registered} registrados). Revise la ocupación; no se modificó la reserva.`;
}

export type ColumnTotals = { reservations: number; rooms: number; externals: number; declaredPassengers: number; adults: number; children: number; registeredPeople: number; withDiscrepancy: number };

/** Totales de una lista de tarjetas: reservas, habitaciones (distintas, internas), pasajeros previstos y personas registradas nominalmente. */
export function columnTotals(list: PassengerInput[]): ColumnTotals {
    const rooms = new Set<number>();
    const t: ColumnTotals = { reservations: list.length, rooms: 0, externals: 0, declaredPassengers: 0, adults: 0, children: 0, registeredPeople: 0, withDiscrepancy: 0 };
    for (const r of list) {
        if (r.fulfillment_type === "EXTERNAL") t.externals++; else if (r.room_id != null) rooms.add(r.room_id);
        const b = passengerBreakdown(r);
        t.adults += b.adults; t.children += b.children; t.declaredPassengers += b.declared; t.registeredPeople += b.registered;
        if (b.discrepancy !== "none") t.withDiscrepancy++;
    }
    t.rooms = rooms.size;
    return t;
}

export type DocState = "pendiente" | "revision" | "sin_pendientes";

// ---------------------------------------------------------------------------------------------
// LB-COORD-42A: clasificación operativa del día (una sola fuente para tarjetas, contadores y pruebas).
// ---------------------------------------------------------------------------------------------
export type DayEntry = PassengerInput & { id: number; status: string; check_in: string; check_out: string; guest_id?: number | null };

const DONE = new Set(["checked_out", "salida"]);          // «salida» = equivalente heredado de checked_out
const OPEN = new Set(["pending", "confirmed"]);

export type DayClassification<T extends DayEntry> = {
    arrivalsPending: T[];    // check_in = día y aún sin check-in (pending|confirmed)
    arrivalsDone: T[];       // check_in = día y ya ingresó (checked_in, o ya salió el mismo día)
    departuresPending: T[];  // check_out = día y aún sin check-out (checked_in; confirmed = nunca ingresó, conserva el botón existente)
    departuresDone: T[];     // check_out = día y check-out realizado
    staying: T[];            // check-in efectivo y alojamiento vigente: checked_in, no externa, entrada <= día < salida
    unique: T[];             // unión SIN repetir reservas: base de los totales generales
};

export function classifyDay<T extends DayEntry>(entries: T[], date: string): DayClassification<T> {
    const d = (v: string) => String(v).slice(0, 10);
    const live = entries.filter((r) => r.status !== "cancelled" && r.status !== "rechazada"); // defensa: la consulta ya las excluye
    const isArrivalDay = (r: T) => d(r.check_in) === date;
    const isDepartureDay = (r: T) => d(r.check_out) === date;
    const arrivalsPending = live.filter((r) => isArrivalDay(r) && OPEN.has(r.status));
    const arrivalsDone = live.filter((r) => isArrivalDay(r) && (r.status === "checked_in" || DONE.has(r.status)) && d(r.check_out) >= date);
    const departuresPending = live.filter((r) => isDepartureDay(r) && (r.status === "checked_in" || (r.status === "confirmed" && d(r.check_in) < date)));
    const departuresDone = live.filter((r) => isDepartureDay(r) && DONE.has(r.status));
    // Las derivaciones (EXTERNAL) no se alojan en el hostal: nunca son «hospedados».
    const staying = live.filter((r) => r.status === "checked_in" && r.fulfillment_type !== "EXTERNAL" && d(r.check_in) <= date && d(r.check_out) > date);
    const seen = new Map<number, T>();
    for (const r of [...arrivalsPending, ...arrivalsDone, ...staying, ...departuresPending, ...departuresDone]) seen.set(r.id, r);
    return { arrivalsPending, arrivalsDone, departuresPending, departuresDone, staying, unique: [...seen.values()] };
}

/** Titulares (guest_id) que salen y llegan el mismo día en reservas distintas: posible cambio de habitación partido en dos reservas. Solo informativo. */
export function sameDayHolderOverlap<T extends DayEntry>(c: DayClassification<T>): number[] {
    const out = new Set(c.departuresPending.concat(c.departuresDone).map((r) => r.guest_id).filter((g): g is number => g != null));
    const inn = c.arrivalsPending.concat(c.arrivalsDone).map((r) => r.guest_id).filter((g): g is number => g != null);
    return [...new Set(inn.filter((g) => out.has(g)))];
}

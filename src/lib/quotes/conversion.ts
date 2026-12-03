// LB-COT-02 — Motor PURO de conversión: líneas de una cotización aceptada → plan de reservas.
//
// No toca Supabase, no consulta tarifas, no envía correos, no crea huéspedes ni asigna habitaciones por su cuenta.
// Solo transforma lo que la cotización ya guardó («congelado») más las asignaciones EXPLÍCITAS que recepción aporte.
//
// Reglas (ver docs/LB-COT-02_cotizaciones_reservas.md §6):
//  - `dates[]` de cada línea es la fuente de verdad de las noches (las líneas antiguas sin `dates` usan check_in/check_out).
//  - Noches consecutivas → un tramo. Salida = última noche del tramo + 1 día. Tramos discontinuos → reservas separadas.
//  - Una reserva por (habitación × tramo). `rooms` = cantidad de habitaciones de la línea.
//  - Los montos se reparten desde los totales ACEPTADOS (net / total de la cotización) en proporción a la tarifa congelada
//    × noches de cada reserva, con reparto por mayor resto: la suma de las reservas es EXACTAMENTE la cotizada.
//  - Nunca se recalcula con tarifas vigentes. Nunca se identifica a un huésped por nombre.
//  - Si falta huésped o habitación, la reserva queda marcada «pendiente» (blockers) y el plan no está listo.

import {
    IVA_RATE,
    effectiveDates,
    formatQuoteCode,
    normalizePassengers,
    sortDates,
    addDays,
    type Occupancy,
    type QuoteStatus,
} from "./calc";
import { findOverlaps, type OverlapReservation } from "../reservations/overlap";

export type ConversionQuote = {
    id: number;
    number: number;
    status: QuoteStatus;
    company_id: number | null;
    company_name: string;
    check_in: string;
    check_out: string;
    lines: {
        occupancy: Occupancy;
        rooms: number;
        dates?: string[];
        rate_override?: number | null;
        rate_with_iva?: number;
        passengers?: string[];
    }[];
    discount_type: string;
    discount_value: number;
    discount_label?: string | null;
    gross: number;
    discount: number;
    net: number;
    iva: number;
    total: number;
    conditions: string | null;
    notes?: string | null;
};

/**
 * Acompañante tal como lo modela el sistema de reservas (companions_json = [{ name, document, guest_id? }]): `name` obligatorio
 * (salvo que se vincule un huésped existente, de cuyo registro se toma), `document` opcional, `guest_id` solo si recepción lo
 * vincula EXPLÍCITAMENTE. Nunca se crean huéspedes ni se vincula por coincidencia de nombre.
 */
export type CompanionInput = { name?: string | null; document?: string | null; guest_id?: number | null };
export type PlanCompanion = { name: string; document: string; guest_id: number | null };
/** Asignación explícita aportada por recepción. Ningún dato se infiere por nombre. */
export type Assignment = { guest_id?: number | null; room_id?: number | null; companions?: CompanionInput[] | null };

const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Normaliza acompañantes: descarta filas vacías (sin nombre ni huésped vinculado). */
export function normalizeCompanions(raw: unknown): PlanCompanion[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((c: any) => ({
        name: clean(c?.name, 120), document: clean(c?.document, 40),
        guest_id: Number.isInteger(c?.guest_id) && c.guest_id > 0 ? (c.guest_id as number) : null,
    })).filter((c) => c.name !== "" || c.guest_id !== null);
}
/**
 * Clave `L{línea}-R{habitación}` (aplica a todos los tramos de esa habitación) o `L{línea}-R{habitación}-S{tramo}`
 * (solo ese tramo; sus campos pisan a los de la habitación). Índices desde 0.
 */
export type Assignments = Record<string, Assignment>;

export type Segment = { check_in: string; check_out: string; nights: number; dates: string[] };

export type PlanBlocker = "no_aceptada" | "falta_huesped" | "falta_habitacion" | "solape_en_plan" | "sin_noches" | "monto_no_cuadra"
    | "falta_acompanante" | "acompanantes_de_mas" | "acompanante_repetido";
export type PlanItemIssue = Exclude<PlanBlocker, "no_aceptada" | "monto_no_cuadra">;

export type PlanItem = {
    key: string; // L0-R0-S0 (determinístico: sirve de clave de idempotencia por reserva)
    line_index: number;
    room_index: number;
    segment_index: number;
    segments_in_room: number;
    occupancy: Occupancy;
    check_in: string;
    check_out: string;
    nights: number;
    dates: string[];
    /** Ocupantes tal como se cotizaron (texto libre; ayuda a recepción, NO identifica huéspedes). */
    passenger_label: string;
    adults: number;
    guest_id: number | null;
    room_id: number | null;
    /** Acompañantes explícitos (titular = guest_id). Deben ser exactamente adults − 1. */
    companions: PlanCompanion[];
    /** Acompañantes que faltan por identificar (0 si está completo). */
    companions_missing: number;
    company_id: number | null;
    company_name: string;
    price_net: number;
    price_iva: number;
    price_total: number;
    issues: PlanItemIssue[];
};

export type ReservationPlan = {
    quote_id: number;
    quote_code: string;
    items: PlanItem[];
    totals: { gross: number; discount: number; net: number; iva: number; total: number };
    /** Σ de las reservas == montos aceptados (por construcción; se verifica igualmente). */
    reconciles: boolean;
    /** true si las tarifas congeladas no estaban todas disponibles y el reparto se hizo por noches-habitación. */
    approximate_allocation: boolean;
    blockers: PlanBlocker[];
    warnings: string[];
    ready: boolean;
    commercial: {
        discount_type: string;
        discount_value: number;
        discount_label: string | null;
        conditions: string | null;
        notes: string | null;
    };
};

const DAY = 86400000;
const ms = (iso: string) => Date.parse(iso + "T00:00:00Z");

/** Agrupa fechas de noches (ya únicas) en tramos de noches consecutivas. Salida = última noche + 1 día. */
export function groupNightsIntoSegments(dates: string[]): Segment[] {
    const s = sortDates(Array.from(new Set(dates)));
    const out: Segment[] = [];
    for (const d of s) {
        const cur = out[out.length - 1];
        if (cur && ms(d) - ms(cur.dates[cur.dates.length - 1]) === DAY) {
            cur.dates.push(d);
            cur.nights += 1;
            cur.check_out = addDays(d, 1);
        } else {
            out.push({ check_in: d, check_out: addDays(d, 1), nights: 1, dates: [d] });
        }
    }
    return out;
}

/** Ocupantes por habitación: «Ana / Luis» → 2. Sin nombres, se asume la ocupación de la habitación (decisión pendiente). */
export const OCCUPANCY_ADULTS: Record<Occupancy, number> = { single: 1, doble: 2, triple: 3, cuadruple: 4 };

function adultsFor(occ: Occupancy, passenger: string | undefined): number {
    if (passenger) {
        const n = passenger.split("/").map((x) => x.trim()).filter(Boolean).length;
        if (n > 0) return n;
    }
    return OCCUPANCY_ADULTS[occ];
}

/** Reparte `amount` entero entre pesos no negativos con el método del mayor resto; la suma es exactamente `amount`. */
export function allocateByWeight(amount: number, weights: number[]): number[] {
    const n = weights.length;
    if (n === 0) return [];
    const total = Math.round(amount);
    const sum = weights.reduce((a, b) => a + b, 0);
    const w = sum > 0 ? weights : weights.map(() => 1);
    const wsum = sum > 0 ? sum : n;
    const exact = w.map((x) => (total * x) / wsum);
    const base = exact.map((e) => Math.floor(e + 1e-9));
    let left = total - base.reduce((a, b) => a + b, 0);
    const order = exact.map((e, i) => ({ i, frac: e - base[i] })).sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const o of order) {
        if (left <= 0) break;
        base[o.i] += 1;
        left -= 1;
    }
    return base;
}

/** Peso comercial de una noche-habitación: tarifa congelada con IVA (o neta × 1,19). 0 si la línea no la tiene. */
function nightWeight(l: ConversionQuote["lines"][number]): number {
    const withIva = Math.round(Number(l.rate_with_iva));
    if (withIva > 0) return withIva;
    const net = Number(l.rate_override);
    return net > 0 ? net * (1 + IVA_RATE) : 0;
}

export type BuildPlanOptions = {
    assignments?: Assignments;
    /** Por omisión true: solo se planifica una cotización aceptada. */
    requireAccepted?: boolean;
};

export function buildReservationPlan(quote: ConversionQuote, opts: BuildPlanOptions = {}): ReservationPlan {
    const assignments = opts.assignments ?? {};
    const blockers = new Set<PlanBlocker>();
    const warnings: string[] = [];
    if ((opts.requireAccepted ?? true) && quote.status !== "aceptada") blockers.add("no_aceptada");

    type Draft = Omit<PlanItem, "price_net" | "price_iva" | "price_total"> & { weight: number };
    const drafts: Draft[] = [];
    let approximate = false;

    quote.lines.forEach((line, li) => {
        const dates = effectiveDates(line, quote.check_in, quote.check_out);
        const segments = groupNightsIntoSegments(dates);
        const rooms = Math.floor(Number(line.rooms)) || 0;
        if (segments.length === 0 || rooms < 1) {
            blockers.add("sin_noches");
            return;
        }
        const w = nightWeight(line);
        if (w === 0) approximate = true;
        const passengers = normalizePassengers(line.passengers);
        if (!line.dates?.length) warnings.push(`Línea ${li + 1}: cotización antigua sin fechas por línea; se usó el rango entrada–salida.`);
        for (let ri = 0; ri < rooms; ri++) {
            segments.forEach((seg, si) => {
                const a: Assignment = { ...assignments[`L${li}-R${ri}`], ...assignments[`L${li}-R${ri}-S${si}`] }; // el tramo completa/pisa a la habitación
                const guest_id = a.guest_id != null && Number.isInteger(a.guest_id) && a.guest_id > 0 ? a.guest_id : null;
                const room_id = a.room_id != null && Number.isInteger(a.room_id) && a.room_id > 0 ? a.room_id : null;
                const issues: PlanItemIssue[] = [];
                const adults = adultsFor(line.occupancy, passengers[ri]);
                const companions = normalizeCompanions(a.companions);
                const needed = Math.max(adults - 1, 0);
                if (guest_id === null) issues.push("falta_huesped");
                if (room_id === null) issues.push("falta_habitacion");
                if (companions.length < needed) issues.push("falta_acompanante");
                if (companions.length > needed) issues.push("acompanantes_de_mas");
                const ids = companions.map((c) => c.guest_id).filter((x): x is number => x !== null);
                if (ids.some((x) => x === guest_id) || new Set(ids).size !== ids.length) issues.push("acompanante_repetido"); // el titular no es acompañante; nadie dos veces
                issues.forEach((i) => blockers.add(i));
                drafts.push({
                    key: `L${li}-R${ri}-S${si}`,
                    line_index: li,
                    room_index: ri,
                    segment_index: si,
                    segments_in_room: segments.length,
                    occupancy: line.occupancy,
                    check_in: seg.check_in,
                    check_out: seg.check_out,
                    nights: seg.nights,
                    dates: seg.dates,
                    passenger_label: passengers[ri] ?? "",
                    adults,
                    guest_id,
                    room_id,
                    companions,
                    companions_missing: Math.max(needed - companions.length, 0),
                    company_id: quote.company_id,
                    company_name: quote.company_name,
                    issues,
                    weight: w * seg.nights,
                });
            });
        }
    });

    if (approximate && drafts.length) warnings.push("Alguna línea no tiene tarifa congelada: el monto por reserva se repartió en partes iguales por noche-habitación.");

    // Reparto exacto de los montos ACEPTADOS (nunca se recalcula con tarifas actuales)
    const weights = approximate ? drafts.map((d) => d.nights) : drafts.map((d) => d.weight);
    const nets = allocateByWeight(quote.net, weights);
    const totals = allocateByWeight(quote.total, weights);
    const items: PlanItem[] = drafts.map((d, i) => {
        const { weight: _w, ...rest } = d;
        void _w;
        return { ...rest, price_net: nets[i], price_total: totals[i], price_iva: totals[i] - nets[i] };
    });

    // Solape dentro del propio plan (misma habitación elegida dos veces en fechas que se cruzan)
    for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
            const a = items[i], b = items[j];
            if (a.room_id !== null && a.room_id === b.room_id && a.check_in < b.check_out && b.check_in < a.check_out) {
                for (const x of [a, b]) if (!x.issues.includes("solape_en_plan")) x.issues.push("solape_en_plan");
                blockers.add("solape_en_plan");
            }
        }
    }

    const sum = (f: (i: PlanItem) => number) => items.reduce((s, i) => s + f(i), 0);
    const reconciles = items.length > 0 && sum((i) => i.price_net) === quote.net && sum((i) => i.price_total) === quote.total;
    if (items.length > 0 && !reconciles) blockers.add("monto_no_cuadra");

    const sharedGuests = new Map<number, number>();
    for (const it of items) if (it.guest_id !== null) sharedGuests.set(it.guest_id, (sharedGuests.get(it.guest_id) ?? 0) + 1);
    if ([...sharedGuests.values()].some((n) => n > 1)) warnings.push("Un mismo huésped figura en más de una reserva del plan (válido si es titular de varias habitaciones o tramos).");

    return {
        quote_id: quote.id,
        quote_code: formatQuoteCode(quote.number),
        items,
        totals: { gross: quote.gross, discount: quote.discount, net: quote.net, iva: quote.iva, total: quote.total },
        reconciles,
        approximate_allocation: approximate,
        blockers: [...blockers],
        warnings,
        ready: blockers.size === 0 && items.length > 0,
        commercial: {
            discount_type: quote.discount_type,
            discount_value: quote.discount_value,
            discount_label: quote.discount_label ?? null,
            conditions: quote.conditions,
            notes: quote.notes ?? null,
        },
    };
}

export type PlanConflict = { key: string; conflicts: { id: number }[] };

/**
 * Cruza el plan con las reservas existentes usando la MISMA regla que el resto del sistema (overlap.ts):
 * A y B se solapan si entrada_A < salida_B y entrada_B < salida_A; reservas canceladas/rechazadas/holds vencidos no bloquean.
 * Es una comprobación informativa: la garantía real debe darla la transacción de base de datos (ver docs §7).
 */
export function detectPlanConflicts(plan: ReservationPlan, existing: OverlapReservation[], now: Date = new Date()): PlanConflict[] {
    const out: PlanConflict[] = [];
    for (const it of plan.items) {
        if (it.room_id === null) continue;
        const hits = findOverlaps(existing, { room_id: it.room_id, check_in: it.check_in, check_out: it.check_out }, now);
        if (hits.length) out.push({ key: it.key, conflicts: hits.map((h) => ({ id: h.id })) });
    }
    return out;
}

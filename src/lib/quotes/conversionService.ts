// LB-COT-02 — Conversión SUPERVISADA de una cotización aceptada en reservas (orquestación pura, sin Supabase).
//
// Principios:
//  · Los importes, fechas, tramos y claves salen SIEMPRE de la cotización guardada (motor conversion.ts). Del navegador solo
//    entran asignaciones explícitas {guest_id, room_id} por clave. Jamás montos, estados ni ids de reservas.
//  · No se inventan huéspedes, documentos ni asignaciones. Sin huésped y habitación explícitos el plan no está listo.
//  · Una preselección no reserva nada ni garantiza disponibilidad: la garantía la da la transacción (migración 03).
//  · single / matrimonial: regla de equivalencia EXPLÍCITA y configurable. Por omisión NO hay equivalencias: una habitación de
//    otro tipo exige confirmación supervisada y queda anotada en la reserva (decisión comercial pendiente, ver docs §9).
//  · No hay conversión automática: solo se ejecuta por una acción de recepción y con QUOTE_CONVERSION_ENABLED=1.

import { buildReservationPlan, detectPlanConflicts, type PlanCompanion, type Assignment, type Assignments, type PlanBlocker, type PlanItem, type ReservationPlan } from "./conversion";
import type { Occupancy } from "./calc";
import { findOverlaps, type OverlapReservation } from "../reservations/overlap";
import type { QuoteRow } from "./service";

export type RoomInfo = { id: number; code: string; name: string; room_type: string; capacity_adults: number; capacity_children: number; status: string; is_archived?: boolean };
export type GuestInfo = { id: number; full_name: string; document_number?: string | null; is_active?: boolean };
export type ConversionItem = { key: string; room_id: number; guest_id: number; check_in: string; check_out: string; adults: number; children: number; net: number; total: number; label: string; companions: PlanCompanion[] };
export type GenerateResult =
    | { result: "generadas"; reservation_ids: number[] }
    | { result: "ya_generadas"; reservation_ids: number[] }
    | { result: "conflicto"; conflicts: { key: string; room_id: number; with: (number | string)[] }[] };

export interface ConversionGateway {
    getQuote(id: number): Promise<QuoteRow | null>;
    listRooms(): Promise<RoomInfo[]>;
    listGuests(ids: number[]): Promise<GuestInfo[]>;
    searchGuests(text: string): Promise<GuestInfo[]>;
    listReservations(from: string, to: string): Promise<(OverlapReservation & { code?: string | null })[]>;
    generate(a: { quoteId: number; items: ConversionItem[]; initialStatus: "pending" | "confirmed"; actorRef?: string }): Promise<GenerateResult>;
}

/** Equivalencias tipo de cotización → tipos de habitación aceptados SIN confirmación. Configurable; por omisión, solo el mismo tipo. */
export type RoomEquivalences = Partial<Record<Occupancy, string[]>>;
export const DEFAULT_EQUIVALENCES: RoomEquivalences = { single: ["single"], doble: ["doble"], triple: ["triple"], cuadruple: ["cuadruple"] };

const OUT_OF_SERVICE = ["archivada", "fuera_servicio", "mantenimiento"];
const norm = (s: string) => String(s).trim().toLowerCase();
const KEY_RE = /^L\d{1,3}-R\d{1,3}(-S\d{1,3})?$/;

export function roomIsUsable(r: RoomInfo): boolean {
    return !r.is_archived && !OUT_OF_SERVICE.includes(norm(r.status));
}
/** Modelo existente de la habitación: capacidad de ADULTOS y de NIÑOS por separado (los niños no ocupan plazas de adulto ni al revés). */
export function fitsCapacity(r: RoomInfo, adults: number, children = 0): boolean {
    return r.capacity_adults >= adults && r.capacity_children >= children;
}
/** Habitaciones utilizables con capacidad suficiente: `compatible` (tipo equivalente) y `other` (requieren confirmación supervisada). */
export function roomsForItem(item: Pick<PlanItem, "occupancy" | "adults">, rooms: RoomInfo[], eq: RoomEquivalences = DEFAULT_EQUIVALENCES) {
    const ok = (eq[item.occupancy] ?? [item.occupancy]).map(norm);
    const usable = rooms.filter((r) => roomIsUsable(r) && fitsCapacity(r, item.adults));
    return { compatible: usable.filter((r) => ok.includes(norm(r.room_type))), other: usable.filter((r) => !ok.includes(norm(r.room_type))) };
}

/** Valida y normaliza asignaciones que llegan del navegador: solo claves de ítem y ids enteros positivos. */
export function sanitizeAssignments(raw: unknown): { ok: true; value: Assignments; error?: undefined } | { ok: false; error: string; value?: undefined } {
    if (raw === undefined || raw === null) return { ok: true, value: {} };
    if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Asignaciones inválidas." };
    const out: Assignments = {};
    const posInt = (v: unknown) => (v === null || v === undefined ? null : Number.isInteger(v) && (v as number) > 0 ? (v as number) : NaN);
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (!KEY_RE.test(k)) return { ok: false, error: `Clave de asignación no válida: ${k.slice(0, 20)}` };
        if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "Asignación inválida." };
        const extra = Object.keys(v).filter((x) => x !== "guest_id" && x !== "room_id" && x !== "companions");
        if (extra.length) return { ok: false, error: "Solo se aceptan guest_id, room_id y companions." }; // nada de importes, estados ni ids de reserva
        const g = posInt((v as any).guest_id), r = posInt((v as any).room_id);
        if (Number.isNaN(g) || Number.isNaN(r)) return { ok: false, error: "guest_id / room_id deben ser enteros positivos." };
        const rawC = (v as any).companions;
        let companions: Assignment["companions"];
        if (rawC !== undefined && rawC !== null) {
            if (!Array.isArray(rawC) || rawC.length > 6) return { ok: false, error: "Acompañantes inválidos (máximo 6 por reserva)." };
            companions = [];
            for (const c of rawC) {
                if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).some((x) => x !== "name" && x !== "document" && x !== "guest_id")) return { ok: false, error: "Cada acompañante solo admite name, document y guest_id." };
                if ((c.name != null && (typeof c.name !== "string" || c.name.length > 120)) || (c.document != null && (typeof c.document !== "string" || c.document.length > 40))) return { ok: false, error: "Nombre o documento de acompañante inválido." };
                const cg = posInt(c.guest_id);
                if (Number.isNaN(cg)) return { ok: false, error: "guest_id de acompañante inválido." };
                companions.push({ name: c.name ?? null, document: c.document ?? null, guest_id: cg });
            }
        }
        out[k] = { guest_id: g, room_id: r, ...(companions ? { companions } : {}) };
    }
    return { ok: true, value: out };
}

export type AssignmentView = {
    quote: { id: number; code: string; company_name: string; status: string; conversion_status: string; accepted_via: string | null; total: number; net: number };
    convertible: boolean;
    reasons: string[];
    plan: ReservationPlan;
    items: (PlanItem & { compatible_room_ids: number[]; other_room_ids: number[]; conflicts_with: number[]; occupied_room_ids: number[] })[];
    rooms: RoomInfo[];
    guests: GuestInfo[];
    conflicts: { key: string; with: number[] }[];
};

function convertibility(q: QuoteRow): string[] {
    const r: string[] = [];
    if (q.status !== "aceptada") r.push("La cotización no está aceptada.");
    else if (!q.accepted_via) r.push("Aceptada antes del flujo electrónico: no genera reservas retroactivas.");
    if (q.status === "aceptada" && q.accepted_via && q.conversion_status === "reservas_generadas") r.push("Las reservas ya fueron generadas.");
    else if (q.status === "aceptada" && q.accepted_via && !["pendiente_asignacion", "conflicto_disponibilidad"].includes(q.conversion_status ?? "")) r.push("La conversión no está pendiente.");
    return r;
}

/** Datos para la pantalla de asignación: plan, habitaciones compatibles, disponibilidad por tramo y conflictos. Solo lectura. */
export async function getAssignmentView(gw: ConversionGateway, quoteId: number, assignments: Assignments = {}, opts: { eq?: RoomEquivalences; now?: Date } = {}): Promise<AssignmentView | null> {
    const q = await gw.getQuote(quoteId);
    if (!q) return null;
    const plan = buildReservationPlan(q as any, { assignments, requireAccepted: false });
    const from = plan.items.map((i) => i.check_in).sort()[0] ?? q.check_in;
    const to = plan.items.map((i) => i.check_out).sort().slice(-1)[0] ?? q.check_out;
    const [rooms, existing] = await Promise.all([gw.listRooms(), gw.listReservations(from, to)]);
    const guestIds = [...new Set(plan.items.flatMap((i) => [i.guest_id, ...i.companions.map((c) => c.guest_id)]).filter((x): x is number => x != null))];
    const guests = guestIds.length ? await gw.listGuests(guestIds) : [];
    const conflicts = detectPlanConflicts(plan, existing, opts.now).map((c) => ({ key: c.key, with: c.conflicts.map((x) => x.id) }));
    return {
        quote: { id: q.id, code: plan.quote_code, company_name: q.company_name, status: q.status, conversion_status: q.conversion_status ?? "sin_reservas", accepted_via: q.accepted_via ?? null, total: q.total, net: q.net },
        convertible: convertibility(q).length === 0,
        reasons: convertibility(q),
        plan,
        items: plan.items.map((it) => {
            const r = roomsForItem(it, rooms, opts.eq);
            // Disponibilidad POR TRAMO de cada habitación (misma regla de solape que el resto del sistema). Informativa: no reserva nada.
            const occupied = rooms.filter((room) => findOverlaps(existing, { room_id: room.id, check_in: it.check_in, check_out: it.check_out }, opts.now).length > 0).map((x) => x.id);
            return { ...it, compatible_room_ids: r.compatible.map((x) => x.id), other_room_ids: r.other.map((x) => x.id), occupied_room_ids: occupied, conflicts_with: conflicts.find((c) => c.key === it.key)?.with ?? [] };
        }),
        rooms,
        guests,
        conflicts,
    };
}

export type ConvertOutcome =
    | { result: "generadas" | "ya_generadas"; reservation_ids: number[] }
    | { result: "conflicto"; conflicts: { key: string; room_id: number; with: (number | string)[] }[] }
    | { result: "incompleto"; blockers: PlanBlocker[]; items: { key: string; issues: string[] }[] }
    | { result: "no_convertible" | "invalido"; error: string };

export async function convertQuote(
    gw: ConversionGateway,
    input: { quoteId: number; assignments: unknown; confirmedEquivalences?: unknown; initialStatus?: unknown; actorRef?: string },
    opts: { eq?: RoomEquivalences; now?: Date } = {},
): Promise<ConvertOutcome> {
    const san = sanitizeAssignments(input.assignments);
    if (!san.ok) return { result: "invalido", error: san.error };
    const initialStatus = input.initialStatus === "confirmed" ? "confirmed" : "pending";
    const confirmed = new Set(Array.isArray(input.confirmedEquivalences) ? (input.confirmedEquivalences as unknown[]).filter((k): k is string => typeof k === "string" && KEY_RE.test(k)) : []);

    const q = await gw.getQuote(input.quoteId);
    if (!q) return { result: "no_convertible", error: "Cotización no encontrada." };
    const why = convertibility(q);
    // La repetición de una conversión ya hecha es idempotente: la decide la base (ya_generadas), no se bloquea aquí.
    if (why.length && q.conversion_status !== "reservas_generadas") return { result: "no_convertible", error: why[0] };

    const plan = buildReservationPlan(q as any, { assignments: san.value });
    if (!plan.ready) return { result: "incompleto", blockers: plan.blockers, items: plan.items.filter((i) => i.issues.length).map((i) => ({ key: i.key, issues: i.issues })) };
    if (!plan.reconciles) return { result: "invalido", error: "Los importes no cuadran con la cotización aceptada." };

    const allGuestIds = [...new Set(plan.items.flatMap((i) => [i.guest_id!, ...i.companions.map((c) => c.guest_id)]).filter((x): x is number => x != null))];
    const [rooms, guests] = await Promise.all([gw.listRooms(), gw.listGuests(allGuestIds)]);
    const roomById = new Map(rooms.map((r) => [r.id, r] as const));
    const guestById = new Map(guests.map((g) => [g.id, g] as const));
    const notes: Record<string, string> = {};
    for (const it of plan.items) {
        const room = roomById.get(it.room_id!);
        if (!room || !roomIsUsable(room)) return { result: "invalido", error: `Habitación no disponible para el servicio (${it.key}).` };
        if (!fitsCapacity(room, it.adults)) return { result: "invalido", error: `La habitación ${room.code} no tiene capacidad para ${it.adults} (${it.key}).` };
        const g = guestById.get(it.guest_id!);
        if (!g || g.is_active === false) return { result: "invalido", error: `Huésped inexistente o inactivo (${it.key}).` };
        // Acompañantes: solo se vinculan los que recepción eligió (guest_id); su nombre y documento salen del registro, no de lo tecleado.
        for (const c of it.companions) {
            if (c.guest_id === null) { if (!c.name) return { result: "invalido", error: `Falta el nombre de un acompañante (${it.key}).` }; continue; }
            const cg = guestById.get(c.guest_id);
            if (!cg || cg.is_active === false) return { result: "invalido", error: `Acompañante vinculado inexistente o inactivo (${it.key}).` };
        }
        if (!roomsForItem(it, [room], opts.eq).compatible.length) {
            if (!confirmed.has(it.key)) return { result: "invalido", error: `La habitación ${room.code} (${room.room_type}) no equivale a «${it.occupancy}»: requiere confirmación supervisada (${it.key}).` };
            notes[it.key] = ` · Equivalencia confirmada por recepción: cotizado ${it.occupancy}, asignado ${room.room_type}`;
        }
    }
    const items: ConversionItem[] = plan.items.map((it) => ({
        key: it.key, room_id: it.room_id!, guest_id: it.guest_id!, check_in: it.check_in, check_out: it.check_out, adults: it.adults, children: 0,
        net: it.price_net, total: it.price_total,
        companions: it.companions.map((c) => {
            const rec = c.guest_id !== null ? guestById.get(c.guest_id) : undefined;
            return { name: rec ? rec.full_name : c.name, document: rec ? (rec.document_number ?? "") : c.document, guest_id: c.guest_id };
        }),
        label: `Cotización ${plan.quote_code}${it.passenger_label ? ` · ${it.passenger_label}` : ""}${notes[it.key] ?? ""}`.slice(0, 300),
    }));
    const r = await gw.generate({ quoteId: q.id, items, initialStatus, actorRef: input.actorRef });
    return r;
}

/**
 * Sugerencia de habitaciones (PRESELECCIÓN): para cada ítem sin habitación, la primera compatible, libre en su tramo y no usada
 * por otro ítem del plan. Es solo una propuesta que recepción puede cambiar: NO bloquea disponibilidad ni crea nada, y no garantiza
 * que la habitación siga libre cuando se genere (la transacción lo vuelve a comprobar). Nunca sugiere huéspedes.
 */
export function suggestRooms(view: Pick<AssignmentView, "items" | "rooms">, current: Assignments = {}): Assignments {
    const out: Assignments = { ...current };
    const taken: { room: number; in: string; out: string }[] = [];
    for (const it of view.items) { const r = out[it.key]?.room_id ?? it.room_id; if (r) taken.push({ room: r, in: it.check_in, out: it.check_out }); }
    for (const it of view.items) {
        if (out[it.key]?.room_id ?? it.room_id) continue;
        const pick = it.compatible_room_ids.find((id) => !it.occupied_room_ids.includes(id) && !taken.some((t) => t.room === id && t.in < it.check_out && it.check_in < t.out));
        if (pick != null) { out[it.key] = { ...(out[it.key] ?? {}), room_id: pick }; taken.push({ room: pick, in: it.check_in, out: it.check_out }); }
    }
    return out;
}

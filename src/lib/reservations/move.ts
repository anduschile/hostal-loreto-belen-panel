// LB-36 — Traslado de una reserva a otra habitación (reglas puras, sin acceso a base).
// El traslado cambia SOLO room_id: fechas, tarifa, huésped, empresa, pagos, documentos, notas y servicios no se tocan.
// La disponibilidad se decide con la MISMA regla de solapamiento del sistema (findConflicts / findOverlaps).

export type MoveReason =
    | "same_room"
    | "not_found"
    | "reservation_not_movable"
    | "imported_channel"
    | "external"
    | "room_not_found"
    | "room_out_of_service"
    | "room_archived"
    | "capacity"
    | "occupied"
    // PANEL-54: traslado con cambio de fechas
    | "no_changes"
    | "invalid_dates"
    | "duration_changed"
    | "checked_in_dates";

export const MOVE_REASON_TEXT: Record<MoveReason, string> = {
    same_room: "Es la habitación actual",
    not_found: "La reserva ya no existe",
    reservation_not_movable: "Esta reserva no se puede trasladar en su estado actual",
    imported_channel: "Reserva importada de un canal externo: se gestiona en el canal de origen",
    external: "Las derivaciones no ocupan habitaciones del hostal",
    room_not_found: "La habitación no existe",
    room_out_of_service: "Habitación en mantenimiento o fuera de servicio",
    room_archived: "Habitación archivada",
    capacity: "Capacidad insuficiente",
    occupied: "Habitación ocupada en esas fechas",
    no_changes: "No hay cambios: misma habitación y mismas fechas",
    invalid_dates: "Fechas inválidas",
    duration_changed: "El traslado conserva la duración de la estancia; para cambiarla use la edición de la reserva",
    checked_in_dates: "Una reserva con check-in realizado solo puede cambiar de habitación, no de fechas",
};

// --- PANEL-54: fechas (cadenas YYYY-MM-DD, aritmética en UTC: sin desfases por zona horaria) ---
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const utcMs = (d: string) => { const [y, m, day] = d.split("-").map(Number); return Date.UTC(y, m - 1, day); };
export function isIsoDay(d: unknown): d is string {
    if (typeof d !== "string" || !ISO_DAY.test(d)) return false;
    const [y, m, day] = d.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, day));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}
export function addDaysISO(d: string, n: number): string { return new Date(utcMs(d) + n * 86400000).toISOString().slice(0, 10); }
export function nightsBetweenISO(a: string, b: string): number { return Math.round((utcMs(b) - utcMs(a)) / 86400000); }

/** Estados de reserva que SÍ se pueden trasladar (ocupan o van a ocupar una habitación). */
export const MOVABLE_STATUSES = ["pending", "confirmed", "checked_in"] as const;

/** Estados de habitación que impiden alojar a alguien. «ocupada»/«limpieza» son estados operativos del día, no impiden fechas futuras. */
const OUT_OF_SERVICE = ["mantenimiento", "fuera_servicio"];
const ARCHIVED = ["archivada", "archivado", "archived", "inactiva", "inactive"];

/** Resultado de una evaluación (ok=false lleva el motivo). */
export type MoveVerdict = { ok: boolean; reason?: MoveReason };

export type MoveReservation = {
    id: number;
    room_id: number | null;
    fulfillment_type?: string | null;
    status?: string | null;
    source?: string | null;
    check_in: string;
    check_out: string;
    adults?: number | null;
    children?: number | null;
};

export type MoveRoom = {
    id: number;
    name: string;
    status?: string | null;
    is_archived?: boolean | null;
    capacity_adults?: number | null;
    capacity_children?: number | null;
};

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** Reservas importadas por iCal (LB-35): `source` = «ical:booking» | «ical:airbnb» (o similar). */
export function isImportedChannelReservation(r: Pick<MoveReservation, "source" | "status">): boolean {
    const src = norm(r.source);
    return src.startsWith("ical") || src.startsWith("channel:");
}

/** Personas a alojar (adultos + niños). Mínimo 1. */
export function paxOf(r: Pick<MoveReservation, "adults" | "children">): number {
    return Math.max(1, Number(r.adults ?? 1) + Number(r.children ?? 0));
}

/** Capacidad total de la habitación (adultos + niños). */
export function roomCapacity(room: Pick<MoveRoom, "capacity_adults" | "capacity_children">): number {
    return Number(room.capacity_adults ?? 0) + Number(room.capacity_children ?? 0);
}

/**
 * PANEL-55 — Capacidad de una habitación. Son DOS datos guardados y ambos cuentan para alojar (misma regla que la disponibilidad pública y el traslado):
 *   · capacity_adults   = adultos de la capacidad nominal («doble» = 2);
 *   · capacity_children = plaza adicional para niños (hoy 1 en todas).
 * Capacidad TOTAL (máximo de personas) = adultos + niños. El calendario mostraba solo los adultos y el diálogo el total: ahora ambos usan estas funciones.
 */
export function capacityBreakdown(room: Pick<MoveRoom, "capacity_adults" | "capacity_children">): string {
    const a = Number(room.capacity_adults ?? 0), c = Number(room.capacity_children ?? 0);
    return c > 0 ? `${a} ${a === 1 ? "adulto" : "adultos"} + ${c} ${c === 1 ? "niño" : "niños"}` : `${a} ${a === 1 ? "adulto" : "adultos"}`;
}
/** Forma corta para tarjetas estrechas: «2+1» (adultos+niños) o «2». */
export function capacityShort(room: Pick<MoveRoom, "capacity_adults" | "capacity_children">): string {
    const a = Number(room.capacity_adults ?? 0), c = Number(room.capacity_children ?? 0);
    return c > 0 ? `${a}+${c}` : String(a);
}
/** Texto completo con el máximo de personas, para tooltips: «2 adultos + 1 niño (máx. 3 personas)». */
export function capacityTitle(room: Pick<MoveRoom, "capacity_adults" | "capacity_children">): string {
    const t = roomCapacity(room);
    return `${capacityBreakdown(room)} (máx. ${t} ${t === 1 ? "persona" : "personas"})`;
}

export type CapacityNotice =
    | { kind: "none" }
    | { kind: "reduction"; pax: number; fromCapacity: number; toCapacity: number }
    | { kind: "insufficient"; pax: number; toCapacity: number };

/**
 * Qué avisar sobre la capacidad en el diálogo de traslado (solo presentación; el servidor y la base siguen validando igual):
 *   · ocupación mayor que la capacidad destino        → "insufficient" (error, bloquea la confirmación);
 *   · destino de MENOR capacidad que el origen, con ocupación compatible → "reduction" (advertencia informativa);
 *   · misma capacidad o mayor (incluye cambiar solo las fechas en la misma habitación) → "none" (sin aviso).
 */
export function capacityNotice(
    r: Pick<MoveReservation, "adults" | "children">,
    fromRoom: Pick<MoveRoom, "capacity_adults" | "capacity_children"> | null | undefined,
    toRoom: Pick<MoveRoom, "capacity_adults" | "capacity_children"> | null | undefined
): CapacityNotice {
    if (!toRoom) return { kind: "none" };
    const pax = paxOf(r), to = roomCapacity(toRoom);
    if (pax > to) return { kind: "insufficient", pax, toCapacity: to };
    if (fromRoom) {
        const from = roomCapacity(fromRoom);
        if (to < from) return { kind: "reduction", pax, fromCapacity: from, toCapacity: to };
    }
    return { kind: "none" };
}

/** ¿Se puede trasladar esta reserva (con independencia del destino)? */
export function reservationMovability(r: MoveReservation): MoveVerdict {
    if (isImportedChannelReservation(r)) return { ok: false, reason: "imported_channel" };
    if (r.fulfillment_type !== "INTERNAL" || r.room_id === null || r.room_id === undefined) return { ok: false, reason: "external" };
    if (!(MOVABLE_STATUSES as readonly string[]).includes(norm(r.status))) return { ok: false, reason: "reservation_not_movable" };
    return { ok: true };
}

/**
 * Evalúa un destino. `occupied` = hay conflicto de fechas con otra reserva (resultado de findConflicts, ya excluyendo la propia).
 * Una ocupación MENOR que la capacidad es válida (se conserva la tarifa acordada).
 */
export function evaluateTarget(
    r: MoveReservation,
    room: MoveRoom | null | undefined,
    occupied: boolean,
    opts: { datesChanged?: boolean } = {}
): MoveVerdict {
    const mv = reservationMovability(r);
    if (!mv.ok) return mv;
    if (!room) return { ok: false, reason: "room_not_found" };
    // Misma habitación solo tiene sentido si cambian las fechas (PANEL-54).
    if (Number(room.id) === Number(r.room_id) && !opts.datesChanged) return { ok: false, reason: "same_room" };
    if (opts.datesChanged && norm(r.status) === "checked_in") return { ok: false, reason: "checked_in_dates" };
    const st = norm(room.status);
    if (room.is_archived === true || ARCHIVED.includes(st)) return { ok: false, reason: "room_archived" };
    if (OUT_OF_SERVICE.includes(st)) return { ok: false, reason: "room_out_of_service" };
    if (paxOf(r) > roomCapacity(room)) return { ok: false, reason: "capacity" };
    if (occupied) return { ok: false, reason: "occupied" };
    return { ok: true };
}

/** Línea para las notas de la reserva: deja constancia del traslado (mismo mecanismo que la nota de solapamiento autorizado). */
export function buildMoveNote(from: string, to: string, actor: string, when: Date = new Date()): string {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(when)) p[x.type] = x.value;
    return `Traslado de habitación: ${from} → ${to} por ${actor} el ${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** Línea de notas para un traslado que también cambia fechas: actor, y valores anteriores y nuevos. */
export function buildRescheduleNote(
    from: { room: string; check_in: string; check_out: string },
    to: { room: string; check_in: string; check_out: string },
    actor: string,
    when: Date = new Date()
): string {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(when)) p[x.type] = x.value;
    const at = `por ${actor} el ${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
    const dates = `fechas ${from.check_in} → ${from.check_out} pasan a ${to.check_in} → ${to.check_out}`;
    if (from.room === to.room) return `Cambio de fechas en ${from.room} ${at}: ${dates}`;
    return `Traslado de habitación y fechas: ${from.room} → ${to.room} ${at}: ${dates}`;
}

/**
 * PANEL-54 — constancia de un cambio de fechas hecho por la edición de la reserva (PUT): actor, valores anteriores y nuevos, noches.
 * Si la duración cambió se avisa que el importe acordado NO se recalculó (no hay regla comercial autorizada para hacerlo).
 */
export function buildDatesEditNote(
    from: { check_in: string; check_out: string },
    to: { check_in: string; check_out: string },
    actor: string,
    when: Date = new Date()
): string {
    const p: Record<string, string> = {};
    for (const x of new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(when)) p[x.type] = x.value;
    const n0 = nightsBetweenISO(from.check_in, from.check_out), n1 = nightsBetweenISO(to.check_in, to.check_out);
    const base = `Cambio de fechas por ${actor} el ${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}: ${from.check_in} → ${from.check_out} pasan a ${to.check_in} → ${to.check_out} (${n0} → ${n1} noches)`;
    return n0 === n1 ? base : `${base}; importe acordado sin recalcular: revisar`;
}

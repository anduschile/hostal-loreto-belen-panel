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
    | "occupied";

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
};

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
    occupied: boolean
): MoveVerdict {
    const mv = reservationMovability(r);
    if (!mv.ok) return mv;
    if (!room) return { ok: false, reason: "room_not_found" };
    if (Number(room.id) === Number(r.room_id)) return { ok: false, reason: "same_room" };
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

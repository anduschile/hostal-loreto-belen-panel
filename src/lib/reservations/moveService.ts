// LB-36 — Servicio de traslado de reserva entre habitaciones (servidor).
// Reutiliza la validación de disponibilidad existente (findConflicts de overlapGuard). Las dependencias se inyectan para poder probarlo
// sin base real. Garantías:
//  · solo se escribe room_id (+ una línea en las notas): fechas, tarifa, huésped, empresa, pagos, documentos y servicios no se tocan;
//  · LB-37: la decisión final y la escritura son UNA transacción en la base (hostal_move_reservation), con el mismo candado que las solicitudes
//    web y la importación iCal. Las validaciones de este archivo son para dar errores claros y para el selector; la autoridad es la base.

import { createClient } from "@/lib/supabase/server";
import { findConflicts, type OverlapConflict } from "./overlapGuard";
import {
    buildMoveNote,
    buildRescheduleNote,
    evaluateTarget,
    isIsoDay,
    nightsBetweenISO,
    reservationMovability,
    type MoveReason,
    type MoveReservation,
    type MoveRoom,
} from "./move";

export type StoredMoveReservation = MoveReservation & { notes: string | null; code?: string | null; total_price?: number | null };

export type AtomicMoveResult =
    | { ok: true }
    | { ok: false; error: string; reason?: MoveReason; conflicts?: OverlapConflict[] };

export type MoveDeps = {
    getReservation(id: number): Promise<StoredMoveReservation | null>;
    getRooms(): Promise<MoveRoom[]>;
    findConflicts(q: { room_id: number; check_in: string; check_out: string; exclude_id: number }): Promise<OverlapConflict[]>;
    /** Decisión + escritura atómicas (RPC hostal_move_reservation). Lanza si la base no responde. */
    atomicMove(a: { id: number; toRoomId: number; expected: { room_id: number | null; check_in: string; check_out: string }; note: string }): Promise<AtomicMoveResult>;
    /**
     * PANEL-54 — traslado con cambio de fechas: UNA sola sentencia UPDATE condicionada a que la reserva siga como se leyó
     * (habitación, fechas, estado y notas). Escribe room_id, check_in, check_out, nights, notes y updated_at; nunca el importe.
     * El trigger hostal_guard_reservation_overlap (LB-37A/B) revalida el cruce bajo el candado compartido y lanza 23P01 si hay conflicto.
     */
    atomicReschedule(a: {
        id: number; toRoomId: number; toCheckIn: string; toCheckOut: string; nights: number; note: string; newNotes: string;
        expected: { room_id: number | null; check_in: string; check_out: string; status: string | null; notes: string | null };
    }): Promise<AtomicMoveResult>;
};

const day = (s: string) => String(s).slice(0, 10);

export type RoomOption = {
    room_id: number;
    ok: boolean;
    reason?: MoveReason;
    conflicts?: { id: number; code: string | null; guest_name: string | null; check_in: string; check_out: string }[];
};

export type MoveOptionsResult =
    | { ok: true; reservation: { id: number; room_id: number | null; check_in: string; check_out: string; adults: number; children: number }; movable: boolean; reason?: MoveReason; options: RoomOption[] }
    | { ok: false; status: number; error: string };

/** Para cada habitación: ¿se puede trasladar allí esta reserva? (misma lógica que usa el traslado al confirmar). */
export async function getMoveOptions(id: number, deps: MoveDeps, to?: { check_in: string; check_out: string }): Promise<MoveOptionsResult> {
    const res = await deps.getReservation(id);
    if (!res) return { ok: false, status: 404, error: "not_found" };
    const rooms = await deps.getRooms();
    const mv = reservationMovability(res);
    const reservation = { id: res.id, room_id: res.room_id, check_in: day(res.check_in), check_out: day(res.check_out), adults: Number(res.adults ?? 1), children: Number(res.children ?? 0) };
    // PANEL-54: la disponibilidad se evalúa con las fechas DESTINO (si no se indican, con las de la reserva).
    const toIn = to ? day(to.check_in) : reservation.check_in;
    const toOut = to ? day(to.check_out) : reservation.check_out;
    const datesChanged = toIn !== reservation.check_in || toOut !== reservation.check_out;
    if (to) {
        if (!isIsoDay(toIn) || !isIsoDay(toOut) || nightsBetweenISO(toIn, toOut) < 1) return { ok: false, status: 400, error: "invalid_dates" };
        if (nightsBetweenISO(toIn, toOut) !== nightsBetweenISO(reservation.check_in, reservation.check_out)) return { ok: false, status: 422, error: "duration_changed" };
    }
    if (!mv.ok) {
        return { ok: true, reservation, movable: false, reason: mv.reason, options: rooms.map((r) => ({ room_id: r.id, ok: false, reason: mv.reason })) };
    }
    const options: RoomOption[] = [];
    for (const room of rooms) {
        const pre = evaluateTarget(res, room, false, { datesChanged }); // todo salvo disponibilidad
        if (!pre.ok) { options.push({ room_id: room.id, ok: false, reason: pre.reason }); continue; }
        const conflicts = await deps.findConflicts({ room_id: room.id, check_in: toIn, check_out: toOut, exclude_id: res.id });
        if (conflicts.length > 0) {
            options.push({ room_id: room.id, ok: false, reason: "occupied", conflicts: conflicts.map((c) => ({ id: c.id, code: c.code, guest_name: c.guest_name, check_in: c.check_in, check_out: c.check_out })) });
        } else options.push({ room_id: room.id, ok: true });
    }
    return { ok: true, reservation, movable: true, options };
}

export type MoveInput = {
    id: number;
    toRoomId: number;
    /** Lo que el usuario vio al arrastrar: si la reserva cambió desde entonces, no se mueve. */
    expected?: { room_id?: number | null; check_in?: string; check_out?: string };
    /** PANEL-54: fechas destino (ambas o ninguna). La duración debe coincidir con la original. */
    toCheckIn?: string;
    toCheckOut?: string;
    actor: string;
    now?: Date;
};

export type MoveResult =
    | { ok: true; status: 200; data: { id: number; from_room_id: number; to_room_id: number; check_in: string; check_out: string; note: string; from_check_in?: string; from_check_out?: string; dates_changed?: boolean } }
    | { ok: false; status: number; error: string; reason?: MoveReason; conflicts?: OverlapConflict[] };

export async function moveReservation(input: MoveInput, deps: MoveDeps): Promise<MoveResult> {
    const res = await deps.getReservation(input.id);
    if (!res) return { ok: false, status: 404, error: "not_found", reason: "not_found" };

    const exp = input.expected;
    if (exp && (
        (exp.room_id !== undefined && Number(exp.room_id) !== Number(res.room_id)) ||
        (exp.check_in !== undefined && day(exp.check_in) !== day(res.check_in)) ||
        (exp.check_out !== undefined && day(exp.check_out) !== day(res.check_out))
    )) return { ok: false, status: 409, error: "reserva_modificada" };

    const rooms = await deps.getRooms();
    const target = rooms.find((r) => Number(r.id) === Number(input.toRoomId));
    const from = rooms.find((r) => Number(r.id) === Number(res.room_id));

    // PANEL-54: traslado con fechas (horizontal = misma habitación; diagonal = otra habitación)
    if (input.toCheckIn !== undefined || input.toCheckOut !== undefined) {
        const curIn = day(res.check_in), curOut = day(res.check_out);
        const toIn = input.toCheckIn === undefined ? "" : day(input.toCheckIn);
        const toOut = input.toCheckOut === undefined ? "" : day(input.toCheckOut);
        if (!isIsoDay(toIn) || !isIsoDay(toOut) || nightsBetweenISO(toIn, toOut) < 1) return { ok: false, status: 400, error: "invalid_dates", reason: "invalid_dates" };
        if (toIn !== curIn || toOut !== curOut) return rescheduleReservation(input, res, toIn, toOut, target, from, deps);
        // fechas iguales a las actuales: es un traslado de habitación normal (abajo)
    }

    // Validación previa (errores claros). Nunca se confía en lo que el cliente pintó de verde; la decisión final es de la base.
    const pre = evaluateTarget(res, target, false);
    if (!pre.ok) return { ok: false, status: pre.reason === "room_not_found" ? 404 : 422, error: pre.reason!, reason: pre.reason };

    const note = buildMoveNote(from?.name ?? `#${res.room_id}`, target!.name, input.actor, input.now);
    const fromRoomId = Number(res.room_id);
    const toRoomId = Number(input.toRoomId);

    let out: AtomicMoveResult;
    try {
        out = await deps.atomicMove({ id: res.id, toRoomId, expected: { room_id: fromRoomId, check_in: day(res.check_in), check_out: day(res.check_out) }, note });
    } catch (e) {
        const msg = (e as Error).message ?? "";
        if (/hostal_move_reservation/i.test(msg) && /(could not find|does not exist|schema cache)/i.test(msg)) {
            return { ok: false, status: 503, error: "traslado_no_disponible" }; // migración LB-36 aún no aplicada: falla cerrado
        }
        return { ok: false, status: 500, error: "No se pudo guardar el traslado" };
    }
    if (out.ok === false) {
        const e = out as { error: string; reason?: MoveReason; conflicts?: OverlapConflict[] };
        const status = e.error === "habitacion_ocupada" || e.error === "reserva_modificada" ? 409 : e.error === "not_found" || e.error === "room_not_found" ? 404 : 422;
        return { ok: false, status, error: e.error, reason: e.reason, conflicts: e.conflicts };
    }
    return { ok: true, status: 200, data: { id: res.id, from_room_id: fromRoomId, to_room_id: toRoomId, check_in: day(res.check_in), check_out: day(res.check_out), note } };
}

// ---------------------------------------------------------------------------
// Dependencias reales (Supabase, service_role desde el servidor)
// ---------------------------------------------------------------------------
export function defaultMoveDeps(): MoveDeps {
    const db = () => createClient();
    return {
        async getReservation(id) {
            const { data, error } = await db()
                .from("hostal_reservations")
                .select("id, code, room_id, fulfillment_type, status, source, check_in, check_out, adults, children, notes, total_price")
                .eq("id", id)
                .maybeSingle();
            if (error) throw new Error(error.message);
            return (data as unknown as StoredMoveReservation | null) ?? null;
        },
        async getRooms() {
            const { data, error } = await db().from("hostal_rooms").select("id, name, status, is_archived, capacity_adults, capacity_children").order("sort_order", { ascending: true }).order("id", { ascending: true });
            if (error) throw new Error(error.message);
            return (data ?? []) as MoveRoom[];
        },
        findConflicts,
        async atomicReschedule(a) {
            let q = db().from("hostal_reservations")
                .update({ room_id: a.toRoomId, check_in: a.toCheckIn, check_out: a.toCheckOut, nights: a.nights, notes: a.newNotes, updated_at: new Date().toISOString() })
                .eq("id", a.id).eq("room_id", a.expected.room_id as number).eq("check_in", a.expected.check_in).eq("check_out", a.expected.check_out);
            q = a.expected.status === null ? q.is("status", null) : q.eq("status", a.expected.status);
            q = a.expected.notes === null ? q.is("notes", null) : q.eq("notes", a.expected.notes);
            const { data, error } = await q.select("id");
            if (error) {
                const e = error as { code?: string; message?: string; details?: string };
                if (e.code === "23P01" || /habitacion_ocupada/.test(String(e.message ?? ""))) {
                    let conflicts: OverlapConflict[] = [];
                    try { if (e.details) conflicts = JSON.parse(e.details); } catch { /* sin detalle */ }
                    return { ok: false, error: "habitacion_ocupada", reason: "occupied", conflicts };
                }
                throw new Error(error.message);
            }
            if (!data || data.length === 0) return { ok: false, error: "reserva_modificada" }; // 0 filas: cambió desde que se leyó
            return { ok: true };
        },
        async atomicMove(a) {
            const { data, error } = await db().rpc("hostal_move_reservation", {
                p_id: a.id, p_to_room: a.toRoomId, p_expected_room: a.expected.room_id, p_expected_in: a.expected.check_in, p_expected_out: a.expected.check_out, p_note: a.note,
            });
            if (error) throw new Error(`hostal_move_reservation: ${error.message}`);
            const j = (data ?? {}) as { ok?: boolean; error?: string; reason?: MoveReason; conflicts?: { id: number; code: string | null; status: string | null; check_in: string; check_out: string; guest_name: string | null }[] };
            if (j.ok === true) return { ok: true };
            return { ok: false, error: j.error ?? "error", reason: j.reason, conflicts: j.conflicts?.map((c) => ({ ...c, check_in: String(c.check_in).slice(0, 10), check_out: String(c.check_out).slice(0, 10) })) };
        },
    };
}

// ---------------------------------------------------------------------------
// PANEL-54 — traslado con cambio de fechas (UNA escritura atómica; el importe no se toca)
// ---------------------------------------------------------------------------
async function rescheduleReservation(
    input: MoveInput, res: StoredMoveReservation, toIn: string, toOut: string,
    target: MoveRoom | undefined, from: MoveRoom | undefined, deps: MoveDeps
): Promise<MoveResult> {
    const curIn = day(res.check_in), curOut = day(res.check_out);
    const toRoomId = Number(input.toRoomId);
    const fromRoomId = Number(res.room_id);
    if (nightsBetweenISO(toIn, toOut) !== nightsBetweenISO(curIn, curOut)) return { ok: false, status: 422, error: "duration_changed", reason: "duration_changed" };

    const pre = evaluateTarget(res, target, false, { datesChanged: true });
    if (!pre.ok) return { ok: false, status: pre.reason === "room_not_found" ? 404 : 422, error: pre.reason!, reason: pre.reason };

    // Aviso claro previo (la autoridad final es el trigger de la base al escribir).
    const conflicts = await deps.findConflicts({ room_id: toRoomId, check_in: toIn, check_out: toOut, exclude_id: res.id });
    if (conflicts.length > 0) return { ok: false, status: 409, error: "habitacion_ocupada", reason: "occupied", conflicts };

    const note = buildRescheduleNote(
        { room: from?.name ?? `#${fromRoomId}`, check_in: curIn, check_out: curOut },
        { room: target!.name, check_in: toIn, check_out: toOut },
        input.actor, input.now
    );
    const prevNotes = res.notes ?? null;
    const newNotes = !prevNotes || prevNotes.trim() === "" ? note : prevNotes.replace(/\s+$/, "") + "\n" + note;
    const nights = nightsBetweenISO(toIn, toOut);

    let out: AtomicMoveResult;
    try {
        out = await deps.atomicReschedule({
            id: res.id, toRoomId, toCheckIn: toIn, toCheckOut: toOut, nights, note, newNotes,
            expected: { room_id: fromRoomId, check_in: curIn, check_out: curOut, status: res.status ?? null, notes: prevNotes },
        });
    } catch {
        return { ok: false, status: 500, error: "No se pudo guardar el traslado" };
    }
    if (out.ok === false) {
        const e = out as { error: string; reason?: MoveReason; conflicts?: OverlapConflict[] };
        const status = e.error === "habitacion_ocupada" || e.error === "reserva_modificada" ? 409 : 422;
        return { ok: false, status, error: e.error, reason: e.reason, conflicts: e.conflicts };
    }
    return { ok: true, status: 200, data: { id: res.id, from_room_id: fromRoomId, to_room_id: toRoomId, check_in: toIn, check_out: toOut, note, from_check_in: curIn, from_check_out: curOut, dates_changed: true } };
}

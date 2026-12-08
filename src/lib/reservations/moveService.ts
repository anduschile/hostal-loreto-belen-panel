// LB-36 — Servicio de traslado de reserva entre habitaciones (servidor).
// Reutiliza la validación de disponibilidad existente (findConflicts de overlapGuard). Las dependencias se inyectan para poder probarlo
// sin base real. Garantías:
//  · solo se escribe room_id (+ una línea en las notas): fechas, tarifa, huésped, empresa, pagos, documentos y servicios no se tocan;
//  · la escritura es CONDICIONAL al estado leído (misma habitación, fechas, estado y notas): si alguien modificó la reserva en medio, no escribe;
//  · tras escribir se vuelve a verificar la habitación destino y, si una operación simultánea la ocupó, se revierte.

import { createClient } from "@/lib/supabase/server";
import { appendNote } from "./overlap";
import { findConflicts, type OverlapConflict } from "./overlapGuard";
import {
    buildMoveNote,
    evaluateTarget,
    reservationMovability,
    type MoveReason,
    type MoveReservation,
    type MoveRoom,
} from "./move";

export type StoredMoveReservation = MoveReservation & { notes: string | null; code?: string | null };

export type MoveDeps = {
    getReservation(id: number): Promise<StoredMoveReservation | null>;
    getRooms(): Promise<MoveRoom[]>;
    findConflicts(q: { room_id: number; check_in: string; check_out: string; exclude_id: number }): Promise<OverlapConflict[]>;
    /** Escritura condicional. Devuelve true si actualizó exactamente la fila esperada. */
    applyMove(a: { id: number; fromRoomId: number; toRoomId: number; checkIn: string; checkOut: string; status: string; prevNotes: string | null; newNotes: string }): Promise<boolean>;
    /** Reversión condicional (solo si la reserva sigue en la habitación destino). */
    revertMove(a: { id: number; fromRoomId: number; toRoomId: number; prevNotes: string | null; movedNotes: string }): Promise<void>;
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
export async function getMoveOptions(id: number, deps: MoveDeps): Promise<MoveOptionsResult> {
    const res = await deps.getReservation(id);
    if (!res) return { ok: false, status: 404, error: "not_found" };
    const rooms = await deps.getRooms();
    const mv = reservationMovability(res);
    const reservation = { id: res.id, room_id: res.room_id, check_in: day(res.check_in), check_out: day(res.check_out), adults: Number(res.adults ?? 1), children: Number(res.children ?? 0) };
    if (!mv.ok) {
        return { ok: true, reservation, movable: false, reason: mv.reason, options: rooms.map((r) => ({ room_id: r.id, ok: false, reason: mv.reason })) };
    }
    const options: RoomOption[] = [];
    for (const room of rooms) {
        const pre = evaluateTarget(res, room, false); // todo salvo disponibilidad
        if (!pre.ok) { options.push({ room_id: room.id, ok: false, reason: pre.reason }); continue; }
        const conflicts = await deps.findConflicts({ room_id: room.id, check_in: day(res.check_in), check_out: day(res.check_out), exclude_id: res.id });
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
    actor: string;
    now?: Date;
};

export type MoveResult =
    | { ok: true; status: 200; data: { id: number; from_room_id: number; to_room_id: number; check_in: string; check_out: string; note: string } }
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

    // Validación completa en el servidor (nunca se confía en lo que el cliente pintó de verde).
    let conflicts: OverlapConflict[] = [];
    const pre = evaluateTarget(res, target, false);
    if (!pre.ok) return { ok: false, status: pre.reason === "room_not_found" ? 404 : 422, error: pre.reason, reason: pre.reason };
    try {
        conflicts = await deps.findConflicts({ room_id: Number(input.toRoomId), check_in: day(res.check_in), check_out: day(res.check_out), exclude_id: res.id });
    } catch {
        return { ok: false, status: 500, error: "No se pudo verificar la disponibilidad de la habitación" };
    }
    if (conflicts.length > 0) return { ok: false, status: 409, error: "habitacion_ocupada", reason: "occupied", conflicts };

    const note = buildMoveNote(from?.name ?? `#${res.room_id}`, target!.name, input.actor, input.now);
    const newNotes = appendNote(res.notes, note);
    const fromRoomId = Number(res.room_id);
    const toRoomId = Number(input.toRoomId);

    let applied: boolean;
    try {
        applied = await deps.applyMove({ id: res.id, fromRoomId, toRoomId, checkIn: res.check_in, checkOut: res.check_out, status: String(res.status), prevNotes: res.notes ?? null, newNotes });
    } catch {
        return { ok: false, status: 500, error: "No se pudo guardar el traslado" };
    }
    if (!applied) return { ok: false, status: 409, error: "reserva_modificada" };

    // Operaciones simultáneas: se verifica de nuevo con la reserva ya en destino; si otra la ocupó, se revierte.
    let after: OverlapConflict[] = [];
    try {
        after = await deps.findConflicts({ room_id: toRoomId, check_in: day(res.check_in), check_out: day(res.check_out), exclude_id: res.id });
    } catch {
        after = [{ id: -1, code: null, status: null, check_in: "", check_out: "", guest_name: null }]; // sin poder verificar: se revierte por seguridad
    }
    if (after.length > 0) {
        try { await deps.revertMove({ id: res.id, fromRoomId, toRoomId, prevNotes: res.notes ?? null, movedNotes: newNotes }); } catch (e) {
            console.error("[lb36] no se pudo revertir el traslado de la reserva", res.id, (e as Error).message);
        }
        return { ok: false, status: 409, error: "habitacion_ocupada", reason: "occupied", conflicts: after.filter((c) => c.id > 0) };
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
                .select("id, code, room_id, fulfillment_type, status, source, check_in, check_out, adults, children, notes")
                .eq("id", id)
                .maybeSingle();
            if (error) throw new Error(error.message);
            return (data as unknown as StoredMoveReservation | null) ?? null;
        },
        async getRooms() {
            const { data, error } = await db().from("hostal_rooms").select("id, name, status, capacity_adults, capacity_children").order("sort_order", { ascending: true }).order("id", { ascending: true });
            if (error) throw new Error(error.message);
            return (data ?? []) as MoveRoom[];
        },
        findConflicts,
        async applyMove(a) {
            let q = db().from("hostal_reservations").update({ room_id: a.toRoomId, notes: a.newNotes })
                .eq("id", a.id).eq("room_id", a.fromRoomId).eq("check_in", a.checkIn).eq("check_out", a.checkOut).eq("status", a.status);
            q = a.prevNotes === null ? q.is("notes", null) : q.eq("notes", a.prevNotes);
            const { data, error } = await q.select("id");
            if (error) throw new Error(error.message);
            return (data ?? []).length === 1;
        },
        async revertMove(a) {
            const { error } = await db().from("hostal_reservations").update({ room_id: a.fromRoomId, notes: a.prevNotes })
                .eq("id", a.id).eq("room_id", a.toRoomId).eq("notes", a.movedNotes);
            if (error) throw new Error(error.message);
        },
    };
}

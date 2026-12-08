"use client";

// LB-36 — Confirmación de traslado de una reserva a otra habitación.
// Se usa al soltar una reserva sobre otra habitación (arrastre) y como alternativa con selector (móvil / sin arrastre).
// Muestra habitación anterior y nueva, fechas, ocupación vs capacidad y los conflictos; la validación final la hace el servidor.

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, X, AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import type { CalendarReservation } from "@/lib/data/calendar";
import type { HostalRoom } from "@/types/hostal";
import { MOVE_REASON_TEXT, paxOf, roomCapacity, type MoveReason } from "@/lib/reservations/move";
import type { RoomOption } from "@/lib/reservations/moveService";

type Props = {
    reservation: CalendarReservation;
    rooms: HostalRoom[];
    initialTargetId?: number | null;
    onClose: () => void;
    /** Se llama al confirmar, antes de la petición (posición provisional). */
    onApplyOptimistic: (toRoomId: number) => void;
    /** Si la petición falla: se restaura la posición original. */
    onRollback: () => void;
    onMoved: (toRoomId: number) => void;
};

export default function MoveReservationDialog({ reservation, rooms, initialTargetId, onClose, onApplyOptimistic, onRollback, onMoved }: Props) {
    const [options, setOptions] = useState<Map<number, RoomOption> | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [movableReason, setMovableReason] = useState<MoveReason | null>(null);
    const [targetId, setTargetId] = useState<string>(initialTargetId != null ? String(initialTargetId) : "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const fromRoom = rooms.find((r) => r.id === reservation.room_id);
    const toRoom = rooms.find((r) => r.id === Number(targetId));
    const pax = paxOf(reservation);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await fetch(`/api/reservations/${reservation.id}/move`, { cache: "no-store" });
                const json = await res.json();
                if (!alive) return;
                if (!res.ok || !json.ok) { setLoadError(json.error || "No se pudo consultar la disponibilidad"); return; }
                setOptions(new Map<number, RoomOption>((json.data.options as RoomOption[]).map((o) => [o.room_id, o])));
                if (!json.data.movable) setMovableReason(json.data.reason ?? "reservation_not_movable");
            } catch {
                if (alive) setLoadError("No se pudo consultar la disponibilidad");
            }
        })();
        return () => { alive = false; };
    }, [reservation.id]);

    const targetOption = targetId === "" ? null : options?.get(Number(targetId)) ?? null;
    const canConfirm = !saving && !!options && targetId !== "" && targetOption?.ok === true && !movableReason;

    const roomLabel = (r: HostalRoom) => {
        const o = options?.get(r.id);
        const suffix = r.id === reservation.room_id ? " — actual" : o ? (o.ok ? " — disponible" : ` — ${MOVE_REASON_TEXT[o.reason ?? "occupied"]}`) : "";
        return `${r.name} (${r.room_type}, cap. ${roomCapacity(r)})${suffix}`;
    };

    // Las habitaciones archivadas no se ofrecen como destino.
    const sortedRooms = useMemo(() => rooms.filter((r) => options?.get(r.id)?.reason !== "room_archived"), [rooms, options]);

    async function confirm() {
        if (!canConfirm || targetId === "") return;
        setSaving(true);
        setError(null);
        onApplyOptimistic(Number(targetId));
        try {
            const res = await fetch(`/api/reservations/${reservation.id}/move`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    room_id: Number(targetId),
                    expected: { room_id: reservation.room_id, check_in: reservation.check_in, check_out: reservation.check_out },
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.ok) {
                onRollback();
                const msg =
                    json.error === "habitacion_ocupada" ? "La habitación ya fue ocupada por otra reserva. No se realizó el traslado."
                    : json.error === "traslado_no_disponible" ? "El traslado aún no está habilitado en el servidor. Avise a administración."
                    : json.error === "reserva_modificada" ? "La reserva cambió mientras tanto. Recargue el calendario e inténtelo de nuevo."
                    : json.reason ? MOVE_REASON_TEXT[json.reason as MoveReason] ?? json.error
                    : json.error || "No se pudo guardar el traslado";
                setError(msg);
                setSaving(false);
                return;
            }
            onMoved(Number(targetId));
        } catch {
            onRollback();
            setError("No se pudo guardar el traslado (sin conexión). La reserva sigue en su habitación original.");
            setSaving(false);
        }
    }

    return (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Trasladar reserva" data-testid="move-dialog">
            <div className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto">
                <div className="flex items-start justify-between border-b p-4">
                    <div>
                        <h2 className="text-lg font-bold text-gray-900">Trasladar reserva</h2>
                        <p className="text-sm text-gray-500">{reservation.guest_name}{reservation.code ? ` · ${reservation.code}` : ""}</p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="Cerrar" className="rounded p-1 text-gray-500 hover:bg-gray-100"><X size={18} /></button>
                </div>

                <div className="space-y-4 p-4 text-sm">
                    {movableReason && (
                        <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{MOVE_REASON_TEXT[movableReason]}</div>
                    )}
                    {loadError && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{loadError}</div>}

                    <label className="block">
                        <span className="mb-1 block text-xs font-bold uppercase text-gray-500">Habitación nueva</span>
                        <select
                            data-testid="move-target-select"
                            className="w-full rounded-lg border border-gray-300 bg-white p-2.5"
                            value={targetId}
                            disabled={saving || !!movableReason}
                            onChange={(e) => { setTargetId(e.target.value); setError(null); }}
                        >
                            <option value="">{options ? "Elegir habitación…" : "Consultando disponibilidad…"}</option>
                            {sortedRooms.map((r) => {
                                const o = options?.get(r.id);
                                return <option key={r.id} value={r.id} disabled={!o?.ok}>{roomLabel(r)}</option>;
                            })}
                        </select>
                    </label>

                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-lg bg-gray-50 p-3" data-testid="move-summary">
                        <div>
                            <p className="text-[10px] font-bold uppercase text-gray-400">Habitación anterior</p>
                            <p className="font-semibold text-gray-900">{fromRoom?.name ?? `#${reservation.room_id}`}</p>
                            <p className="text-xs text-gray-500">Capacidad {fromRoom ? roomCapacity(fromRoom) : "—"}</p>
                        </div>
                        <ArrowRight size={18} className="text-gray-400" />
                        <div>
                            <p className="text-[10px] font-bold uppercase text-gray-400">Habitación nueva</p>
                            <p className="font-semibold text-gray-900">{toRoom?.name ?? "—"}</p>
                            <p className="text-xs text-gray-500">Capacidad {toRoom ? roomCapacity(toRoom) : "—"}</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Entrada</p><p className="font-medium">{reservation.check_in}</p></div>
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Salida</p><p className="font-medium">{reservation.check_out}</p></div>
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Ocupación</p><p className="font-medium">{pax} {pax === 1 ? "persona" : "personas"}</p></div>
                    </div>

                    {toRoom && targetOption?.ok && pax < roomCapacity(toRoom) && (
                        <p className="flex gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-900">
                            <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                            La ocupación ({pax}) es menor que la capacidad de la habitación ({roomCapacity(toRoom)}). Se mantienen la tarifa y las fechas acordadas.
                        </p>
                    )}
                    {targetOption && !targetOption.ok && (
                        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" data-testid="move-blocked">
                            <p className="flex gap-2 font-semibold"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{MOVE_REASON_TEXT[targetOption.reason ?? "occupied"]}</p>
                            {targetOption.conflicts?.map((c) => (
                                <p key={c.id} className="ml-6 text-xs">{c.code ?? `#${c.id}`}{c.guest_name ? ` · ${c.guest_name}` : ""} · {c.check_in} → {c.check_out}</p>
                            ))}
                        </div>
                    )}
                    {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" role="alert" data-testid="move-error">{error}</div>}
                    <p className="text-xs text-gray-500">Solo cambia la habitación. Fechas, tarifa, huésped, empresa, pagos, documentos y notas se conservan.</p>
                </div>

                <div className="flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-end">
                    <button type="button" onClick={onClose} disabled={saving} className="rounded-lg border border-gray-300 px-4 py-2.5 font-medium text-gray-700 hover:bg-gray-50" data-testid="move-cancel">Cancelar</button>
                    <button type="button" onClick={confirm} disabled={!canConfirm} className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50" data-testid="move-confirm">
                        {saving && <Loader2 size={16} className="animate-spin" />}Confirmar traslado
                    </button>
                </div>
            </div>
        </div>
    );
}

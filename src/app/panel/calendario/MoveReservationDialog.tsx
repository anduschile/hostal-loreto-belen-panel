"use client";

// LB-36 / PANEL-54 — Confirmación de traslado de una reserva: habitación, fechas, o ambas.
// Se usa al soltar una reserva en el calendario (arrastre vertical / horizontal / diagonal) y como alternativa con selector (móvil / sin arrastre).
// Muestra habitación y fechas original y nueva, noches, importe conservado y los conflictos del destino. La disponibilidad se consulta con la
// habitación Y las fechas nuevas cada vez que cambian; las respuestas obsoletas se descartan y no se puede confirmar mientras haya una pendiente.
// La validación final la hace el servidor (y la base, bajo el candado compartido).

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, X, AlertTriangle, Loader2 } from "lucide-react";
import type { CalendarReservation } from "@/lib/data/calendar";
import type { HostalRoom } from "@/types/hostal";
import { MOVE_REASON_TEXT, addDaysISO, capacityBreakdown, capacityNotice, isIsoDay, nightsBetweenISO, paxOf, roomCapacity, type MoveReason } from "@/lib/reservations/move";
import type { RoomOption } from "@/lib/reservations/moveService";
import { formatCurrencyCLP } from "@/lib/formatters";

type Props = {
    reservation: CalendarReservation;
    rooms: HostalRoom[];
    initialTargetId?: number | null;
    /** Fecha de entrada propuesta (por defecto, la actual). */
    initialCheckIn?: string;
    onClose: () => void;
    /** Se llama al confirmar, antes de la petición (posición provisional). */
    onApplyOptimistic: (toRoomId: number, checkIn: string, checkOut: string) => void;
    /** Si la petición falla: se restaura la posición original. */
    onRollback: () => void;
    onMoved: (toRoomId: number) => void;
};

export default function MoveReservationDialog({ reservation, rooms, initialTargetId, initialCheckIn, onClose, onApplyOptimistic, onRollback, onMoved }: Props) {
    const origIn = String(reservation.check_in).slice(0, 10);
    const origOut = String(reservation.check_out).slice(0, 10);
    const nights = nightsBetweenISO(origIn, origOut);

    const [checkIn, setCheckIn] = useState<string>(initialCheckIn ?? origIn);
    const checkInValid = isIsoDay(checkIn);
    const checkOut = checkInValid ? addDaysISO(checkIn, nights) : "";
    const datesChanged = checkInValid && (checkIn !== origIn || checkOut !== origOut);

    const [options, setOptions] = useState<Map<number, RoomOption> | null>(null);
    // Clave (fechas) para la que son válidas las opciones: si no coincide con la selección actual, la verificación está pendiente.
    const [optionsKey, setOptionsKey] = useState<string | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [movableReason, setMovableReason] = useState<MoveReason | null>(null);
    const [targetId, setTargetId] = useState<string>(initialTargetId != null ? String(initialTargetId) : "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const seq = useRef(0);

    const fromRoom = rooms.find((r) => r.id === reservation.room_id);
    const toRoom = rooms.find((r) => r.id === Number(targetId));
    const pax = paxOf(reservation);

    const currentKey = checkInValid ? `${checkIn}|${checkOut}` : null;
    const verifying = currentKey !== null && optionsKey !== currentKey && !loadError;

    // Cada cambio de fechas vuelve a consultar con las fechas nuevas; la respuesta de una consulta anterior se ignora.
    useEffect(() => {
        if (currentKey === null) return;
        const mySeq = ++seq.current;
        const ctl = new AbortController();
        (async () => {
            try {
                const qs = datesChanged ? `?check_in=${checkIn}&check_out=${checkOut}` : "";
                const res = await fetch(`/api/reservations/${reservation.id}/move${qs}`, { cache: "no-store", signal: ctl.signal });
                const json = await res.json();
                if (mySeq !== seq.current) return; // respuesta obsoleta
                if (!res.ok || !json.ok) { setLoadError(json.error ? (MOVE_REASON_TEXT[json.error as MoveReason] ?? json.error) : "No se pudo consultar la disponibilidad"); return; }
                setLoadError(null);
                setOptions(new Map<number, RoomOption>((json.data.options as RoomOption[]).map((o) => [o.room_id, o])));
                setOptionsKey(currentKey);
                setMovableReason(json.data.movable ? null : (json.data.reason ?? "reservation_not_movable"));
            } catch (e) {
                if ((e as Error).name === "AbortError" || mySeq !== seq.current) return;
                setLoadError("No se pudo consultar la disponibilidad");
            }
        })();
        return () => { ctl.abort(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reservation.id, currentKey]);

    const targetOption = targetId === "" || verifying ? null : options?.get(Number(targetId)) ?? null;
    const sameSpot = targetId !== "" && Number(targetId) === reservation.room_id && !datesChanged;
    // PANEL-55: avisos de capacidad. Capacidad insuficiente bloquea (además de lo que ya decide el servidor); una reducción compatible solo informa.
    const capNotice = capacityNotice(reservation, fromRoom, toRoom);
    const canConfirm = !saving && !verifying && !!options && checkInValid && targetId !== "" && !sameSpot && targetOption?.ok === true && !movableReason && capNotice.kind !== "insufficient";

    const roomLabel = (r: HostalRoom) => {
        const o = optionsKey === currentKey ? options?.get(r.id) : undefined;
        const base = r.id === reservation.room_id ? " — actual" : "";
        const suffix = !o ? "" : o.ok ? (r.id === reservation.room_id ? " — actual, disponible" : " — disponible") : ` — ${MOVE_REASON_TEXT[o.reason ?? "occupied"]}`;
        return `${r.name} (${r.room_type}, cap. ${roomCapacity(r)}: ${capacityBreakdown(r)})${suffix || base}`;
    };

    // Las habitaciones archivadas no se ofrecen como destino.
    const sortedRooms = useMemo(() => rooms.filter((r) => options?.get(r.id)?.reason !== "room_archived"), [rooms, options]);

    async function confirm() {
        if (!canConfirm || targetId === "") return;
        setSaving(true);
        setError(null);
        onApplyOptimistic(Number(targetId), datesChanged ? checkIn : origIn, datesChanged ? checkOut : origOut);
        try {
            const res = await fetch(`/api/reservations/${reservation.id}/move`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    room_id: Number(targetId),
                    ...(datesChanged ? { check_in: checkIn, check_out: checkOut } : {}),
                    expected: { room_id: reservation.room_id, check_in: reservation.check_in, check_out: reservation.check_out },
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || !json.ok) {
                onRollback();
                const msg =
                    json.error === "habitacion_ocupada" ? "El destino ya fue ocupado por otra reserva. No se realizó el traslado."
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
            setError("No se pudo guardar el traslado (sin conexión). La reserva sigue donde estaba.");
            setSaving(false);
        }
    }

    const title = datesChanged ? (Number(targetId) === reservation.room_id ? "Cambiar fechas de la reserva" : targetId === "" ? "Trasladar reserva" : "Trasladar reserva y cambiar fechas") : "Trasladar reserva";

    return (
        <div className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Trasladar reserva" data-testid="move-dialog">
            <div className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto">
                <div className="flex items-start justify-between border-b p-4">
                    <div>
                        <h2 className="text-lg font-bold text-gray-900">{title}</h2>
                        <p className="text-sm text-gray-500">{reservation.guest_name}{reservation.code ? ` · ${reservation.code}` : ""}</p>
                    </div>
                    <button type="button" onClick={onClose} disabled={saving} aria-label="Cerrar" className="rounded p-1 text-gray-500 hover:bg-gray-100"><X size={18} /></button>
                </div>

                <div className="space-y-4 p-4 text-sm">
                    {movableReason && (
                        <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{MOVE_REASON_TEXT[movableReason]}</div>
                    )}
                    {loadError && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" data-testid="move-load-error">{loadError}</div>}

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
                                const o = optionsKey === currentKey ? options?.get(r.id) : undefined;
                                return <option key={r.id} value={r.id} disabled={!o?.ok}>{roomLabel(r)}</option>;
                            })}
                        </select>
                    </label>

                    <label className="block">
                        <span className="mb-1 block text-xs font-bold uppercase text-gray-500">Entrada nueva (la salida se ajusta: {nights} {nights === 1 ? "noche" : "noches"})</span>
                        <input
                            type="date"
                            data-testid="move-checkin-input"
                            className="w-full rounded-lg border border-gray-300 bg-white p-2.5"
                            value={checkIn}
                            disabled={saving || !!movableReason}
                            onChange={(e) => { setCheckIn(e.target.value); setError(null); }}
                        />
                    </label>

                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-lg bg-gray-50 p-3" data-testid="move-summary">
                        <div>
                            <p className="text-[10px] font-bold uppercase text-gray-400">Habitación anterior</p>
                            <p className="font-semibold text-gray-900">{fromRoom?.name ?? `#${reservation.room_id}`}</p>
                            <p className="text-xs text-gray-500" data-testid="move-from-dates">{origIn} → {origOut}</p>
                        </div>
                        <ArrowRight size={18} className="text-gray-400" />
                        <div>
                            <p className="text-[10px] font-bold uppercase text-gray-400">Habitación nueva</p>
                            <p className="font-semibold text-gray-900">{toRoom?.name ?? "—"}</p>
                            <p className="text-xs text-gray-700" data-testid="move-to-dates">{checkInValid ? `${checkIn} → ${checkOut}` : "—"}</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Noches</p><p className="font-medium" data-testid="move-nights">{nights}</p></div>
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Importe conservado</p><p className="font-medium" data-testid="move-amount">{formatCurrencyCLP(reservation.total_price)}</p></div>
                        <div><p className="text-[10px] font-bold uppercase text-gray-400">Ocupación</p><p className="font-medium" data-testid="move-occupancy">{pax} {pax === 1 ? "persona" : "personas"}{toRoom ? ` / cap. ${roomCapacity(toRoom)}` : ""}</p>{toRoom && <p className="text-[11px] text-gray-500" data-testid="move-capacity-detail">{capacityBreakdown(toRoom)}</p>}</div>
                    </div>

                    {verifying && (
                        <p className="flex items-center gap-2 text-gray-500" data-testid="move-verifying"><Loader2 size={14} className="animate-spin" />Verificando disponibilidad con las fechas nuevas…</p>
                    )}
                    {sameSpot && <p className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-gray-600" data-testid="move-nochange">Sin cambios: elija otra habitación u otra fecha de entrada.</p>}
                    {capNotice.kind === "reduction" && toRoom && (
                        <p className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900" data-testid="move-capacity-reduction">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                            La habitación nueva tiene menor capacidad ({capNotice.toCapacity} personas, {capacityBreakdown(toRoom)}) que la actual ({capNotice.fromCapacity}). La ocupación ({capNotice.pax}) es compatible. Se mantiene el importe acordado.
                        </p>
                    )}
                    {capNotice.kind === "insufficient" && toRoom && (
                        <div className="flex gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" role="alert" data-testid="move-capacity-insufficient">
                            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                            Capacidad insuficiente: la reserva tiene {capNotice.pax} {capNotice.pax === 1 ? "persona" : "personas"} y la habitación admite {capNotice.toCapacity} ({capacityBreakdown(toRoom)}). No se puede confirmar.
                        </div>
                    )}
                    {targetOption && !targetOption.ok && !sameSpot && !(targetOption.reason === "capacity" && capNotice.kind === "insufficient") && (
                        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" data-testid="move-blocked">
                            <p className="flex gap-2 font-semibold"><AlertTriangle size={16} className="mt-0.5 shrink-0" />{MOVE_REASON_TEXT[targetOption.reason ?? "occupied"]}</p>
                            {targetOption.conflicts?.map((c) => (
                                <p key={c.id} className="ml-6 text-xs">{c.code ?? `#${c.id}`}{c.guest_name ? ` · ${c.guest_name}` : ""} · {c.check_in} → {c.check_out}</p>
                            ))}
                        </div>
                    )}
                    {error && <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-red-800" role="alert" data-testid="move-error">{error}</div>}
                    <p className="text-xs text-gray-500">
                        Se conservan la duración, el importe acordado, huésped, empresa, pagos y documentos. El cambio queda registrado en las notas de la reserva.
                        Para cambiar la duración use la edición de la reserva.
                    </p>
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

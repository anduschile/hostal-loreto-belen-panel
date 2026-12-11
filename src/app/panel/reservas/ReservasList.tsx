"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Trash2, Edit2, FileCheck2 } from "lucide-react";
import ReservationFormModal from "@/components/reservations/ReservationFormModal";
import { HostalRoom, Guest } from "@/types/hostal";
import { formatSantiagoShort } from "@/lib/public-api/format";
import { stayOverlapsRange } from "@/lib/reservations/range";
import { formatDateCL } from "@/lib/utils/date";
import { reservationStatusLabel } from "@/lib/reservations/statusLabel";

type Reservation = {
    id: number;
    check_in: string; // "YYYY-MM-DD"
    check_out: string; // "YYYY-MM-DD"
    code?: string | null;
    status?: string | null;
    source?: string | null;
    hold_expires_at?: string | null;
    total_price?: number | null;
    hostal_rooms?: {
        name: string | null;
        code?: string | null;
    } | null;
    hostal_guests?: {
        full_name: string | null;
    } | null;
};

type Props = {
    initialReservations: Reservation[];
    today: string; // "YYYY-MM-DD"
    from: string; // rango activo que el servidor ya filtró
    to: string;
    rooms: HostalRoom[];
    guests: Guest[];
    highlightCode?: string | null; // reserva a resaltar (enlace directo del correo o búsqueda por código)
    searchedCode?: string | null; // PANEL-57: texto buscado en el buscador por código
    searchNotFound?: boolean; // PANEL-57: la búsqueda no encontró ninguna reserva
    docControl?: boolean; // LB-EMP-02A: control documental activo en el servidor (muestra el acceso a «Documentos»)
};

function parseDateSafe(value: string | undefined): Date | null {
    if (!value) return null;
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
}

// Reserva se considera dentro del rango si se cruza con [from, to]
function overlapsRange(res: Reservation, from: string, to: string): boolean {
    // check_in <= to && check_out >= from (misma regla que aplica el servidor)
    return stayOverlapsRange(res.check_in, res.check_out, from, to);
}

export default function ReservasList({ initialReservations, from: activeFrom, to: activeTo, rooms, guests, highlightCode, searchedCode, searchNotFound, docControl }: Props) {
    const router = useRouter();
    const [from, setFrom] = useState<string>(activeFrom);
    const [to, setTo] = useState<string>(activeTo);
    const [reservations, setReservations] =
        useState<Reservation[]>(initialReservations);

    // Al cambiar el rango, el servidor entrega otra lista: se vuelve a sincronizar.
    useEffect(() => {
        setReservations(initialReservations);
        setFrom(activeFrom);
        setTo(activeTo);
    }, [initialReservations, activeFrom, activeTo]);
    // Al llegar con ?codigo=, se lleva la vista a esa tarjeta (si no está en la lista, no pasa nada).
    useEffect(() => {
        if (!highlightCode) return;
        const target = initialReservations.find((r) => r.code === highlightCode);
        if (!target || (target.status !== "pending" && !searchedCode)) return;
        document.getElementById(`reserva-${target.id}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, [highlightCode, initialReservations, searchedCode]);
    const [deletingId, setDeletingId] = useState<number | null>(null);
    const [actingId, setActingId] = useState<number | null>(null);

    // Modal state
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [editingReservation, setEditingReservation] = useState<any>(null); // Ussing any to avoid strict type mismatch with existing partial type

    // Filtro en memoria
    const filtered = useMemo(() => {
        if (!reservations || reservations.length === 0) return [];
        if (!from || !to) return reservations;

        return reservations.filter((res) => overlapsRange(res, from, to));
    }, [reservations, from, to]);

    const handleApply = () => {
        const fromDate = parseDateSafe(from);
        const toDate = parseDateSafe(to);

        if (!fromDate || !toDate) return;

        // Se consulta al servidor con el rango elegido (ordenado de menor a mayor).
        const [f, t] = fromDate > toDate ? [to, from] : [from, to];
        setFrom(f);
        setTo(t);
        router.push(`/panel/reservas?from=${f}&to=${t}`);
    };

    const handleDelete = async (id: number) => {
        const ok = window.confirm(
            `¿Seguro que deseas eliminar la reserva #${id}? Esta acción no se puede deshacer.`
        );
        if (!ok) return;

        try {
            setDeletingId(id);
            const res = await fetch(`/api/reservations?id=${id}`, {
                method: "DELETE",
            });
            const json = await res.json();
            if (!json.ok) throw new Error(json.error || "Error al eliminar");

            setReservations((prev) => prev.filter((r) => r.id !== id));
            router.refresh();
        } catch (e: any) {
            alert(e.message || "Error al eliminar la reserva");
        } finally {
            setDeletingId(null);
        }
    };

    // Solicitudes web pendientes: confirmar (-> confirmed) o rechazar (-> rechazada) con el endpoint de estado.
    const handleSolicitud = async (id: number, status: "confirmed" | "rechazada") => {
        const ok = window.confirm(
            status === "confirmed"
                ? `¿Confirmar la solicitud #${id}? Se enviará un correo de confirmación al huésped.`
                : `¿Rechazar la solicitud #${id}? No se enviará correo al huésped.`
        );
        if (!ok) return;

        try {
            setActingId(id);
            const res = await fetch(`/api/reservations/${id}/status`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ status }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok || json.ok === false) {
                if (json.error === "habitacion_ocupada") {
                    throw new Error("La habitación ya tiene una reserva en esas fechas; no se puede confirmar.");
                }
                throw new Error(typeof json.error === "string" ? json.error : "Error al actualizar el estado");
            }

            setReservations((prev) =>
                prev.map((r) => (r.id === id ? { ...r, status, hold_expires_at: null } : r))
            );
            router.refresh();
        } catch (e: any) {
            alert(e.message || "Error al actualizar el estado");
        } finally {
            setActingId(null);
        }
    };

    const handleNew = () => {
        setEditingReservation(null);
        setIsModalOpen(true);
    };

    const handleEdit = (res: Reservation) => {
        setEditingReservation(res);
        setIsModalOpen(true);
    };

    const handleSuccess = () => {
        router.refresh();
        setIsModalOpen(false);
        // We could also re-fetch here if we wanted client-side update without full refresh
    };

    const handleGuestUpdate = () => {
        // Typically we'd update the guests list here, 
        // but for now we rely on server refresh or just let it be.
        router.refresh();
    };

    return (
        <div className="space-y-4">
            {/* FILTROS */}
            <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col">
                    <label className="text-xs font-semibold text-gray-600 mb-1">
                        Fecha inicio
                    </label>
                    <input
                        type="date"
                        value={from}
                        onChange={(e) => setFrom(e.target.value)}
                        className="border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                </div>

                <div className="flex flex-col">
                    <label className="text-xs font-semibold text-gray-600 mb-1">
                        Fecha fin
                    </label>
                    <input
                        type="date"
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        className="border rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                </div>

                <form method="get" action="/panel/reservas" className="flex items-end gap-2" role="search" data-testid="reservas-buscador">
                    <div className="flex flex-col">
                        <label htmlFor="reservas-buscar" className="text-xs font-semibold text-gray-600 mb-1">
                            Buscar por código
                        </label>
                        <input
                            id="reservas-buscar"
                            name="buscar"
                            type="search"
                            maxLength={64}
                            defaultValue={searchedCode ?? ""}
                            placeholder="Ej.: W20261210141020863"
                            className="border rounded-md px-3 py-2 text-sm w-60 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                    </div>
                    <button type="submit" className="h-[38px] px-4 rounded-md border border-blue-600 text-blue-700 text-sm font-semibold hover:bg-blue-50 transition-colors">
                        Buscar
                    </button>
                </form>

                <button
                    onClick={handleApply}
                    className="h-[38px] px-5 rounded-md bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors"
                >
                    Aplicar
                </button>

                <button
                    type="button"
                    onClick={handleNew}
                    className="h-[38px] px-5 rounded-md bg-green-600 text-white text-sm font-semibold hover:bg-green-700 transition-colors ml-auto"
                >
                    Nueva reserva
                </button>
            </div>

            {/* TEXTO DE RANGO */}
            <p className="text-xs text-gray-500">
                Mostrando reservas desde{" "}
                <span className="font-semibold">{from || "-"}</span> hasta{" "}
                <span className="font-semibold">{to || "-"}</span>.
            </p>

            {searchedCode && searchNotFound && (
                <p className="text-sm text-amber-700" role="status" data-testid="reservas-buscar-sin-resultado">
                    No se encontró ninguna reserva con el código «{searchedCode}».
                </p>
            )}

            {/* LISTA / VACÍO */}
            {(!filtered || filtered.length === 0) && (
                <div className="border rounded-xl px-4 py-8 text-center text-sm text-gray-500 bg-white">
                    No hay reservas en este rango.
                </div>
            )}

            {filtered && filtered.length > 0 && (
                <div className="space-y-3">
                    {filtered.map((res) => {
                        const roomName =
                            res.hostal_rooms?.name ??
                            (res.hostal_rooms?.code
                                ? `Habitación ${res.hostal_rooms.code}`
                                : "Sin habitación");
                        const guestName = res.hostal_guests?.full_name ?? "Sin huésped";

                        // Las columnas date se formatean sobre el texto YYYY-MM-DD (sin pasar por Date/zona horaria).
                        const inLabel = formatDateCL(String(res.check_in).slice(0, 10));
                        const outLabel = formatDateCL(String(res.check_out).slice(0, 10));

                        const isDeleting = deletingId === res.id;
                        const isHighlighted = !!highlightCode && res.code === highlightCode && (res.status === "pending" || !!searchedCode);

                        return (
                            <div
                                key={res.id}
                                id={`reserva-${res.id}`}
                                data-highlighted={isHighlighted ? "true" : undefined}
                                className={`border rounded-xl px-4 py-3 shadow-sm flex flex-col gap-2 ${isHighlighted ? "bg-amber-50 ring-2 ring-amber-400" : "bg-white"}`}
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <div className="text-sm font-semibold text-gray-900">
                                            {guestName}
                                            {res.source === "web" && (
                                                <span className="ml-2 align-middle rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                                                    Web
                                                </span>
                                            )}
                                        </div>
                                        {res.code && (
                                            <div className="text-[11px] font-mono text-gray-500" data-testid="reserva-codigo">
                                                Código: {res.code}
                                            </div>
                                        )}
                                        <div className="text-xs text-gray-600">
                                            {roomName} — {inLabel} → {outLabel}
                                        </div>
                                        {res.status && (
                                            <div className={`text-[11px] tracking-wide mt-1 ${res.status === "rechazada" ? "text-rose-500" : "text-gray-400"}`} data-status={res.status}>
                                                Estado: {reservationStatusLabel(res.status)}
                                                {res.status === "pending" && res.hold_expires_at && (
                                                    <span className="ml-2 normal-case text-amber-600">
                                                        vence {formatSantiagoShort(res.hold_expires_at)}
                                                    </span>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex gap-2">
                                        {docControl && (res as { company_id?: number | null }).company_id && ["confirmed", "checked_in", "checked_out"].includes(String(res.status)) && (
                                            <Link
                                                href={`/panel/documentos?reserva=${res.id}`}
                                                className="text-emerald-700 hover:bg-emerald-50 rounded-full p-1 flex items-center justify-center"
                                                title="Documentos de respaldo de la empresa"
                                                aria-label={`Documentos de la reserva ${res.code ?? res.id}`}
                                            >
                                                <FileCheck2 size={16} />
                                            </Link>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => handleEdit(res)}
                                            className="text-blue-600 hover:bg-blue-50 rounded-full p-1 flex items-center justify-center"
                                            title="Editar reserva"
                                        >
                                            <Edit2 size={16} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleDelete(res.id)}
                                            disabled={isDeleting}
                                            className="text-red-600 hover:bg-red-50 rounded-full p-1 flex items-center justify-center disabled:opacity-50"
                                            title="Eliminar reserva"
                                        >
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
                                </div>

                                {res.source === "web" && res.status === "pending" && (
                                    <div className="flex gap-2">
                                        <button
                                            type="button"
                                            onClick={() => handleSolicitud(res.id, "confirmed")}
                                            disabled={actingId === res.id}
                                            className="rounded-md bg-green-600 px-3 py-1 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50"
                                        >
                                            Confirmar
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => handleSolicitud(res.id, "rechazada")}
                                            disabled={actingId === res.id}
                                            className="rounded-md border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                        >
                                            Rechazar
                                        </button>
                                    </div>
                                )}

                                {typeof res.total_price === "number" && (
                                    <div className="text-[11px] text-gray-500">
                                        Total:{" "}
                                        <span className="font-semibold">
                                            ${res.total_price.toLocaleString("es-CL")}
                                        </span>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            {/* MODAL EDICIÓN */}
            <ReservationFormModal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                onSuccess={handleSuccess}
                reservationToEdit={editingReservation}
                rooms={rooms}
                guests={guests}
                onGuestsUpdate={handleGuestUpdate}
            />
        </div>
    );
}

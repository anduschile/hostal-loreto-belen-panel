"use client";

import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import {
    format,
    startOfWeek,
    endOfWeek,
    eachDayOfInterval,
    startOfMonth,
    endOfMonth,
    addDays,
} from "date-fns";
import {
    CalendarData,
    CalendarReservation,
    CalendarRoom,
    EXTERNAL_ROOM_ID,
} from "@/lib/data/calendar";
import CalendarHeader from "./CalendarHeader";
import ReservationFormModal from "@/components/reservations/ReservationFormModal";
import { HostalRoom, Guest, Reservation } from "@/types/hostal";
import { useRouter } from "next/navigation";
import CalendarMonthView from "./CalendarMonthView";
import CalendarTimelineView from "./CalendarTimelineView";
import { ExternalLink } from "lucide-react";
import { toast } from "sonner";
import MoveReservationDialog from "./MoveReservationDialog";
import { reservationMovability, type MoveReason } from "@/lib/reservations/move";

type Props = {
    initialData: CalendarData;
    masterRooms: HostalRoom[];
    masterGuests: Guest[];
};

export default function CalendarWrapper({
    initialData,
    masterRooms,
    masterGuests,
}: Props) {
    const router = useRouter();
    const [currentDate, setCurrentDate] = useState(new Date());
    const [viewMode, setViewMode] = useState<"day" | "week" | "month">("week");

    // Filters
    const [filters, setFilters] = useState({ status: "all", roomType: "all" });

    // Data State
    const [data, setData] = useState<CalendarData>(initialData);
    console.log(`[CalendarWrapper] State Rooms: ${data.rooms.length}`);
    const [loading, setLoading] = useState(false);

    // Master Data (Client-side cache for modal)
    const [guests, setGuests] = useState<Guest[]>(masterGuests);

    // Modal State
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [modalReservation, setModalReservation] = useState<Reservation | null>(
        null
    );
    const [modalInitialData, setModalInitialData] = useState<{
        checkIn?: string;
        checkOut?: string;
        roomId?: number;
    }>({});

    // LB-36: traslado de reservas entre habitaciones (arrastre o botón/selector)
    const [drag, setDrag] = useState<{
        reservationId: number;
        fromRoomId: number;
        options: Map<number, { ok: boolean; reason?: MoveReason }> | null;
    } | null>(null);
    const [moveDialog, setMoveDialog] = useState<{ reservation: CalendarReservation; targetId: number | null } | null>(null);
    // Copia del estado antes del movimiento provisional (ref: el rollback se llama en el mismo manejador async, un state quedaría obsoleto).
    const moveSnapshot = useRef<CalendarData | null>(null);

    const handleDragStartMove = (res: CalendarReservation) => {
        if (res.room_id == null) return;
        setDrag({ reservationId: res.id, fromRoomId: res.room_id, options: null });
        // Colorea las habitaciones disponibles / con conflicto (la validación final la repite el servidor al confirmar).
        fetch(`/api/reservations/${res.id}/move`, { cache: "no-store" })
            .then((r) => r.json())
            .then((j) => {
                if (!j?.ok) return;
                const map = new Map<number, { ok: boolean; reason?: MoveReason }>(
                    (j.data.options as { room_id: number; ok: boolean; reason?: MoveReason }[]).map((o) => [o.room_id, { ok: o.ok, reason: o.reason }])
                );
                setDrag((d) => (d && d.reservationId === res.id ? { ...d, options: map } : d));
            })
            .catch(() => { /* sin colores: el servidor valida igual al confirmar */ });
    };
    const handleDragEndMove = () => setDrag(null);
    const handleDropOnRoom = (res: CalendarReservation, roomId: number) => {
        const o = drag?.options?.get(roomId);
        setDrag(null);
        if (o && !o.ok) {
            toast.error("No se puede trasladar a esa habitación");
        }
        setMoveDialog({ reservation: res, targetId: roomId });
    };
    const handleMoveClick = (res: CalendarReservation) => setMoveDialog({ reservation: res, targetId: null });

    const applyOptimisticMove = (toRoomId: number) => {
        if (!moveDialog) return;
        moveSnapshot.current = data;
        setData((d) => ({
            ...d,
            reservations: d.reservations.map((r) => (r.id === moveDialog.reservation.id ? { ...r, room_id: toRoomId } : r)),
        }));
    };
    const rollbackMove = () => {
        if (moveSnapshot.current) setData(moveSnapshot.current);
        moveSnapshot.current = null;
    };
    const handleMoved = () => {
        moveSnapshot.current = null;
        setMoveDialog(null);
        toast.success("Reserva trasladada");
        fetchData();
        router.refresh();
    };

    // 🔹 Tipos de habitación dinámicos (desde la BD real)
    const roomTypeOptions = useMemo(
        () =>
            Array.from(
                new Set(
                    masterRooms
                        .map((r: any) => r.room_type as string | null)
                        .filter((rt): rt is string => !!rt)
                )
            ),
        [masterRooms]
    );

    // Date Range Calculation
    const getRange = useCallback(() => {
        let start, end;
        // Month view needs full month range
        if (viewMode === "month") {
            start = startOfMonth(currentDate);
            end = endOfMonth(currentDate);
        } else if (viewMode === "week") {
            start = startOfWeek(currentDate, { weekStartsOn: 1 });
            end = endOfWeek(currentDate, { weekStartsOn: 1 });
        } else {
            // Day view: just today
            start = currentDate;
            end = currentDate;
        }
        return { start, end, days: eachDayOfInterval({ start, end }) };
    }, [currentDate, viewMode]);

    const { start, end, days } = getRange();

    const fetchData = async () => {
        setLoading(true);
        try {
            const fromStr = format(start, "yyyy-MM-dd");
            const toStr = format(end, "yyyy-MM-dd");

            // Build Query Params
            const params = new URLSearchParams({
                from: fromStr,
                to: toStr,
            });
            if (filters.status && filters.status !== "all")
                params.append("status", filters.status);
            if (filters.roomType && filters.roomType !== "all")
                params.append("room_type", filters.roomType);

            const res = await fetch(`/api/calendar?${params.toString()}`);
            const json = await res.json();
            if (json.ok) {
                // INJECT EXTERNAL ROW
                const apiData = json.data as CalendarData;
                const activeExternalReservations = apiData.reservations.filter(r => r.room_id === EXTERNAL_ROOM_ID);

                // Add External Room if it has reservations OR always (User requested "Always visible")
                // Adding always for consistency
                const externalRoom: CalendarRoom = {
                    id: EXTERNAL_ROOM_ID,
                    name: "Derivaciones",
                    type: "Externo",
                    capacity: 0,
                    status: "active"
                };

                setData({
                    rooms: [...apiData.rooms, externalRoom],
                    reservations: apiData.reservations
                });

            } else {
                console.error(json.error);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchData();
    }, [currentDate, viewMode, filters]);

    // --- INTERACTIONS ---

    const handleReservationClick = (res: CalendarReservation) => {
        const fullRes: any = { ...res };
        setModalReservation(fullRes);
        setModalInitialData({});
        setIsModalOpen(true);
    };

    const handleEmptyClick = (date: Date, roomId: number) => {
        const checkIn = format(date, "yyyy-MM-dd");
        const checkOut = format(addDays(date, 1), "yyyy-MM-dd");

        setModalReservation(null);
        setModalInitialData({
            roomId,
            checkIn,
            checkOut,
        });
        setIsModalOpen(true);
    };

    const handleEmptyClickRoom = (room: CalendarRoom, date: Date) => {
        handleEmptyClick(date, room.id);
    };

    const handleModalSuccess = () => {
        fetchData();
        router.refresh();
    };

    const handleGuestUpdate = (newGuest: Guest) => {
        setGuests((prev) =>
            [...prev, newGuest].sort((a, b) => a.full_name.localeCompare(b.full_name))
        );
    };

    return (
        <div className="flex flex-col h-[calc(100vh-100px)] bg-white border rounded-xl shadow-2xl relative">
            <CalendarHeader
                currentDate={currentDate}
                viewMode={viewMode}
                onDateChange={setCurrentDate}
                onViewModeChange={setViewMode}
                onFilterChange={setFilters}
                loading={loading}
                roomTypes={roomTypeOptions}
            />

            <div className="flex-1 relative min-h-0 overflow-hidden flex flex-col">
                {viewMode === "month" ? (
                    <CalendarMonthView
                        currentDate={currentDate}
                        rooms={data.rooms}
                        reservations={data.reservations}
                        onReservationClick={handleReservationClick}
                        onEmptyClick={handleEmptyClick}
                    />
                ) : (
                    <CalendarTimelineView
                        data={data}
                        days={days}
                        viewMode={viewMode}
                        start={start}
                        end={end}
                        onReservationClick={handleReservationClick}
                        onEmptyClick={handleEmptyClickRoom}
                        drag={drag}
                        onDragStartMove={handleDragStartMove}
                        onDragEndMove={handleDragEndMove}
                        onDropOnRoom={handleDropOnRoom}
                        onMoveClick={handleMoveClick}
                    />
                )}
            </div>

            {moveDialog && (
                <MoveReservationDialog
                    reservation={moveDialog.reservation}
                    rooms={masterRooms}
                    initialTargetId={moveDialog.targetId}
                    onClose={() => setMoveDialog(null)}
                    onApplyOptimistic={applyOptimisticMove}
                    onRollback={rollbackMove}
                    onMoved={handleMoved}
                />
            )}

            {/* MODAL */}
            <ReservationFormModal
                isOpen={isModalOpen}
                onClose={() => setIsModalOpen(false)}
                onSuccess={handleModalSuccess}
                reservationToEdit={modalReservation}
                initialData={modalInitialData}
                rooms={masterRooms}
                guests={guests}
                onGuestsUpdate={handleGuestUpdate}
            />
        </div>
    );
}

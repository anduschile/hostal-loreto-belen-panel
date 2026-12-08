"use client";

import { format, startOfDay, endOfDay, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { CalendarData, CalendarReservation } from "@/lib/data/calendar";
import CalendarExternalCell from "./CalendarExternalCell";
import { EXTERNAL_ROOM_ID } from "@/lib/data/calendar";
import ReservationBlock from "./ReservationBlock";
import { reservationMovability, MOVE_REASON_TEXT, type MoveReason } from "@/lib/reservations/move";

type ViewMode = "day" | "week";

type Props = {
    data: CalendarData;
    days: Date[];
    viewMode: ViewMode;
    start: Date;
    end: Date;
    onReservationClick: (res: CalendarReservation) => void;
    onEmptyClick: (room: { id: number }, date: Date) => void;
    /** LB-36: arrastre de reservas entre habitaciones. */
    drag?: { reservationId: number; fromRoomId: number; options: Map<number, { ok: boolean; reason?: MoveReason }> | null } | null;
    onDragStartMove?: (res: CalendarReservation) => void;
    onDragEndMove?: () => void;
    onDropOnRoom?: (res: CalendarReservation, roomId: number) => void;
    onMoveClick?: (res: CalendarReservation) => void;
};

export default function CalendarTimelineView({
    data,
    days,
    viewMode,
    start,
    end,
    onReservationClick,
    onEmptyClick,
    drag,
    onDragStartMove,
    onDragEndMove,
    onDropOnRoom,
    onMoveClick,
}: Props) {
    const rooms = data.rooms;
    const reservations = data.reservations;

    const viewStart = startOfDay(start);
    const viewEnd = endOfDay(end);
    const totalDays = days.length;
    const unitWidth = 100 / totalDays;

    return (
        <div className="flex-1 w-full h-full overflow-hidden flex flex-col bg-white">
            {/* Contenedor principal scrollable */}
            <div className="flex-1 overflow-auto relative custom-scrollbar">

                {/* 
                    CONTENEDOR DEL CALENDARIO
                    Usamos w-max para forzar que el ancho sea el del contenido (headers + celdas),
                    activando el scroll horizontal en el padre.
                */}
                <div className="w-max min-w-full flex flex-col relative pb-4 bg-white">

                    {/* 
                        HEADER: DÍAS (Sticky Top)
                        z-40 para estar sobre el contenido.
                    */}
                    <div className="flex border-b h-[60px] sticky top-0 z-40 bg-white shadow-sm">

                        {/* 
                            ESQUINA SUPERIOR IZQUIERDA (Sticky Left + Top)
                            Debe estar por encima de todo (z-50).
                        */}
                        <div className="
                            sticky left-0 top-0 z-50 
                            min-w-[140px] w-[140px] md:min-w-[200px] md:w-[200px] 
                            bg-slate-900 text-white
                            border-r border-slate-700
                            flex items-center justify-center 
                            text-xs font-bold uppercase tracking-wider
                            shadow-[4px_4px_10px_rgba(0,0,0,0.1)]
                        ">
                            Habitaciones
                        </div>

                        {/* 
                            FILA DE FECHAS
                            Se mueve horizontalmente.
                        */}
                        <div className="flex flex-1 bg-white">
                            {days.map((day) => (
                                <div
                                    key={day.toISOString()}
                                    className="flex-1 min-w-[80px] border-r border-gray-100 text-center py-2 flex flex-col justify-center bg-white"
                                >
                                    <span className="text-[10px] text-gray-400 uppercase font-semibold tracking-wide">
                                        {format(day, "EEE", { locale: es })}
                                    </span>
                                    <span className="text-sm font-bold text-gray-800">
                                        {format(day, "d MMM", { locale: es })}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* BODY: HABITACIONES */}
                    <div className="flex flex-col">
                        {rooms.map((room) => {
                            const isExternal = room.id === EXTERNAL_ROOM_ID;

                            // LB-36: estado de la fila como destino del arrastre
                            const opt = drag && !isExternal ? drag.options?.get(room.id) : undefined;
                            const isSource = !!drag && room.id === drag.fromRoomId;
                            const dropState: "none" | "source" | "ok" | "blocked" | "pending" =
                                !drag || isExternal ? "none" : isSource ? "source" : !drag.options ? "pending" : opt?.ok ? "ok" : "blocked";
                            const dropClasses =
                                dropState === "ok" ? "bg-emerald-50 ring-2 ring-inset ring-emerald-400"
                                : dropState === "blocked" ? "bg-red-50/70 ring-1 ring-inset ring-red-300 opacity-70"
                                : dropState === "source" ? "ring-2 ring-inset ring-slate-300"
                                : "";

                            return (
                                <div
                                    key={room.id}
                                    data-room-id={room.id}
                                    data-drop-state={dropState}
                                    title={dropState === "blocked" && opt?.reason ? MOVE_REASON_TEXT[opt.reason] : undefined}
                                    onDragOver={drag && !isExternal && dropState !== "source" ? (e) => {
                                        e.preventDefault();
                                        e.dataTransfer.dropEffect = dropState === "blocked" ? "none" : "move";
                                    } : undefined}
                                    onDrop={drag && !isExternal ? (e) => {
                                        e.preventDefault();
                                        const res = reservations.find((r) => r.id === drag.reservationId);
                                        if (res && dropState !== "source") onDropOnRoom?.(res, room.id);
                                    } : undefined}
                                    className={`flex border-b ${isExternal ? 'min-h-[140px]' : 'min-h-[70px]'} relative group hover:bg-gray-50 transition-colors ${dropClasses}`}
                                >
                                    {/* 
                                        COLUMNA IZQUIERDA: DATOS HABITACIÓN (Sticky Left)
                                        z-30 para estar sobre el contenido.
                                    */}
                                    <div className="
                                        sticky left-0 z-30 
                                        min-w-[140px] w-[140px] md:min-w-[200px] md:w-[200px] 
                                        bg-slate-50/95 backdrop-blur-sm
                                        border-r border-gray-200 
                                        p-3 flex flex-col justify-center 
                                        shadow-[2px_0_10px_rgba(0,0,0,0.05)]
                                    ">
                                        <div className="font-bold text-sm text-gray-800 leading-tight">
                                            {room.name}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2 mt-1.5">
                                            <span className={`text-[9px] uppercase font-bold px-1.5 py-0.5 rounded border ${isExternal ? 'bg-purple-50 text-purple-700 border-purple-100' : 'bg-blue-50 text-blue-600 border-blue-100'}`}>
                                                {room.type}
                                            </span>
                                            <span className="text-[10px] text-gray-500 flex items-center gap-1" title="Capacidad">
                                                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-gray-100 border border-gray-200 text-[9px] font-medium">
                                                    {room.capacity ?? "-"}
                                                </span>
                                            </span>
                                        </div>
                                    </div>

                                    {/* GRID DE RESERVAS */}
                                    <div className="flex flex-1 relative">
                                        {/* Celdas de fondo */}
                                        {days.map((day) => {
                                            if (isExternal) {
                                                // EXTERNAL: Cell-based rendering
                                                const dayReservations = reservations.filter(r =>
                                                    r.room_id === room.id &&
                                                    r.check_in <= format(day, 'yyyy-MM-dd') &&
                                                    r.check_out > format(day, 'yyyy-MM-dd')
                                                );

                                                return (
                                                    <div
                                                        key={day.toISOString()}
                                                        className="flex-1 min-w-[80px] border-r border-gray-100 h-full relative p-1"
                                                    >
                                                        <CalendarExternalCell
                                                            date={day}
                                                            reservations={dayReservations}
                                                            onReservationClick={onReservationClick}
                                                            viewMode={viewMode === 'day' ? 'day' : 'week'} // Default to week logic unless explicit day view
                                                        />
                                                    </div>
                                                );
                                            }

                                            return (
                                                <div
                                                    key={day.toISOString()}
                                                    className="flex-1 min-w-[80px] border-r border-gray-100 h-full relative cursor-pointer hover:bg-blue-50/50 transition-colors"
                                                    onClick={() => onEmptyClick(room, day)}
                                                    title={`Crear reserva en ${room.name} el ${format(
                                                        day,
                                                        "dd/MM"
                                                    )}`}
                                                />
                                            );
                                        })}

                                        {/* BLOQUES DE RESERVA (SOLO INTERNAL) */}
                                        {!isExternal && reservations
                                            .filter((r) => r.room_id === room.id)
                                            .map((res) => {
                                                const checkIn = parseISO(res.check_in);
                                                const checkOut = parseISO(res.check_out);

                                                if (checkOut <= viewStart || checkIn > viewEnd) return null;

                                                const effectiveStart =
                                                    checkIn < viewStart ? viewStart : checkIn;
                                                const effectiveEnd =
                                                    checkOut > viewEnd ? viewEnd : checkOut;

                                                const startOffset = Math.ceil(
                                                    (effectiveStart.getTime() - viewStart.getTime()) /
                                                    (1000 * 60 * 60 * 24)
                                                );
                                                const duration = Math.ceil(
                                                    (effectiveEnd.getTime() - effectiveStart.getTime()) /
                                                    (1000 * 60 * 60 * 24)
                                                );

                                                const left = startOffset * unitWidth;
                                                const width = duration * unitWidth;

                                                return (
                                                    <div
                                                        key={res.id}
                                                        style={{
                                                            position: "absolute",
                                                            left: `${left}%`,
                                                            width: `${width}%`,
                                                            top: "6px",
                                                            bottom: "6px",
                                                            zIndex: 10,
                                                            paddingLeft: "2px",
                                                            paddingRight: "2px"
                                                        }}
                                                    >
                                                        <ReservationBlock
                                                            reservation={res}
                                                            onClick={() => onReservationClick(res)}
                                                            viewMode={viewMode}
                                                            movable={!!onDragStartMove && reservationMovability({ ...res, room_id: res.room_id }).ok}
                                                            isDragging={drag?.reservationId === res.id}
                                                            onDragStartMove={onDragStartMove}
                                                            onDragEndMove={onDragEndMove}
                                                            onMoveClick={onMoveClick}
                                                        />
                                                    </div>
                                                );
                                            })}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </div>
    );
}

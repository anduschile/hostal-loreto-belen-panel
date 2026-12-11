"use client";

import { useRef, useState } from "react";
import { format, startOfDay, endOfDay, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { CalendarData, CalendarReservation } from "@/lib/data/calendar";
import CalendarExternalCell from "./CalendarExternalCell";
import { EXTERNAL_ROOM_ID } from "@/lib/data/calendar";
import ReservationBlock from "./ReservationBlock";
import { reservationMovability, addDaysISO, nightsBetweenISO, capacityShort, capacityTitle } from "@/lib/reservations/move";

type ViewMode = "day" | "week";

type Props = {
    data: CalendarData;
    days: Date[];
    viewMode: ViewMode;
    start: Date;
    end: Date;
    onReservationClick: (res: CalendarReservation) => void;
    onEmptyClick: (room: { id: number }, date: Date) => void;
    /**
     * LB-36 / PANEL-54: arrastre de reservas. Vertical = habitación, horizontal = fechas, diagonal = ambas.
     * grabDate = día de la estancia que se agarró (el desplazamiento es soltado − agarrado: no depende de desde dónde se empiece a arrastrar).
     */
    drag?: { reservationId: number; fromRoomId: number; grabDate: string } | null;
    onDragStartMove?: (res: CalendarReservation, grabDate: string) => void;
    onDragEndMove?: () => void;
    onDropOnRoom?: (res: CalendarReservation, roomId: number, dropDate: string) => void;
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

    // PANEL-54: día (yyyy-MM-dd) bajo el puntero, medido sobre la cuadrícula de la fila (no depende del elemento que reciba el evento).
    const grabRef = useRef<string | null>(null);
    const [hover, setHover] = useState<{ roomId: number; day: string } | null>(null);
    const dayAt = (grid: Element | null, clientX: number): string | null => {
        if (!grid || totalDays < 1) return null;
        const r = grid.getBoundingClientRect();
        if (r.width <= 0) return null;
        const idx = Math.max(0, Math.min(totalDays - 1, Math.floor((clientX - r.left) / (r.width / totalDays))));
        return format(days[idx], "yyyy-MM-dd");
    };
    const dragRes = drag ? reservations.find((r) => r.id === drag.reservationId) : undefined;
    const dragNights = dragRes ? nightsBetweenISO(dragRes.check_in, dragRes.check_out) : 0;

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
                            // PANEL-54: la disponibilidad depende de las fechas de destino (celda donde se suelta), así que no se pinta aquí:
                            // se verifica en el diálogo de confirmación con habitación y fechas nuevas.
                            const isSource = !!drag && room.id === drag.fromRoomId;
                            const dropState: "none" | "source" | "target" = !drag || isExternal ? "none" : isSource ? "source" : "target";
                            const dropClasses = dropState === "target" ? "ring-1 ring-inset ring-blue-200" : dropState === "source" ? "ring-2 ring-inset ring-slate-300" : "";
                            const preview = drag && dragRes && hover && hover.roomId === room.id && !isExternal
                                ? (() => {
                                    const start = addDaysISO(dragRes.check_in, nightsBetweenISO(drag.grabDate, hover.day));
                                    const i0 = days.findIndex((d) => format(d, "yyyy-MM-dd") === start);
                                    const first = i0 >= 0 ? i0 : start < format(days[0], "yyyy-MM-dd") ? -(nightsBetweenISO(start, format(days[0], "yyyy-MM-dd"))) : totalDays;
                                    const a = Math.max(0, first), b = Math.min(totalDays, first + dragNights);
                                    return b > a ? { left: a * unitWidth, width: (b - a) * unitWidth, start } : null;
                                })()
                                : null;

                            return (
                                <div
                                    key={room.id}
                                    data-room-id={room.id}
                                    data-drop-state={dropState}
                                    onDragOver={drag && !isExternal ? (e) => {
                                        e.preventDefault();
                                        e.dataTransfer.dropEffect = "move";
                                        const d = dayAt(e.currentTarget.querySelector("[data-grid]"), e.clientX);
                                        if (d && (hover?.roomId !== room.id || hover.day !== d)) setHover({ roomId: room.id, day: d });
                                    } : undefined}
                                    onDrop={drag && !isExternal ? (e) => {
                                        e.preventDefault();
                                        const d = dayAt(e.currentTarget.querySelector("[data-grid]"), e.clientX);
                                        setHover(null);
                                        const res = reservations.find((r) => r.id === drag.reservationId);
                                        if (res && d) onDropOnRoom?.(res, room.id, d);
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
                                            <span className="text-[10px] text-gray-500 flex items-center gap-1" title={`Capacidad: ${capacityTitle({ capacity_adults: room.capacity, capacity_children: room.capacity_children })}`}>
                                                <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-gray-100 border border-gray-200 text-[9px] font-medium">
                                                    {room.capacity == null ? "-" : capacityShort({ capacity_adults: room.capacity, capacity_children: room.capacity_children })}
                                                </span>
                                            </span>
                                        </div>
                                    </div>

                                    {/* GRID DE RESERVAS */}
                                    <div className="flex flex-1 relative" data-grid>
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

                                        {preview && (
                                            <div
                                                data-testid="drop-preview"
                                                data-start={preview.start}
                                                className="pointer-events-none absolute top-1 bottom-1 z-20 rounded border-2 border-dashed border-blue-500 bg-blue-200/40"
                                                style={{ left: `${preview.left}%`, width: `${preview.width}%` }}
                                            />
                                        )}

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
                                                        onDragStartCapture={(e) => {
                                                            // Día de la estancia que se agarró (según dónde se pulsa dentro de la parte visible de la barra).
                                                            const rect = e.currentTarget.getBoundingClientRect();
                                                            const i = rect.width > 0 ? Math.max(0, Math.min(duration - 1, Math.floor((e.clientX - rect.left) / (rect.width / duration)))) : 0;
                                                            grabRef.current = addDaysISO(format(effectiveStart, "yyyy-MM-dd"), i);
                                                        }}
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
                                                            roomLabel={room.name}
                                                            movable={!!onDragStartMove && reservationMovability({ ...res, room_id: res.room_id }).ok}
                                                            isDragging={drag?.reservationId === res.id}
                                                            onDragStartMove={(r) => onDragStartMove?.(r, grabRef.current ?? r.check_in)}
                                                            onDragEndMove={() => { setHover(null); onDragEndMove?.(); }}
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

"use client";

import { CalendarReservation } from "@/lib/data/calendar";
import { formatCurrencyCLP } from "@/lib/formatters";
import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { reservationStatusLabel } from "@/lib/reservations/statusLabel";
import { User, Building2, Clock, ArrowRightLeft } from "lucide-react";
import { reservationTooltipFacts } from "@/lib/reservations/tooltipFacts";

/** PANEL-57B: el tooltip aparece tras este tiempo de hover estable; cualquier pulsación o arrastre lo cancela. */
export const TOOLTIP_DELAY_MS = 500;

type Props = {
    reservation: CalendarReservation;
    style?: React.CSSProperties;
    onClick: (res: CalendarReservation) => void;
    viewMode?: "day" | "week" | "month";
    /** LB-36: traslado entre habitaciones (solo en la vista de línea de tiempo). */
    movable?: boolean;
    isDragging?: boolean;
    onDragStartMove?: (res: CalendarReservation) => void;
    onDragEndMove?: () => void;
    onMoveClick?: (res: CalendarReservation) => void;
    /** PANEL-57A: nombre de la habitación asignada, para el tooltip. */
    roomLabel?: string;
};

// Modern SaaS Color Palette for Statuses
const STATUS_STYLES: Record<string, string> = {
    pending: "bg-amber-100 border-l-4 border-amber-400 text-amber-900 hover:bg-amber-200",
    confirmed: "bg-emerald-100 border-l-4 border-emerald-500 text-emerald-900 hover:bg-emerald-200",
    checked_in: "bg-blue-100 border-l-4 border-blue-500 text-blue-900 hover:bg-blue-200",
    checked_out: "bg-slate-100 border-l-4 border-slate-400 text-slate-700 hover:bg-slate-200",
    blocked: "bg-red-100 border-l-4 border-red-500 text-red-900 hover:bg-red-200",
    rechazada: "bg-rose-50 border-l-4 border-rose-300 text-rose-400 opacity-70 line-through",
    cancelled: "bg-gray-50 border-gray-400 text-gray-400 opacity-60 line-through border-l-2",
};

export default function ReservationBlock({ reservation, style, onClick, viewMode, movable, isDragging, onDragStartMove, onDragEndMove, onMoveClick, roomLabel }: Props) {
    const [hover, setHover] = useState(false);
    const [tipVisible, setTipVisible] = useState(false);
    const [tooltipPos, setTooltipPos] = useState({ top: 0, left: 0 });
    const blockRef = useRef<HTMLDivElement>(null);
    const tipRef = useRef<HTMLDivElement>(null);
    const tipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    /** Cancela la aparición pendiente y oculta el tooltip (el arrastre y la pulsación siempre tienen prioridad). */
    const cancelTip = useCallback(() => {
        if (tipTimer.current) { clearTimeout(tipTimer.current); tipTimer.current = null; }
        setTipVisible(false);
    }, []);
    useEffect(() => () => { if (tipTimer.current) clearTimeout(tipTimer.current); }, []);
    useEffect(() => { if (isDragging) cancelTip(); }, [isDragging, cancelTip]);

    // Sin selección accidental de texto al pulsar o arrastrar sobre una reserva. Se hace con `selectstart` y NO con
    // `user-select: none`: esa propiedad en el bloque arrastrable impide que Chrome entregue el `drop` (PANEL-57B).
    useEffect(() => {
        const el = blockRef.current;
        if (!el) return;
        const evitar = (e: Event) => e.preventDefault();
        el.addEventListener("selectstart", evitar);
        return () => el.removeEventListener("selectstart", evitar);
    }, []);

    // Posición: debajo del bloque (sin cubrirlo ni a su control de traslado); si no cabe, encima. Siempre dentro de la ventana.
    useLayoutEffect(() => {
        if (!tipVisible || !blockRef.current || !tipRef.current) return;
        const r = blockRef.current.getBoundingClientRect();
        const t = tipRef.current.getBoundingClientRect();
        const GAP = 6, M = 8;
        let top = r.bottom + GAP;
        if (top + t.height > window.innerHeight - M) top = Math.max(M, r.top - t.height - GAP);
        let left = Math.min(Math.max(M, r.left + 12), Math.max(M, window.innerWidth - t.width - M));
        setTooltipPos((p) => (p.top === top && p.left === left ? p : { top, left }));
    }, [tipVisible]);
    const baseClasses = STATUS_STYLES[reservation.status] || "bg-gray-100 text-gray-700 border-l-4 border-gray-400";
    const overlapsWith = reservation.overlaps_with ?? [];

    const handleMouseEnter = (e: React.MouseEvent) => {
        setHover(true);
        // Solo con el botón suelto y sin arrastre en curso; el tooltip aparece tras un hover estable.
        if (e.buttons !== 0 || isDragging) return;
        if (tipTimer.current) clearTimeout(tipTimer.current);
        tipTimer.current = setTimeout(() => { tipTimer.current = null; setTipVisible(true); }, TOOLTIP_DELAY_MS);
    };

    // Detect "Day View" via mode or width
    const isWide = viewMode === "day" || (style?.width && parseInt(String(style.width)) > 200);

    const checkInDate = reservation.check_in;
    const checkOutDate = reservation.check_out;


    return (
        <div
            ref={blockRef}
            draggable={movable ? true : undefined}
            onDragStart={movable ? (e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(reservation.id));
                cancelTip();
                setHover(false);
                onDragStartMove?.(reservation);
            } : undefined}
            onDragEnd={movable ? () => onDragEndMove?.() : undefined}
            onMouseDown={cancelTip}
            className={`group ${movable ? "cursor-grab active:cursor-grabbing" : ""} ${isDragging ? "opacity-50" : ""} ${style?.position === 'relative' ? 'relative w-full mb-1 min-h-[24px]' : 'absolute top-1 bottom-1'} rounded-r-md shadow-sm text-xs font-medium cursor-pointer transition-all duration-200 px-2 flex flex-col justify-center gap-0.5 z-10 overflow-hidden ${baseClasses} ${hover ? "z-30 shadow-lg -translate-y-0.5" : ""} ${overlapsWith.length > 0 ? "ring-2 ring-inset ring-red-500" : ""}`}
            style={style || { position: 'relative', width: '100%', height: '100%' }}
            onClick={(e) => {
                e.stopPropagation();
                cancelTip();
                setHover(false);
                onClick(reservation);
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={() => { setHover(false); cancelTip(); }}
        >
            {/* --- SOLAPADA: etiqueta pequeña (no cambia el orden ni apila las barras) --- */}
            {overlapsWith.length > 0 && (
                <span
                    className="absolute top-0 right-0 z-20 rounded-bl bg-red-600 px-1 text-[8px] font-bold leading-tight text-white"
                    title={`Se solapa con: ${overlapsWith.join(", ")}`}
                >
                    Solapada
                </span>
            )}

            {/* --- TRASLADO (alternativa al arrastre: botón, visible siempre en pantallas táctiles) --- */}
            {movable && onMoveClick && (
                <button
                    type="button"
                    aria-label={`Trasladar reserva de ${reservation.guest_name} a otra habitación`}
                    title="Trasladar a otra habitación"
                    data-testid="move-reservation-btn"
                    className="absolute bottom-0.5 left-0.5 z-20 flex h-6 w-6 items-center justify-center rounded bg-white/80 text-slate-700 shadow-sm border border-black/10 opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-white"
                    draggable={false}
                    onClick={(e) => { e.stopPropagation(); cancelTip(); setHover(false); onMoveClick(reservation); }}
                >
                    <ArrowRightLeft size={12} />
                </button>
            )}

            {/* --- CONTENT RENDER --- */}
            {isWide ? (
                // DAY VIEW LAYOUT (Rich Card)
                <div className="flex items-center justify-between h-full px-2">
                    <div className="flex items-center gap-3">
                        <div className="flex flex-col min-w-[120px]">
                            <span className="font-bold text-sm leading-none">{reservation.guest_name}</span>
                            {reservation.company_name && (
                                <span className="text-xs opacity-80 flex items-center gap-1 mt-1">
                                    <Building2 size={10} /> {reservation.company_name}
                                </span>
                            )}
                        </div>
                        <div className="h-6 w-px bg-current opacity-20 mx-2 hidden md:block"></div>
                        <div className="hidden md:flex flex-col text-[10px] opacity-80">
                            <span className="flex items-center gap-1"><User size={10} /> {reservation.adults + (reservation.children || 0)} Pax</span>
                            <span className="flex items-center gap-1"><Clock size={10} /> {checkInDate} ➝ {checkOutDate}</span>
                        </div>
                    </div>

                    <div className="flex items-center gap-4">
                        <div className="text-right hidden sm:block">
                            <span className="block font-bold text-sm">{formatCurrencyCLP(reservation.total_price)}</span>
                            <span className="block text-[9px] uppercase opacity-70">{reservation.invoice_status === 'invoiced' ? 'Facturado' : 'Pendiente'}</span>
                        </div>
                        <span className="px-2 py-1 rounded-full bg-white/50 text-[10px] font-bold uppercase border border-black/5">
                            {reservationStatusLabel(reservation.status)}
                        </span>
                    </div>
                </div>
            ) : (
                // WEEK/MONTH VIEW LAYOUT (Compact)
                <div className="flex flex-col h-full justify-center px-1">
                    <div className="font-bold truncate leading-tight flex items-center gap-1 text-[10px] md:text-xs">
                        {reservation.guest_name || "Sin huésped"}
                    </div>

                    <div className="text-[9px] md:text-[10px] text-gray-700/80 dark:text-gray-200/80 truncate flex items-center gap-0.5">
                        {reservation.company_name_snapshot
                            || reservation.company_name
                            || (reservation.company_id ? "Empresa" : "Particular")}
                    </div>

                    {/* Companion Indicator */}
                    {(() => {
                        const count = Array.isArray(reservation.companions_json) ? reservation.companions_json.length : 0;
                        if (count > 0) {
                            return (
                                <div className="text-[8px] md:text-[9px] text-blue-600 font-bold flex items-center gap-0.5 mt-0.5">
                                    <User size={8} /> +{count}
                                </div>
                            );
                        }
                        return null;
                    })()}

                    {/* Price - hidden on very small blocks/mobile if needed, or kept absolute */}
                    {(style?.width && parseInt(String(style.width)) > 50) && (
                        <div className="absolute bottom-0.5 right-1 text-[8px] font-bold opacity-60 hidden sm:block">
                            {formatCurrencyCLP(reservation.total_price).replace("$", "")}
                        </div>
                    )}
                </div>
            )}

            {/* --- TOOLTIP (compacto; portal fuera del bloque; no intercepta el puntero) --- */}
            {tipVisible && !isDragging && typeof document !== "undefined" && createPortal(
                (() => {
                    const f = reservationTooltipFacts(reservation, roomLabel);
                    return (
                        <div
                            ref={tipRef}
                            data-testid="reservation-tooltip"
                            role="tooltip"
                            aria-hidden="true"
                            className="fixed z-[1000] w-[280px] max-w-[300px] select-none rounded-lg border border-gray-200 bg-white p-3 text-left shadow-xl pointer-events-none"
                            style={{ top: tooltipPos.top + "px", left: tooltipPos.left + "px" }}
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="break-words [overflow-wrap:anywhere] text-sm font-bold leading-tight text-gray-900" data-testid="tooltip-huesped">{f.guest}</div>
                                    {f.code && <div className="font-mono text-[11px] text-gray-500" data-testid="tooltip-codigo">Código: {f.code}</div>}
                                </div>
                                <span className="shrink-0 rounded border bg-gray-100 px-1.5 py-0.5 text-[10px] font-bold text-gray-600" data-testid="tooltip-estado">{f.status}</span>
                            </div>
                            <dl className="mt-2 space-y-0.5 text-xs text-gray-700">
                                {f.company && <div className="flex gap-1" data-testid="tooltip-empresa"><dt className="text-gray-400">Empresa</dt><dd className="truncate font-medium text-gray-900">{f.company}</dd></div>}
                                {f.room && <div className="flex gap-1" data-testid="tooltip-habitacion"><dt className="text-gray-400">Habitación</dt><dd className="truncate font-medium text-gray-900">{f.room}</dd></div>}
                                <div className="flex gap-1"><dt className="text-gray-400">Entrada</dt><dd className="font-medium text-gray-900">{f.checkIn}</dd><dt className="ml-1 text-gray-400">Salida</dt><dd className="font-medium text-gray-900">{f.checkOut}</dd></div>
                                <div className="flex gap-1"><dt className="text-gray-400">Huéspedes</dt><dd className="font-medium text-gray-900">{f.guests}</dd></div>
                            </dl>
                            {/* LB-CAL-03: recuperado del tooltip de e513b41, solo nombres registrados. */}
                            <div className="mt-2 border-t pt-1.5 text-xs" data-testid="tooltip-acompanantes">
                                <div className="mb-1 font-semibold text-gray-500">Acompañantes</div>
                                {f.companionNames.length > 0 ? (
                                    <ul className="space-y-0.5 text-gray-900">
                                        {f.companionNames.map((name, index) => (
                                            <li key={index} className="break-words [overflow-wrap:anywhere]">{name}</li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="text-gray-500">Sin nombres de acompañantes registrados</p>
                                )}
                                {f.unnamedCompanions > 0 && (
                                    <p className="mt-1 text-gray-500">{f.unnamedCompanions} {f.unnamedCompanions === 1 ? "acompañante sin nombre registrado" : "acompañantes sin nombre registrado"}</p>
                                )}
                            </div>
                            <div className="mt-2 border-t pt-1.5 text-right text-sm font-bold text-blue-600" data-testid="tooltip-importe">{f.amount}</div>
                        </div>
                    );
                })(),
                document.body
            )}
        </div>
    );
}

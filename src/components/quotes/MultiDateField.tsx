"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, X } from "lucide-react";
import { formatDateDMY } from "@/lib/quotes/calc";
import {
    MAX_FREE_DATES, addBlock, blockDates, makeIso, monthGrid, monthTitle, normalizeFreeDates, parseIso, removeBlock, shiftMonth, todayIso, toggleFreeDate,
} from "@/lib/quotes/dateShortcuts";

const WEEKDAYS = ["LUN", "MAR", "MIÉ", "JUE", "VIE", "SÁB", "DOM"];

/**
 * Selector de fechas libres (noches sueltas y bloques, de uno o varios meses).
 *  - Clic en un día: lo agrega o lo quita.
 *  - Shift + clic: agrega el bloque entre el último día tocado y el actual.
 *  - «Agregar bloque»: fecha inicial y final (campos de fecha nativos, cómodos en pantallas táctiles).
 *  - Cambiar de mes o de año nunca modifica la selección.
 * Cada fecha es una noche (la fecha de llegada). El valor es siempre una lista ISO ordenada y sin duplicados.
 */
export default function MultiDateField({ dates, onChange }: { dates: string[]; onChange: (dates: string[]) => void }) {
    const selected = new Set(dates);
    const [view, setView] = useState(() => {
        const p = parseIso([...dates].sort()[0]) ?? parseIso(todayIso())!;
        return { y: p.y, m: p.m };
    });
    const [two, setTwo] = useState(true);
    const [anchor, setAnchor] = useState("");
    const [blockFrom, setBlockFrom] = useState("");
    const [blockTo, setBlockTo] = useState("");
    const [msg, setMsg] = useState("");
    const lastDates = useRef(dates);

    // 1 mes en pantallas de menos de 640 px
    useEffect(() => {
        const mq = window.matchMedia("(min-width: 640px)");
        const apply = () => setTwo(mq.matches);
        apply();
        mq.addEventListener("change", apply);
        return () => mq.removeEventListener("change", apply);
    }, []);

    // Si la selección se vacía desde fuera (p. ej. al cambiar de modalidad), se olvida el ancla del Shift+clic.
    useEffect(() => { if (dates.length === 0 && lastDates.current.length > 0) setAnchor(""); lastDates.current = dates; }, [dates]);

    const apply = (next: string[] | null, what: string) => {
        if (next === null) { setMsg(`${what} Una línea admite como máximo ${MAX_FREE_DATES} noches.`); return; }
        setMsg("");
        onChange(next);
    };

    const clickDay = (iso: string, shift: boolean) => {
        if (shift && anchor) apply(addBlock(dates, anchor, iso), "No se pudo agregar el bloque.");
        else {
            const next = toggleFreeDate(dates, iso);
            if (!selected.has(iso) && next.length === dates.length) { setMsg(`Una línea admite como máximo ${MAX_FREE_DATES} noches.`); return; }
            setMsg(""); onChange(next);
        }
        setAnchor(iso);
    };

    const blockValid = !!parseIso(blockFrom) && !!parseIso(blockTo);
    const blockCount = blockValid ? blockDates(blockFrom, blockTo).length : 0;
    const addBlockClick = () => {
        if (!blockValid) return setMsg("Elige la fecha inicial y la final del bloque.");
        apply(addBlock(dates, blockFrom, blockTo), "No se pudo agregar el bloque.");
    };
    const removeBlockClick = () => {
        if (!blockValid) return setMsg("Elige la fecha inicial y la final del bloque.");
        apply(removeBlock(dates, blockFrom, blockTo), "No se pudo quitar el bloque.");
    };

    const months = two ? [view, shiftMonth(view.y, view.m, 1)] : [view];
    const sorted = normalizeFreeDates(dates);
    const nav = "p-1 rounded hover:bg-slate-100";

    return (
        <div className="space-y-3 rounded-md border border-slate-200 p-3">
            <div className="flex flex-col sm:flex-row gap-3 sm:gap-0 select-none">
                {months.map((mo, idx) => (
                    <div key={`${mo.y}-${mo.m}`} className={`w-full sm:w-64 ${idx > 0 ? "sm:border-l sm:border-slate-200 sm:pl-3" : "sm:pr-3"}`}>
                        <div className="flex items-center justify-between mb-2 h-7">
                            {idx === 0 ? (
                                <span className="flex">
                                    <button type="button" onClick={() => setView(shiftMonth(view.y, view.m, -12))} className={nav} aria-label="Año anterior"><ChevronsLeft size={16} /></button>
                                    <button type="button" onClick={() => setView(shiftMonth(view.y, view.m, -1))} className={nav} aria-label="Mes anterior"><ChevronLeft size={16} /></button>
                                </span>
                            ) : <span className="w-6" />}
                            <span className="text-sm font-bold text-slate-700">{monthTitle(mo.y, mo.m)}</span>
                            {idx === months.length - 1 ? (
                                <span className="flex">
                                    <button type="button" onClick={() => setView(shiftMonth(view.y, view.m, 1))} className={nav} aria-label="Mes siguiente"><ChevronRight size={16} /></button>
                                    <button type="button" onClick={() => setView(shiftMonth(view.y, view.m, 12))} className={nav} aria-label="Año siguiente"><ChevronsRight size={16} /></button>
                                </span>
                            ) : <span className="w-6" />}
                        </div>
                        <div className="grid grid-cols-7 text-center text-[10px] font-medium text-slate-400 mb-1">{WEEKDAYS.map((d) => <span key={d}>{d}</span>)}</div>
                        <div className="grid grid-cols-7 text-center text-sm gap-y-0.5">
                            {monthGrid(mo.y, mo.m).map((d, i) => {
                                if (!d) return <span key={i} />;
                                const v = makeIso(mo.y, mo.m, d);
                                const on = selected.has(v);
                                return (
                                    <button key={i} type="button" aria-pressed={on} onClick={(e) => clickDay(v, e.shiftKey)}
                                        className={`h-9 sm:h-8 rounded-md ${on ? "bg-emerald-700 text-white font-semibold" : v === anchor ? "ring-1 ring-emerald-500 text-slate-700" : "text-slate-700 hover:bg-slate-100"}`}>{d}</button>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>

            <div className="flex flex-wrap items-end gap-2 text-xs">
                <div><label className="text-slate-500">Bloque desde</label>
                    <input type="date" value={blockFrom} onChange={(e) => { setBlockFrom(e.target.value); if (!blockTo) setBlockTo(e.target.value); }} className="block px-2 py-1.5 border border-slate-300 rounded-md text-sm" /></div>
                <div><label className="text-slate-500">hasta</label>
                    <input type="date" value={blockTo} min={blockFrom || undefined} onChange={(e) => setBlockTo(e.target.value)} className="block px-2 py-1.5 border border-slate-300 rounded-md text-sm" /></div>
                <button type="button" onClick={addBlockClick} className="px-3 py-1.5 rounded-md border border-emerald-600 text-emerald-700 hover:bg-emerald-50 text-sm">Agregar bloque{blockCount > 0 ? ` (${blockCount})` : ""}</button>
                <button type="button" onClick={removeBlockClick} className="px-3 py-1.5 rounded-md border border-slate-300 text-slate-600 hover:bg-slate-50 text-sm">Quitar bloque</button>
            </div>
            <p className="text-xs text-slate-400">Toca un día para agregarlo o quitarlo. Con Shift + clic agregas el bloque desde el último día tocado.</p>
            {msg && <div className="text-xs text-red-600">{msg}</div>}

            <div>
                <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700">{sorted.length} {sorted.length === 1 ? "noche seleccionada" : "noches seleccionadas"}</span>
                    {sorted.length > 0 && <button type="button" onClick={() => { setMsg(""); setAnchor(""); onChange([]); }} className="text-emerald-700 hover:underline">Limpiar selección</button>}
                </div>
                {sorted.length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                        {sorted.map((d) => (
                            <li key={d} className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 pl-2 pr-1 py-0.5 text-xs text-emerald-900">
                                {formatDateDMY(d)}
                                <button type="button" onClick={() => onChange(sorted.filter((x) => x !== d))} className="rounded-full p-0.5 hover:bg-emerald-200" aria-label={`Quitar ${formatDateDMY(d)}`}><X size={11} /></button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

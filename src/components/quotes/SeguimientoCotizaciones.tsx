"use client";

// LB-COT-02 — Seguimiento comercial: estado comercial y de conversión, envío (fecha, destinatario, id del proveedor), respuesta
// (fecha y origen), motivo de rechazo, conflictos, reservas vinculadas e historial. Recibe filas ya construidas por trackingModel.
import { useMemo, useState } from "react";
import TrackingDetail from "@/components/quotes/TrackingDetail";
import { STATUS_STYLE } from "@/components/quotes/statusStyle";
import { QUOTE_STATUSES } from "@/lib/quotes/calc";
import { CONVERSION_LABELS, type ConversionStatus } from "@/lib/quotes/stateMachine";
import { CONV_STYLE } from "@/components/quotes/listModel";
import type { TrackedQuote } from "@/lib/quotes/trackingModel";

const money = (n: number) => "$" + n.toLocaleString("es-CL");
const day = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? iso + "T00:00:00" : iso).toLocaleDateString("es-CL", { day: "2-digit", month: "short", timeZone: iso.length === 10 ? undefined : "America/Santiago" }) : "—");

export default function SeguimientoCotizaciones({ rows, onAssign }: { rows: TrackedQuote[]; onAssign?: (q: TrackedQuote) => void }) {
    const [status, setStatus] = useState("");
    const [conv, setConv] = useState("");
    const [company, setCompany] = useState("");
    const [openId, setOpenId] = useState<number | null>(null);
    const shown = useMemo(() => rows.filter((q) => (!status || q.status === status) && (!conv || q.conversion === conv) && (!company.trim() || q.company_name.toLowerCase().includes(company.trim().toLowerCase()))), [rows, status, conv, company]);
    const open = rows.find((q) => q.id === openId) ?? null;
    const attention = rows.filter((q) => q.status === "aceptada" && !q.legacy_accepted && (q.conversion === "pendiente_asignacion" || q.conversion === "conflicto_disponibilidad")).length;

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold text-slate-800">Seguimiento comercial</h1>
                    <p className="text-sm text-slate-500">{attention} cotización(es) aceptada(s) esperan asignación de reservas.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <select value={status} onChange={(e) => setStatus(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-md text-sm" aria-label="Estado comercial">
                        <option value="">Estado comercial: todos</option>{QUOTE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <select value={conv} onChange={(e) => setConv(e.target.value)} className="px-2 py-2 border border-slate-300 rounded-md text-sm" aria-label="Estado de conversión">
                        <option value="">Conversión: todas</option>{(Object.keys(CONVERSION_LABELS) as ConversionStatus[]).map((c) => <option key={c} value={c}>{CONVERSION_LABELS[c]}</option>)}
                    </select>
                    <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Buscar empresa" className="px-2 py-2 border border-slate-300 rounded-md text-sm" aria-label="Empresa" />
                </div>
            </div>

            <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
                <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">N°</th><th className="p-3">Empresa</th><th className="p-3 text-right">Total c/ IVA</th><th className="p-3">Comercial</th><th className="p-3">Conversión</th><th className="p-3">Último envío</th><th className="p-3">Respuesta</th><th className="p-3">Reservas</th></tr></thead>
                    <tbody>
                        {shown.map((q) => (
                            <tr key={q.id} onClick={() => setOpenId(q.id)} className={`border-t border-slate-100 hover:bg-slate-50 cursor-pointer ${openId === q.id ? "bg-slate-50" : ""}`}>
                                <td className="p-3 font-medium">{q.code}</td>
                                <td className="p-3">{q.company_name}</td>
                                <td className="p-3 text-right">{money(q.total)}</td>
                                <td className="p-3"><span className={`text-xs rounded-full px-2 py-1 ${STATUS_STYLE[q.status]}`}>{q.status}</span>{q.stored_status === "enviada" && q.status === "vencida" && <div className="text-[11px] text-slate-400">vigencia superada</div>}</td>
                                <td className="p-3"><span className={`text-xs rounded-full px-2 py-1 ${CONV_STYLE[q.conversion]}`}>{q.conversion_label}</span></td>
                                <td className="p-3">{day(q.send?.last_sent_at)}{q.send && <div className="text-[11px] text-slate-400 truncate max-w-[140px]">{q.send.to}</div>}</td>
                                <td className="p-3">{day(q.response?.at)}{q.response && <div className="text-xs text-slate-400">{q.response.origin_label}</div>}</td>
                                <td className="p-3">{q.reservations.length ? `${q.reservations.length} vinculadas` : "—"}</td>
                            </tr>
                        ))}
                        {shown.length === 0 && <tr><td colSpan={8} className="p-8 text-center text-slate-400">Sin resultados.</td></tr>}
                    </tbody>
                </table>
            </div>

            {open && <TrackingDetail open={open} onAssign={onAssign} onClose={() => setOpenId(null)} />}
        </div>
    );
}

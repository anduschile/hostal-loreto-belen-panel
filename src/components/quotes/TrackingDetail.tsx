"use client";

// LB-COT-02 — Detalle de seguimiento de UNA cotización: envío, respuesta, historial y conversión a reservas.
// Se usa en el detalle real de /panel/cotizaciones/[id] y en la pantalla de diseño con datos ficticios.
import { Link2, Lock, TriangleAlert, Wand2 } from "lucide-react";
import { CONV_STYLE } from "@/components/quotes/listModel";
import type { TrackedQuote } from "@/lib/quotes/trackingModel";

const money = (n: number) => "$" + n.toLocaleString("es-CL");
const day = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? iso + "T00:00:00" : iso).toLocaleDateString("es-CL", { day: "2-digit", month: "short", timeZone: iso.length === 10 ? undefined : "America/Santiago" }) : "—");

export default function TrackingDetail({ open, assignHref, onAssign, onClose }: { open: TrackedQuote; assignHref?: string | null; onAssign?: (q: TrackedQuote) => void; onClose?: () => void }) {
    return (
        <section className="bg-white rounded-lg border border-slate-200 p-5 space-y-4" id="seguimiento" aria-label={`Detalle ${open.code}`}>
                    {onClose && <div className="flex justify-between gap-3"><h2 className="text-lg font-semibold text-slate-800">{open.code} · {open.company_name}</h2><button onClick={onClose} className="text-sm text-slate-500 underline">Cerrar</button></div>}
                    <div className="grid md:grid-cols-2 gap-6">
                        <div className="space-y-4">
                            <div>
                                <h3 className="font-medium text-slate-700 mb-1">Envío</h3>
                                {open.send ? (
                                    <dl className="text-sm text-slate-700 space-y-1">
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Primer envío</dt><dd>{day(open.send.first_sent_at)}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Último envío</dt><dd>{day(open.send.last_sent_at)}{open.send.resends > 0 && ` · ${open.send.resends} reenvío(s)`}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Destinatario</dt><dd className="break-all">{open.send.to ?? "—"}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Id del proveedor</dt><dd className="font-mono text-xs break-all">{open.send.provider_message_id ?? "—"}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Entrega</dt><dd><span className="text-xs rounded-full px-2 py-1 bg-slate-100 text-slate-700">{open.send.delivery_label}</span></dd></div>
                                    </dl>
                                ) : <p className="text-sm text-slate-400">Aún no se ha enviado.</p>}
                            </div>
                            <div>
                                <h3 className="font-medium text-slate-700 mb-1">Respuesta</h3>
                                {open.response ? (
                                    <dl className="text-sm text-slate-700 space-y-1">
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Decisión</dt><dd className="capitalize">{open.response.decision}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Fecha</dt><dd>{day(open.response.at)}</dd></div>
                                        <div className="flex gap-2"><dt className="w-36 text-slate-500">Origen</dt><dd>{open.response.origin_label}</dd></div>
                                        {open.response.reason && <div className="flex gap-2"><dt className="w-36 text-slate-500">Motivo de rechazo</dt><dd>{open.response.reason}</dd></div>}
                                    </dl>
                                ) : <p className="text-sm text-slate-400">{open.status === "vencida" ? "Venció sin respuesta." : "Sin respuesta todavía."}</p>}
                            </div>
                            <div>
                                <h3 className="font-medium text-slate-700 mb-2">Historial</h3>
                                {open.events.length === 0 ? <p className="text-sm text-slate-400">Sin eventos: borrador.</p> : (
                                    <ol className="border-l border-slate-200 ml-2 space-y-3">
                                        {open.events.map((e, i) => (
                                            <li key={i} className="pl-4 relative text-sm"><span className="absolute -left-1.5 top-1.5 h-3 w-3 rounded-full bg-emerald-600" />
                                                <p className="text-slate-800">{e.label}</p><p className="text-xs text-slate-400">{day(e.at)} · {e.actor}</p></li>
                                        ))}
                                    </ol>
                                )}
                            </div>
                        </div>
                        <div className="space-y-3">
                            <h3 className="font-medium text-slate-700">Conversión a reservas</h3>
                            <p className="text-sm text-slate-600">Estado: <span className={`text-xs rounded-full px-2 py-1 ${CONV_STYLE[open.conversion]}`}>{open.conversion_label}</span></p>
                            {open.conflicts.length > 0 && (
                                <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-3 flex gap-2"><TriangleAlert size={16} className="mt-0.5 shrink-0" />
                                    <div>Sin disponibilidad en {open.conflicts.map((c) => c.key).join(", ")}. No se creó ninguna reserva; el cliente aún NO tiene reserva confirmada.</div></div>
                            )}
                            {open.reservations.length > 0 ? (
                                <ul className="text-sm text-slate-700 space-y-1">
                                    {open.reservations.map((r) => <li key={r.id} className="flex items-center gap-2"><Link2 size={14} /> <strong>{r.code}</strong> · hab. {r.room} · {day(r.check_in)}–{day(r.check_out)} · {money(r.total_price)} · {r.status}</li>)}
                                </ul>
                            ) : <p className="text-sm text-slate-400">Sin reservas vinculadas.</p>}
                            {open.legacy_accepted && <p className="text-sm text-slate-500 flex items-center gap-2"><Lock size={14} /> Aceptada antes del nuevo flujo: no genera reservas retroactivas.</p>}
                            {open.status === "aceptada" && !open.legacy_accepted && (open.conversion === "pendiente_asignacion" || open.conversion === "conflicto_disponibilidad") && (
                                assignHref ? <a href={assignHref} className="px-4 py-2 rounded-md text-sm font-medium inline-flex items-center gap-2 bg-emerald-700 text-white hover:bg-emerald-800"><Wand2 size={16} /> Asignar y generar reservas</a>
                                : <button onClick={() => onAssign?.(open)} disabled={!onAssign} className="px-4 py-2 rounded-md text-sm font-medium inline-flex items-center gap-2 bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-40"><Wand2 size={16} /> Asignar y generar reservas</button>
                            )}
                        </div>
                    </div>
                </section>
    );
}

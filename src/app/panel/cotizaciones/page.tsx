"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Plus, Loader2, Settings, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import QuoteForm, { type FormCompany, type FormSettings } from "@/components/quotes/QuoteForm";
import { DEFAULT_CONDITIONS, DEFAULT_VALIDITY_DAYS, emptyRates, formatQuoteCode, formatListDate, formatDateDMY, type RateTable } from "@/lib/quotes/calc";
import type { QuoteRow } from "@/lib/quotes/service";
import { STATUS_STYLE } from "@/components/quotes/statusStyle";
import { MANUAL_STATUS_TARGETS, effectiveStatus, CONVERSION_LABELS, type ConversionStatus } from "@/lib/quotes/stateMachine";
import { QUOTE_STATUSES } from "@/lib/quotes/calc";
import { CONV_STYLE, filterQuotes, quoteActions, type Summary } from "@/components/quotes/listModel";

const money = (n: number) => "$" + n.toLocaleString("es-CL");

type FormState = { mode: "create" | "edit"; quote: QuoteRow | null } | null;

function CotizacionesInner() {
    const { role } = useAuth();
    const router = useRouter();
    const params = useSearchParams();
    const [quotes, setQuotes] = useState<QuoteRow[]>([]);
    const [companies, setCompanies] = useState<FormCompany[]>([]);
    const [rates, setRates] = useState<RateTable>(emptyRates());
    const [settings, setSettings] = useState<FormSettings>({ validity_days: DEFAULT_VALIDITY_DAYS, validity_provisional: true, default_conditions: DEFAULT_CONDITIONS });
    const [loading, setLoading] = useState(true);
    const [ready, setReady] = useState(false);
    const [form, setForm] = useState<FormState>(null);
    const [meta, setMeta] = useState<{ total: number; truncated: boolean; counts: Record<number, number>; conversion: boolean; acceptance: boolean }>({ total: 0, truncated: false, counts: {}, conversion: false, acceptance: false });
    const [summary, setSummary] = useState<Summary | null>(null);
    const [fStatus, setFStatus] = useState("");
    const [fConv, setFConv] = useState("");
    const [fCompany, setFCompany] = useState("");

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const [q, c, ctx, sm] = await Promise.all([fetch("/api/quotes"), fetch("/api/companies"), fetch("/api/quotes/context"), fetch("/api/quotes/summary")]);
            const [qj, cj, xj, sj] = await Promise.all([q.json(), c.json(), ctx.json(), sm.json().catch(() => null)]);
            if (qj.ok) {
                setQuotes(qj.data);
                setMeta({ total: qj.total ?? qj.data.length, truncated: !!qj.truncated, counts: qj.reservation_counts ?? {}, conversion: !!qj.flags?.conversion, acceptance: !!qj.flags?.acceptance });
            }
            if (sj?.ok) setSummary(sj.data);
            if (Array.isArray(cj)) setCompanies(cj);
            if (xj.ok) { setRates(xj.data.rates); setSettings(xj.data.settings); }
        } catch {
            toast.error("Error al cargar cotizaciones");
        } finally {
            setLoading(false);
            setReady(true);
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    // ?editar=ID  /  ?duplicar=ID  (vienen desde la vista de detalle)
    const editarId = params.get("editar");
    const duplicarId = params.get("duplicar");
    useEffect(() => {
        if (!ready || (!editarId && !duplicarId)) return;
        const id = Number(editarId ?? duplicarId);
        (async () => {
            const r = await (await fetch(`/api/quotes/${id}`)).json();
            if (!r.ok) { toast.error(r.error || "No se pudo abrir la cotización"); router.replace("/panel/cotizaciones"); return; }
            if (editarId && r.data.status !== "borrador") {
                toast.error("Solo se pueden editar cotizaciones en borrador."); router.replace("/panel/cotizaciones"); return;
            }
            setForm({ mode: editarId ? "edit" : "create", quote: r.data });
        })();
    }, [ready, editarId, duplicarId, router]);

    const shown = filterQuotes(quotes, { status: fStatus, conversion: fConv, company: fCompany });
    const closeForm = () => { setForm(null); if (editarId || duplicarId) router.replace("/panel/cotizaciones"); };

    const changeStatus = async (id: number, status: string) => {
        if (!window.confirm(`¿Registrar esta cotización como «${status}»? Quedará anotado como decisión manual de recepción y no se puede deshacer.`)) return;
        const res = await (await fetch(`/api/quotes/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) })).json();
        if (!res.ok) return toast.error(res.error);
        await load(); // recarga: la aceptación puede cambiar también la conversión y los indicadores
    };

    return (
        <div className="p-6 max-w-7xl mx-auto space-y-6">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-bold text-slate-800">Cotizaciones</h1>
                <div className="flex gap-2">
                    {role === "superadmin" && (
                        <Link href="/panel/cotizaciones/tarifas" className="px-3 py-2 border border-slate-300 rounded-md text-sm text-slate-600 hover:bg-slate-50 inline-flex items-center gap-2"><Settings size={16} /> Tarifas</Link>
                    )}
                    <button onClick={() => setForm({ mode: "create", quote: null })} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-sm font-medium inline-flex items-center gap-2"><Plus size={16} /> Nueva cotización</button>
                </div>
            </div>

            {summary && (
                <section aria-label="Indicadores" className="space-y-2">
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                        {[
                            ["Creadas", summary.period_counts.creadas, "text-slate-800"],
                            ["Enviadas vigentes", summary.period_counts.enviadas_vigentes, "text-blue-700"],
                            ["Aceptadas", summary.period_counts.aceptadas, "text-emerald-700"],
                            ["Rechazadas", summary.period_counts.rechazadas, "text-red-700"],
                            ["Vencidas", summary.period_counts.vencidas, "text-amber-700"],
                        ].map(([label, n, cls]) => (
                            <div key={label as string} className="bg-white rounded-lg border border-slate-200 p-3"><p className="text-xs text-slate-500">{label}</p><p className={`text-2xl font-semibold ${cls}`}>{n}</p></div>
                        ))}
                    </div>
                    <p className="text-xs text-slate-500">Período: últimos {summary.period.days} días según {summary.period.basis} (desde el {formatDateDMY(summary.period.since.slice(0, 10))}). Conteos calculados sobre todas las cotizaciones del período, no sobre la tabla de abajo.</p>
                    {summary.attention && (
                        <div className="grid sm:grid-cols-2 gap-3">
                            <button onClick={() => { setFStatus("aceptada"); setFConv("pendiente_asignacion"); }} className="text-left bg-amber-50 border border-amber-200 rounded-lg p-3 hover:bg-amber-100">
                                <p className="text-xs text-amber-800">Aceptadas pendientes de asignación</p><p className="text-2xl font-semibold text-amber-900">{summary.attention.pendientes_asignacion}</p></button>
                            <button onClick={() => { setFStatus("aceptada"); setFConv("conflicto_disponibilidad"); }} className="text-left bg-red-50 border border-red-200 rounded-lg p-3 hover:bg-red-100">
                                <p className="text-xs text-red-800">Conflictos de disponibilidad</p><p className="text-2xl font-semibold text-red-900">{summary.attention.conflictos}</p></button>
                            <p className="sm:col-span-2 text-xs text-slate-500">Estos dos indicadores no dependen del período: {summary.attention.scope}.</p>
                        </div>
                    )}
                </section>
            )}

            <div className="flex flex-wrap gap-2 items-center">
                <input value={fCompany} onChange={(e) => setFCompany(e.target.value)} placeholder="Buscar empresa" aria-label="Empresa" className="px-2 py-2 border border-slate-300 rounded-md text-sm" />
                <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="Estado comercial" className="px-2 py-2 border border-slate-300 rounded-md text-sm">
                    <option value="">Estado comercial: todos</option>{QUOTE_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                </select>
                {meta.acceptance || meta.conversion ? (
                    <select value={fConv} onChange={(e) => setFConv(e.target.value)} aria-label="Estado de conversión" className="px-2 py-2 border border-slate-300 rounded-md text-sm">
                        <option value="">Conversión: todas</option>{(Object.keys(CONVERSION_LABELS) as ConversionStatus[]).map((c) => <option key={c} value={c}>{CONVERSION_LABELS[c]}</option>)}
                    </select>
                ) : null}
                {(fStatus || fConv || fCompany) && <button onClick={() => { setFStatus(""); setFConv(""); setFCompany(""); }} className="text-sm text-slate-500 underline">Limpiar filtros</button>}
            </div>
            {meta.truncated && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 flex gap-2"><TriangleAlert size={14} className="mt-0.5 shrink-0" />La tabla muestra las {quotes.length} cotizaciones más recientes de {meta.total}. Los filtros se aplican solo sobre estas; los indicadores de arriba sí consideran todas.</p>
            )}

            <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
                {loading ? <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-slate-400" /></div> : (
                    <table className="w-full text-sm">
                        <thead className="bg-slate-50 text-slate-500 text-left">
                            <tr><th className="p-3">N°</th><th className="p-3">Empresa</th><th className="p-3">Fechas</th><th className="p-3 text-right">Total c/ IVA</th><th className="p-3">Vigente hasta</th><th className="p-3">Estado</th><th className="p-3">Conversión</th><th className="p-3">Envío</th><th className="p-3">Respuesta</th><th className="p-3">Reservas</th><th className="p-3">Acciones</th></tr>
                        </thead>
                        <tbody>
                            {shown.map((q) => {
                                const flow = !!q.accepted_via;
                                const conv = (q.conversion_status ?? "sin_reservas") as ConversionStatus;
                                return (
                                <tr key={q.id} className="border-t border-slate-100 hover:bg-slate-50 cursor-pointer" onClick={() => router.push(`/panel/cotizaciones/${q.id}`)}>
                                    <td className="p-3 font-medium">{formatQuoteCode(q.number)}</td>
                                    <td className="p-3">{q.company_name}<div className="text-xs text-slate-400">{q.contact_email}</div></td>
                                    <td className="p-3">{formatListDate(q.check_in)} → {formatListDate(q.check_out)}</td>
                                    <td className="p-3 text-right">{money(q.total)}</td>
                                    <td className="p-3">{q.valid_until ? formatDateDMY(q.valid_until) : "-"}</td>
                                    <td className="p-3" onClick={(e) => e.stopPropagation()}>
                                        {(() => {
                                            // Estado efectivo: una «enviada» con vigencia pasada se muestra «vencida». Solo se ofrecen transiciones válidas.
                                            const shownStatus = effectiveStatus(q);
                                            const targets = shownStatus === q.status ? MANUAL_STATUS_TARGETS[q.status] : [];
                                            return targets.length === 0
                                                ? <span className={`text-xs rounded-full px-2 py-1 ${STATUS_STYLE[shownStatus]}`}>{shownStatus}</span>
                                                : (
                                                    <select value={q.status} onChange={(e) => changeStatus(q.id, e.target.value)} className={`text-xs rounded-full px-2 py-1 border-0 ${STATUS_STYLE[q.status]}`}>
                                                        <option value={q.status}>{q.status}</option>
                                                        {targets.map((st) => <option key={st} value={st}>→ {st}</option>)}
                                                    </select>
                                                );
                                        })()}
                                    </td>
                                    <td className="p-3">{q.status === "aceptada" ? (flow ? <span className={`text-xs rounded-full px-2 py-1 ${CONV_STYLE[conv]}`}>{CONVERSION_LABELS[conv]}</span> : <span className="text-xs text-slate-400" title="Aceptada antes del flujo electrónico: no genera reservas retroactivas">anterior al flujo</span>) : <span className="text-slate-300">—</span>}</td>
                                    <td className="p-3 text-xs">{q.sent_at ? formatDateDMY(q.sent_at.slice(0, 10)) : "—"}</td>
                                    <td className="p-3 text-xs">{q.responded_at ? <>{formatDateDMY(q.responded_at.slice(0, 10))}<div className="text-slate-400">{q.accepted_via === "cliente" ? "por el cliente (enlace)" : q.accepted_via === "recepcion" ? "por recepción" : ""}</div></> : "—"}</td>
                                    <td className="p-3">{meta.counts[q.id] ? `${meta.counts[q.id]} vinculada(s)` : "—"}</td>
                                    <td className="p-3" onClick={(e) => e.stopPropagation()}>
                                        <div className="flex flex-wrap gap-1.5">
                                            {quoteActions(q, { conversion: meta.conversion, acceptance: meta.acceptance }).map((a) => (
                                                <Link key={a.key} href={a.href} className={a.primary ? "px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-xs font-medium" : "px-2.5 py-1.5 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-md text-xs font-medium"}>{a.label}</Link>
                                            ))}
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                            {shown.length === 0 && <tr><td colSpan={11} className="p-8 text-center text-slate-400">{quotes.length === 0 ? "Aún no hay cotizaciones." : "Ninguna cotización coincide con los filtros."}</td></tr>}
                        </tbody>
                    </table>
                )}
            </div>

            {form && (
                <QuoteForm
                    mode={form.mode} quote={form.quote} companies={companies} rates={rates} settings={settings}
                    onClose={closeForm}
                    onSaved={() => { const detailId = form.mode === "edit" ? form.quote?.id : null; setForm(null); if (detailId) router.replace(`/panel/cotizaciones/${detailId}`); else { if (editarId || duplicarId) router.replace("/panel/cotizaciones"); load(); } }}
                />
            )}
        </div>
    );
}

export default function CotizacionesPage() {
    return <Suspense fallback={<div className="p-8 flex justify-center"><Loader2 className="animate-spin text-slate-400" /></div>}><CotizacionesInner /></Suspense>;
}

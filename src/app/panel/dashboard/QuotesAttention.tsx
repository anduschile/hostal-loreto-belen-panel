import Link from "next/link";
import { attentionList, trackingEnabled } from "@/lib/quotes/trackingRuntime";
import { CONVERSION_LABELS } from "@/lib/quotes/stateMachine";
import { CONV_STYLE } from "@/components/quotes/listModel";

// LB-COT-02 — Aviso operativo ACOTADO: cotizaciones aceptadas que requieren intervención (pendientes de asignación y conflictos).
// No es un sistema de notificaciones ni toca los cálculos financieros del dashboard. Si falla o el flujo no está activo, no se muestra.
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("es-CL", { day: "2-digit", month: "short", timeZone: "America/Santiago" }) : "—");

export default async function QuotesAttention() {
    if (!trackingEnabled()) return null;
    let list;
    try { list = await attentionList(8); } catch { return null; }
    if (list.total === 0) return null;
    return (
        <section aria-label="Cotizaciones que requieren intervención" className="mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h2 className="font-semibold text-amber-900">Cotizaciones aceptadas que requieren intervención ({list.total})</h2>
                <Link href="/panel/cotizaciones" className="text-sm text-amber-900 underline">Ver todas</Link>
            </div>
            <ul className="divide-y divide-amber-200 text-sm">
                {list.items.map((q) => (
                    <li key={q.id} className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                        <span className="font-medium w-20">{q.code}</span>
                        <span className="flex-1 min-w-40">{q.company_name}</span>
                        <span className="text-slate-500">Aceptada {fmt(q.responded_at)}</span>
                        <span className={`text-xs rounded-full px-2 py-1 ${CONV_STYLE[q.conversion]}`}>{CONVERSION_LABELS[q.conversion]}</span>
                        <Link href={`/panel/cotizaciones/${q.id}`} className="px-2.5 py-1 border border-amber-400 rounded-md bg-white text-amber-900 hover:bg-amber-100">Abrir</Link>
                    </li>
                ))}
            </ul>
            {list.total > list.shown && <p className="mt-2 text-xs text-amber-800">Se muestran {list.shown} de {list.total}.</p>}
        </section>
    );
}

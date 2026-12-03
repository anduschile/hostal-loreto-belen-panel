import Link from "next/link";
import type { Summary } from "@/lib/docs/exitControl";
import DocControlList from "@/components/docs/DocControlList";

// LB-EMP-02A — Presentación del bloque del dashboard (pura: recibe el resumen ya calculado; null = no se pudo calcular).
export default function DocExitControlView({ summary }: { summary: Summary | null }) {
    if (!summary) {
        return (
            <section aria-label="Control documental de salidas" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
                <h2 className="font-semibold">Control documental de salidas</h2>
                <p>No se pudo calcular el control documental. Reintente; si persiste, avise a soporte. Esto no afecta al resto del dashboard.</p>
            </section>
        );
    }
    const { counts } = summary;
    const clear = counts.total === 0;
    return (
        <section aria-label="Control documental de salidas" className={`mb-6 rounded-lg border p-4 ${clear ? "border-emerald-300 bg-emerald-50" : "border-slate-300 bg-white"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-semibold text-slate-900">Control documental de salidas</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="Cantidades">
                    <span className="rounded-full bg-red-100 text-red-800 px-2 py-1" data-testid="count-urgentes">Hoy / atrasadas: {counts.urgentes}</span>
                    <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-1" data-testid="count-proximas">Próximas 48 h: {counts.proximas}</span>
                    <span className="rounded-full bg-slate-200 text-slate-800 px-2 py-1" data-testid="count-retiradas">Retiradas sin regularizar: {counts.retiradas}</span>
                    {counts.verificacion > 0 && <span className="rounded-full bg-purple-100 text-purple-900 px-2 py-1" data-testid="count-verificacion">Verificación pendiente: {counts.verificacion}</span>}
                    <Link href="/panel/documentos" className="underline text-slate-700">Ver todo</Link>
                </div>
            </div>
            {clear
                ? <p className="text-sm text-emerald-900">Sin documentación de empresa pendiente en las salidas controladas.</p>
                : <DocControlList summary={summary} limit={8} />}
        </section>
    );
}

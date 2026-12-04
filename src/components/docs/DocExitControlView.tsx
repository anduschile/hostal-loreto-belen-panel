import Link from "next/link";
import { controlState, type Summary } from "@/lib/docs/exitControl";
import DocControlList from "@/components/docs/DocControlList";

// LB-EMP-02A — Presentación del bloque del dashboard (pura: recibe el resumen ya calculado; null = no se pudo calcular).
import { HOSTAL_TZ } from "@/lib/docs/config";

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit", timeZone: HOSTAL_TZ });
/** Estado de la última comprobación. Un fallo de actualización conserva lo último comprobado y lo dice: nunca se muestran ceros por un fallo. */
export function CheckedAt({ checkedAt, refreshFailed }: { checkedAt?: string | null; refreshFailed?: boolean }) {
    return (
        <p className="mt-2 text-xs text-slate-500" data-testid="checked-at" aria-live="polite">
            {checkedAt ? <>Última comprobación satisfactoria: {hhmm(checkedAt)} (hora de Magallanes).</> : "Aún sin una comprobación satisfactoria."}
            {refreshFailed && <span className="ml-1 font-medium text-red-700" role="alert">No se pudo actualizar; se muestran los datos de la última comprobación.</span>}
        </p>
    );
}

export default function DocExitControlView({ summary, checkedAt, refreshFailed }: { summary: Summary | null; checkedAt?: string | null; refreshFailed?: boolean }) {
    if (!summary) {
        return (
            <section aria-label="Control documental de salidas" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
                <h2 className="font-semibold">Control documental de salidas</h2>
                <p>No se pudo calcular el control documental. Reintente; si persiste, avise a soporte. Esto no afecta al resto del dashboard.</p>
                <CheckedAt checkedAt={checkedAt} refreshFailed={false} />
            </section>
        );
    }
    const { counts } = summary;
    const state = controlState(counts.total, summary.coverage);
    const clear = state === "activo_sin_pendientes";
    const cov = summary.coverage;
    return (
        <section aria-label="Control documental de salidas" data-state={state} className={`mb-6 rounded-lg border p-4 ${clear ? "border-emerald-300 bg-emerald-50" : state === "sin_empresas" || state === "sin_reservas" ? "border-amber-300 bg-amber-50" : "border-slate-300 bg-white"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="font-semibold text-slate-900">Control documental de salidas</h2>
                <div className="flex flex-wrap items-center gap-2 text-xs" aria-label="Cantidades">
                    <span className="rounded-full bg-red-100 text-red-800 px-2 py-1" data-testid="count-urgentes">Hoy / atrasadas: {counts.urgentes}</span>
                    <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-1" data-testid="count-proximas">Próximas 48 h: {counts.proximas}</span>
                    <span className="rounded-full bg-slate-200 text-slate-800 px-2 py-1" data-testid="count-retiradas">Retiradas sin regularizar: {counts.retiradas}</span>
                    {counts.facturacion > 0 && <span className="rounded-full bg-sky-100 text-sky-900 px-2 py-1" data-testid="count-facturacion">Facturación pendiente: {counts.facturacion}</span>}
                    {counts.revision_empresa > 0 && <span className="rounded-full bg-indigo-100 text-indigo-900 px-2 py-1" data-testid="count-revision-empresa">Cambio de empresa por revisar: {counts.revision_empresa}</span>}
                    <span className="rounded-full bg-white border border-slate-300 text-slate-800 px-2 py-1 font-medium" data-testid="count-total" title="Reservas distintas afectadas: una reserva con varias clases de pendiente se cuenta una sola vez">Reservas afectadas: {counts.total}</span>
                    {counts.verificacion > 0 && <span className="rounded-full bg-purple-100 text-purple-900 px-2 py-1" data-testid="count-verificacion">Verificación pendiente: {counts.verificacion}</span>}
                    <Link href="/panel/documentos" className="underline text-slate-700">Ver todo</Link>
                </div>
            </div>
            <p className="mb-2 text-xs text-slate-700" data-testid="coverage" aria-label="Cobertura del control">
                {cov ? <>Empresas con control: <b data-testid="cov-companies">{cov.companies_tracking}</b> · Reservas bajo seguimiento: <b data-testid="cov-open">{cov.reservations_open}</b> (de {cov.reservations_total} con condiciones registradas)</> : "Cobertura no disponible."}
            </p>
            {state === "sin_empresas" && <p className="text-sm font-medium text-amber-900" data-testid="state-msg">Control sin empresas configuradas: ninguna reserva está bajo seguimiento, por lo que «0 pendientes» NO significa que todo esté revisado. Configure las condiciones de las empresas en Documentos.</p>}
            {state === "sin_reservas" && <p className="text-sm font-medium text-amber-900" data-testid="state-msg">Hay empresas con control activo, pero aún no hay reservas con condiciones registradas bajo seguimiento. Las reservas vigentes anteriores se incorporan de forma supervisada.</p>}
            {state === "activo_sin_pendientes" && <p className="text-sm text-emerald-900" data-testid="state-msg">Control activo: {cov?.reservations_open ?? 0} reserva(s) bajo seguimiento, ninguna con documentación de empresa pendiente.</p>}
            {counts.total > 0 && <DocControlList summary={summary} limit={8} />}
            <CheckedAt checkedAt={checkedAt} refreshFailed={refreshFailed} />
        </section>
    );
}

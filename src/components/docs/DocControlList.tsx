import Link from "next/link";
import { BUCKET_LABEL, type Classified, type ControlRow, type PendingVerification, type Summary } from "@/lib/docs/exitControl";
import VerifyButton from "@/components/docs/VerifyButton";
import { describeMissing } from "@/lib/docs/kinds";
import { HOSTAL_TZ } from "@/lib/docs/config";

// LB-EMP-02A — Lista de salidas con documentación pendiente (componente de servidor; sirve al dashboard y a /panel/documentos).
const BADGE: Record<Classified["bucket"], string> = {
    atrasada: "bg-red-100 text-red-800 border-red-300",
    hoy: "bg-red-100 text-red-800 border-red-300",
    prioritario: "bg-orange-100 text-orange-800 border-orange-300",
    preventivo: "bg-amber-100 text-amber-800 border-amber-300",
    retirado: "bg-slate-200 text-slate-800 border-slate-300",
};
const when = (iso: string) => new Date(iso).toLocaleString("es-CL", { weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: HOSTAL_TZ });

function Row({ r }: { r: Classified }) {
    return (
        <li className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="doc-row">
            <span className={`text-xs rounded-full border px-2 py-0.5 ${BADGE[r.bucket]}`}>{BUCKET_LABEL[r.bucket]}</span>
            <span className="font-medium min-w-28">{r.company_name ?? "Sin empresa"}</span>
            <span className="min-w-32">{r.guest_name ?? "Sin titular"}</span>
            <span className="text-slate-600">Hab. {r.room_code ?? "—"}</span>
            <span className="text-slate-600">{r.bucket === "retirado" ? "Salida" : "Salida prevista"}: {when(r.exit_at)}</span>
            <span className="flex-1 min-w-40 text-red-800">Falta: {describeMissing(r.commercial_missing, r.ceco_missing, { companyReview: r.company_review, cecoGuests: r.ceco_missing_guests?.length, cecoUnidentified: r.ceco_unidentified })}</span>
            <span className="flex gap-2">
                <Link href={`/panel/reservas?from=${r.check_in.slice(0, 10)}&to=${r.check_out.slice(0, 10)}&codigo=${encodeURIComponent(r.code ?? "")}`} className="px-2.5 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50">Reserva {r.code}</Link>
                <Link href={`/panel/documentos?reserva=${r.reservation_id}`} className="px-2.5 py-1 border border-blue-400 rounded-md bg-blue-50 text-blue-900 hover:bg-blue-100">Gestionar documentos</Link>
            </span>
        </li>
    );
}

function Section({ title, tone, items, count, limit }: { title: string; tone: string; items: Classified[]; count: number; limit?: number }) {
    const shown = limit ? items.slice(0, limit) : items;
    return (
        <div className={`rounded-md border p-3 ${tone}`} data-testid={`doc-section-${title}`}>
            <h3 className="font-semibold mb-1">{title} ({count})</h3>
            {count === 0 ? <p className="text-sm text-slate-600">Sin pendientes.</p> : (
                <ul className="divide-y divide-black/10">{shown.map((r) => <Row key={r.reservation_id} r={r} />)}</ul>
            )}
            {limit && count > shown.length && <p className="mt-1 text-xs">Se muestran {shown.length} de {count}. <Link className="underline" href="/panel/documentos">Ver todas</Link></p>}
        </div>
    );
}

const INVOICE_LABEL: Record<string, string> = { pending: "Sin facturar", partial: "Facturación parcial" };
function BillingRow({ r }: { r: ControlRow }) {
    return (
        <li className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="billing-row">
            <span className="text-xs rounded-full border px-2 py-0.5 bg-sky-100 text-sky-900 border-sky-300">{INVOICE_LABEL[r.invoice_status ?? "pending"] ?? "Facturación pendiente"}</span>
            <span className="font-medium min-w-28">{r.company_name ?? "Sin empresa"}</span>
            <span className="min-w-32">{r.guest_name ?? "Sin titular"}</span>
            <span className="text-slate-600">Hab. {r.room_code ?? "—"}</span>
            <span className="text-slate-600">Salida: {r.check_out.slice(0, 10)}</span>
            <span className="flex gap-2 ml-auto">
                <Link href={`/panel/reservas?from=${r.check_in.slice(0, 10)}&to=${r.check_out.slice(0, 10)}&codigo=${encodeURIComponent(r.code ?? "")}`} className="px-2.5 py-1 border border-slate-300 rounded-md bg-white hover:bg-slate-50">Reserva {r.code}</Link>
            </span>
        </li>
    );
}

function VerifRow({ r }: { r: PendingVerification }) {
    return (
        <li className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="verif-row">
            <span className="text-xs rounded-full border px-2 py-0.5 bg-purple-100 text-purple-900 border-purple-300">Verificación pendiente</span>
            <span className="font-medium min-w-28">{r.company_name ?? "Sin empresa"}</span>
            <span className="min-w-32">{r.guest_name ?? "Sin titular"}</span>
            <span className="text-slate-600">Hab. {r.room_code ?? "—"}</span>
            <span className="text-slate-600">Salida: {r.check_out.slice(0, 10)}</span>
            <span className="flex-1 min-w-40 text-purple-900">No se pudo comprobar la documentación al registrar el check-out (fallo técnico). Esto NO significa que esté completa.</span>
            <span className="flex gap-2">
                <VerifyButton reservationId={r.reservation_id} />
                <Link href={`/panel/documentos?reserva=${r.reservation_id}`} className="px-2.5 py-1 border border-blue-400 rounded-md bg-blue-50 text-blue-900 hover:bg-blue-100">Gestionar documentos</Link>
            </span>
        </li>
    );
}

export default function DocControlList({ summary, limit }: { summary: Summary; limit?: number }) {
    return (
        <div className="space-y-3">
            <Section title="Salidas del día y atrasadas" tone="border-red-300 bg-red-50 text-red-950" items={summary.urgentes} count={summary.counts.urgentes} limit={limit} />
            <Section title="Salidas próximas (48 h)" tone="border-amber-300 bg-amber-50 text-amber-950" items={summary.proximas} count={summary.counts.proximas} limit={limit} />
            {summary.counts.verificacion > 0 && (
                <div className="rounded-md border p-3 border-purple-300 bg-purple-50 text-purple-950" data-testid="doc-section-verificacion">
                    <h3 className="font-semibold mb-1">Verificación documental pendiente ({summary.counts.verificacion})</h3>
                    <ul className="divide-y divide-black/10">{(limit ? summary.verificaciones.slice(0, limit) : summary.verificaciones).map((r) => <VerifRow key={r.reservation_id} r={r} />)}</ul>
                </div>
            )}
            <Section title="Estadías finalizadas pendientes de regularizar" tone="border-slate-300 bg-slate-50 text-slate-900" items={summary.retiradas} count={summary.counts.retiradas} limit={limit} />
            {summary.counts.facturacion > 0 && (
                <div className="rounded-md border p-3 border-sky-300 bg-sky-50 text-sky-950" data-testid="doc-section-facturacion">
                    <h3 className="font-semibold mb-1">Facturación pendiente de estadías finalizadas ({summary.counts.facturacion})</h3>
                    <p className="text-xs mb-1">Seguimiento administrativo independiente de la documentación: no implica incumplimiento tributario y se actualiza solo desde el módulo de facturación.</p>
                    <ul className="divide-y divide-black/10">{(limit ? summary.facturacion.slice(0, limit) : summary.facturacion).map((r) => <BillingRow key={r.reservation_id} r={r} />)}</ul>
                    {limit && summary.facturacion.length > limit && <p className="mt-1 text-xs">Se muestran {limit} de {summary.facturacion.length}. <Link className="underline" href="/panel/documentos">Ver todas</Link></p>}
                </div>
            )}
        </div>
    );
}

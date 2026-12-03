import { requirePagePermission } from "@/lib/auth/page";
import { checkoutTime, docControlEnabled } from "@/lib/docs/config";
import { horizonDay, summarize } from "@/lib/docs/exitControl";
import { loadControl } from "@/lib/docs/repository";
import DocControlList from "@/components/docs/DocControlList";
import DocManager from "@/components/docs/DocManager";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

// LB-EMP-02A — Control documental de salidas: lista completa y gestión de los documentos de una reserva (?reserva=ID).
export default async function DocumentosPage(props: { searchParams: SearchParams }) {
    await requirePagePermission("/panel/documentos");
    const sp = await props.searchParams;
    const raw = Array.isArray(sp.reserva) ? sp.reserva[0] : sp.reserva;
    const reservationId = raw && /^\d{1,12}$/.test(raw) ? Number(raw) : null;

    if (!docControlEnabled()) {
        return (
            <div className="p-6">
                <h1 className="text-2xl font-bold mb-2">Control documental</h1>
                <p className="text-sm text-slate-600">El control documental de salidas no está activo en este entorno.</p>
            </div>
        );
    }

    const now = new Date();
    let summary = null as ReturnType<typeof summarize> | null;
    try { const { rows, pending } = await loadControl(horizonDay(now)); summary = summarize(rows, now, checkoutTime(), undefined, pending); } catch { summary = null; }

    return (
        <div className="p-6 space-y-6">
            <h1 className="text-2xl font-bold">Control documental de salidas</h1>
            {reservationId && <DocManager reservationId={reservationId} />}
            {summary
                ? <DocControlList summary={summary} />
                : <p className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">No se pudo calcular el control documental. Reintente.</p>}
            <p className="text-xs text-slate-500">
                Reglas: aviso preventivo a 48 h y prioritario a 24 h de la salida (hora de salida del hostal, zona America/Punta_Arenas); la salida del día es urgente; los retirados
                sin documentación permanecen aquí hasta regularizarse. Las reservas anteriores a la activación no se alertan hasta que se incorporen desde su ficha.
            </p>
        </div>
    );
}

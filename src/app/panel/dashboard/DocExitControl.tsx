import { checkoutTime, docControlEnabled } from "@/lib/docs/config";
import { horizonDay, summarize } from "@/lib/docs/exitControl";
import { loadControl } from "@/lib/docs/repository";
import DocExitControlView from "@/components/docs/DocExitControlView";

// LB-EMP-02A — Control documental de salidas. Bloque PERMANENTE del dashboard (también cuando no hay pendientes).
// Se calcula en cada visita con la zona horaria y la hora de salida del hostal: no hay tareas programadas ni estados guardados.
// A diferencia de otros avisos, si falla NO se oculta: un control que desaparece en silencio es peor que uno que avisa que falló.
export default async function DocExitControl() {
    if (!docControlEnabled()) return null;
    const now = new Date();
    try {
        const { rows, pending } = await loadControl(horizonDay(now));
        return <DocExitControlView summary={summarize(rows, now, checkoutTime(), undefined, pending)} />;
    } catch {
        return <DocExitControlView summary={null} />;
    }
}

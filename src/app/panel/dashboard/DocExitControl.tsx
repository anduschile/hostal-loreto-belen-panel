import { docControlEnabled } from "@/lib/docs/config";
import { loadSummary } from "@/lib/docs/dashboard";
import DocControlLive from "@/components/docs/DocControlLive";

// LB-EMP-02A — Control documental de salidas. Bloque PERMANENTE del dashboard (también cuando no hay pendientes).
// Se calcula en cada visita con la zona horaria y la hora de salida del hostal (no hay tareas programadas ni estados guardados) y se
// actualiza solo cada 60 s mientras la página permanece abierta. Si falla NO se oculta ni se muestra en cero: avisa que falló.
export default async function DocExitControl() {
    if (!docControlEnabled()) return null;
    const now = new Date();
    try {
        return <DocControlLive variant="dashboard" initial={await loadSummary(now)} checkedAt={now.toISOString()} />;
    } catch {
        return <DocControlLive variant="dashboard" initial={null} checkedAt={null} />;
    }
}

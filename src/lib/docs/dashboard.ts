// LB-EMP-02A — Cálculo ÚNICO del resumen del control documental (lo usan el dashboard, /panel/documentos y la API de actualización periódica).
// Si cualquiera de las consultas falla, LANZA: nunca se devuelve un resumen en cero por un fallo.
import { checkoutTime } from "./config";
import { horizonDay, summarize, type Summary } from "./exitControl";
import { loadControl, type Db } from "./repository";

export async function loadSummary(now: Date = new Date(), db?: Db): Promise<Summary> {
    const { rows, pending, coverage } = await loadControl(horizonDay(now), db);
    return summarize(rows, now, checkoutTime(), undefined, pending, coverage);
}

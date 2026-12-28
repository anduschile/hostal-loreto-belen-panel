// LB-35 — Orquestador de la sincronización de UN calendario: descarga segura → lectura/validación → aplicación transaccional en la base.
// Regla central: si la descarga o la validación fallan, NO se toca ninguna ocupación (solo se registra el fallo).
// La aplicación (altas, cambios, cancelaciones) ocurre dentro de la función SQL hostal_ical_apply_feed, en una sola transacción.
import { icalEnabled, type Env, type IcalChannel, LIMITS } from "./config";
import { fetchIcs, IcalFetchError, type Deps } from "./ssrf";
import { IcalParseError, parseIcs } from "./parser";

export type Db = { rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }> };
export type Trigger = "manual" | "cron";

export type SyncCounts = {
    inserted: number; updated: number; unchanged: number; cancelled: number; revived: number;
    skipped_manual: number; skipped_past: number; held_empty_feed: boolean; conflicts: number; pending_review?: number;
};
export type SyncOutcome = {
    calendar_id: string;
    status: "ok" | "held" | "error" | "skipped";
    counts?: SyncCounts;
    error?: string;
    warnings?: string[];
};

type Target = { id: string; channel: IcalChannel; import_url: string | null; is_active: boolean; last_sync_at: string | null };
export type SyncOptions = { trigger?: Trigger; env?: Env; fetchText?: (url: string, channel: IcalChannel) => Promise<string>; fetchDeps?: Deps };

/** Mensaje apto para mostrar y guardar: solo errores propios (que no incluyen la URL); lo inesperado se generaliza. */
export function safeMessage(e: unknown): string {
    if (e instanceof IcalFetchError || e instanceof IcalParseError) return e.message.slice(0, 300);
    return "Error inesperado durante la sincronización";
}

async function recordFailure(db: Db, id: string, message: string, trigger: Trigger): Promise<void> {
    try {
        await db.rpc("hostal_ical_record_failure", { p_calendar_id: id, p_error: message, p_trigger: trigger });
    } catch {
        // El registro del fallo es de mejor esfuerzo: nunca debe enmascarar ni alterar nada más.
    }
}

export async function syncCalendar(db: Db, calendarId: string, opts: SyncOptions = {}): Promise<SyncOutcome> {
    const trigger = opts.trigger ?? "manual";
    const base = { calendar_id: calendarId };
    if (!icalEnabled(opts.env)) return { ...base, status: "skipped", error: "La sincronización iCal no está activa en este entorno" };

    // INT-64C: evita importar con el código nuevo sobre una base aún sin la protección de revisión.
    const ready = await db.rpc("hostal_ical_review_ready");
    if (ready.error || ready.data !== true) return { ...base, status: "error", error: "La revisión iCal todavía no está disponible en este entorno" };

    const t = await db.rpc("hostal_ical_get_sync_target", { p_calendar_id: calendarId });
    if (t.error) return { ...base, status: "error", error: "No se pudo leer el calendario" };
    const target = (Array.isArray(t.data) ? t.data[0] : null) as Target | null;
    if (!target) return { ...base, status: "error", error: "Calendario inexistente" };
    if (!target.is_active) return { ...base, status: "skipped", error: "El calendario está inactivo" };
    if (!target.import_url) return { ...base, status: "skipped", error: "El calendario no tiene URL de importación" };

    let events;
    let warnings: string[] = [];
    try {
        const text = await (opts.fetchText ?? ((u, c) => fetchIcs(u, c, opts.fetchDeps)))(target.import_url, target.channel);
        const parsed = parseIcs(text, { channel: target.channel });
        // Un evento ilegible se omitiría y la base lo tomaría por cancelado: feed incompleto, no se aplica nada.
        if (parsed.stats.invalid > 0) throw new IcalParseError("El calendario contiene eventos ilegibles: no se aplicó y la ocupación se conservó");
        events = parsed.events;
        warnings = parsed.warnings;
    } catch (e) {
        const msg = safeMessage(e);
        await recordFailure(db, target.id, msg, trigger); // la ocupación existente se conserva
        return { ...base, status: "error", error: msg };
    }

    const r = await db.rpc("hostal_ical_apply_feed", { p_calendar_id: target.id, p_events: events, p_trigger: trigger });
    if (r.error) {
        // La transacción se revirtió completa. Se registra un mensaje genérico (el de la base puede incluir datos del evento).
        const msg = /EVENTOS_INVALIDOS/.test(r.error.message) ? "El calendario contiene eventos inválidos" : "No se pudo aplicar el calendario";
        await recordFailure(db, target.id, msg, trigger);
        return { ...base, status: "error", error: msg };
    }
    const counts = r.data as SyncCounts;
    return { ...base, status: counts?.held_empty_feed ? "held" : "ok", counts, warnings };
}

/** Sincroniza varios calendarios, de uno en uno, con un presupuesto de tiempo. Un fallo no detiene a los demás. */
export async function syncMany(db: Db, ids: string[], opts: SyncOptions & { budgetMs?: number; now?: () => number } = {}): Promise<SyncOutcome[]> {
    const now = opts.now ?? Date.now;
    const deadline = now() + (opts.budgetMs ?? LIMITS.cronBudgetMs);
    const out: SyncOutcome[] = [];
    for (const id of ids) {
        if (now() >= deadline) { out.push({ calendar_id: id, status: "skipped", error: "Presupuesto de tiempo agotado: se reintentará en la próxima corrida" }); continue; }
        try { out.push(await syncCalendar(db, id, opts)); }
        catch { out.push({ calendar_id: id, status: "error", error: "Error inesperado durante la sincronización" }); }
    }
    return out;
}

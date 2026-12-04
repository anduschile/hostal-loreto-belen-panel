// LB-EMP-02A — Clasificación de salidas con documentación pendiente (módulo PURO, probado sin red ni base).
// La base entrega QUÉ falta (hostal_emp_doc_control); aquí se decide CUÁNDO es urgente, con la zona horaria y la
// hora de salida del hostal. Se recalcula en cada consulta: no hay tareas programadas ni estados guardados que se desactualicen.

import { DOC_THRESHOLDS, HOSTAL_TZ } from "./config";

export type ControlRow = {
    reservation_id: number;
    code: string | null;
    status: string;
    check_in: string;
    check_out: string;
    room_code: string | null;
    company_id: number | null;
    company_name: string | null;
    guest_name: string | null;
    commercial_missing: string[][];
    ceco_missing: boolean;
    /** La reserva cambió de empresa y hay documentos de por medio: pendiente de resolver explícitamente. */
    company_review: boolean;
    /** Situación de facturación (invoice_status distinto de «invoiced»). Seguimiento administrativo SEPARADO: no es incumplimiento tributario. */
    tax_pending: boolean;
    invoice_status: string | null;
    ceco_mode: "reserva" | "pasajero";
    ceco_missing_guests: number[];
    ceco_unidentified: number;
    terms_origin: string | null;
    adjusted: boolean;
};

/** ¿Falta algo de la documentación (comercial, CECO) o hay un cambio de empresa por revisar? Excluye la facturación, que va aparte. */
export const hasDocIssue = (r: Pick<ControlRow, "commercial_missing" | "ceco_missing" | "company_review">): boolean =>
    (r.commercial_missing?.length ?? 0) > 0 || !!r.ceco_missing || !!r.company_review;
/** Estadía finalizada con facturación pendiente (seguimiento administrativo independiente). */
/** Estadía terminada: «checked_out» y su equivalente heredado «salida» (el sistema existente las trata igual; «reservada»/«confirmada» NO se asumen equivalentes). */
export const isFinishedStatus = (s: string | null | undefined): boolean => s === "checked_out" || s === "salida";
export const isBillingPending = (r: Pick<ControlRow, "status" | "tax_pending">): boolean => isFinishedStatus(r.status) && !!r.tax_pending;

/** Check-out registrado sin que pudiera comprobarse la documentación (fallo técnico): NO equivale a «completo». */
export type PendingVerification = {
    reservation_id: number; code: string | null; status: string; check_in: string; check_out: string; room_code: string | null;
    company_id: number | null; company_name: string | null; guest_name: string | null; pending_since: string; context: string | null;
};

/** retirado: ya hizo check-out · atrasada: pasó la hora de salida sin check-out · hoy · prioritario (≤24 h) · preventivo (≤48 h) */
export type Bucket = "retirado" | "atrasada" | "hoy" | "prioritario" | "preventivo";
export type Classified = ControlRow & { bucket: Bucket; exit_at: string; hours_to_exit: number };

const pad = (n: number) => String(n).padStart(2, "0");

function parts(ms: number, tz: string) {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const o: Record<string, number> = {};
    for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
    return o;
}
/** Desfase de la zona respecto de UTC en el instante dado (ms). */
function offsetMs(ms: number, tz: string): number {
    const p = parts(ms, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Fecha local (YYYY-MM-DD) del instante en la zona dada. */
export function localDay(now: Date, tz: string = HOSTAL_TZ): string {
    const p = parts(now.getTime(), tz);
    return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function addDays(isoDay: string, n: number): string {
    const [y, m, d] = isoDay.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Instante UTC en que ocurre «isoDay hh:mm» en la hora local de la zona (considera cambios de horario). */
export function zonedInstant(isoDay: string, hhmm: string, tz: string = HOSTAL_TZ): Date {
    const [y, m, d] = isoDay.split("-").map(Number);
    const [h, mi] = hhmm.split(":").map(Number);
    const guess = Date.UTC(y, m - 1, d, h, mi, 0);
    let ms = guess - offsetMs(guess, tz);
    ms = guess - offsetMs(ms, tz); // segunda pasada: el desfase puede ser otro al cruzar un cambio de horario
    return new Date(ms);
}

export function classify(row: ControlRow, now: Date, checkoutHHMM: string, tz: string = HOSTAL_TZ): Classified | null {
    const exit = zonedInstant(row.check_out.slice(0, 10), checkoutHHMM, tz);
    const hours = (exit.getTime() - now.getTime()) / 3_600_000;
    const base = { ...row, exit_at: exit.toISOString(), hours_to_exit: Math.round(hours * 10) / 10 };
    if (isFinishedStatus(row.status)) return { ...base, bucket: "retirado" };
    const today = localDay(now, tz);
    const day = row.check_out.slice(0, 10);
    if (day < today || (day === today && now.getTime() >= exit.getTime())) return { ...base, bucket: "atrasada" };
    if (day === today) return { ...base, bucket: "hoy" };
    if (hours <= DOC_THRESHOLDS.priorityHours) return { ...base, bucket: "prioritario" };
    if (hours <= DOC_THRESHOLDS.preventiveHours) return { ...base, bucket: "preventivo" };
    return null; // salida lejana: todavía no corresponde avisar
}

export type CoverageInfo = { companies_tracking: number; reservations_open: number; reservations_total: number };
/** Estado del control para la vista: «sin_empresas» y «sin_reservas» NO significan «todo revisado». */
export type ControlState = "sin_empresas" | "sin_reservas" | "activo_con_pendientes" | "activo_sin_pendientes";
export function controlState(total: number, cov: CoverageInfo | null | undefined): ControlState {
    if (!cov || cov.companies_tracking === 0) return "sin_empresas";
    if (total > 0) return "activo_con_pendientes";
    return cov.reservations_total === 0 ? "sin_reservas" : "activo_sin_pendientes";
}

export type Summary = {
    today: string;
    coverage: CoverageInfo | null;
    /** `total` = reservas DISTINTAS afectadas (una reserva con varias clases de pendiente cuenta una sola vez).
     *  Las clases (comercial, ceco, revision_empresa, facturacion, verificacion) se solapan entre sí: no se suman. */
    counts: { urgentes: number; proximas: number; retiradas: number; verificacion: number; total: number;
              comercial: number; ceco: number; revision_empresa: number; facturacion: number } & Record<Bucket, number>;
    urgentes: Classified[]; // hoy + atrasadas
    proximas: Classified[]; // ≤24 h y ≤48 h
    retiradas: Classified[]; // ya retirados sin regularizar
    verificaciones: PendingVerification[]; // check-out sin comprobación documental (fallo técnico), hasta verificarse
    facturacion: ControlRow[]; // estadías finalizadas con facturación pendiente (independiente de la documentación)
};

const ORDER = (a: Classified, b: Classified) => a.exit_at.localeCompare(b.exit_at) || a.reservation_id - b.reservation_id;

export function summarize(rows: ControlRow[], now: Date, checkoutHHMM: string, tz: string = HOSTAL_TZ, pending: PendingVerification[] = [], coverage: CoverageInfo | null = null): Summary {
    const docRows = rows.filter(hasDocIssue);
    const list = docRows.map((r) => classify(r, now, checkoutHHMM, tz)).filter((x): x is Classified => x !== null);
    const billing = rows.filter(isBillingPending).sort((a, b) => a.check_out.localeCompare(b.check_out) || a.reservation_id - b.reservation_id);
    // reservas distintas afectadas por CUALQUIER clase (documentos, facturación o verificación técnica)
    const distinct = new Set<number>([...list.map((x) => x.reservation_id), ...billing.map((x) => x.reservation_id), ...pending.map((x) => x.reservation_id)]);
    const by = (b: Bucket) => list.filter((x) => x.bucket === b).sort(ORDER);
    const counts = { retirado: by("retirado").length, atrasada: by("atrasada").length, hoy: by("hoy").length, prioritario: by("prioritario").length, preventivo: by("preventivo").length };
    return {
        today: localDay(now, tz),
        coverage,
        counts: { ...counts, urgentes: counts.atrasada + counts.hoy, proximas: counts.prioritario + counts.preventivo, retiradas: counts.retirado, verificacion: pending.length, total: distinct.size,
                   comercial: list.filter((x) => x.commercial_missing.length > 0).length, ceco: list.filter((x) => x.ceco_missing).length,
                   revision_empresa: list.filter((x) => x.company_review).length, facturacion: billing.length },
        urgentes: [...by("atrasada"), ...by("hoy")],
        proximas: [...by("prioritario"), ...by("preventivo")],
        retiradas: by("retirado"),
        facturacion: billing,
        verificaciones: [...pending].sort((a, b) => a.pending_since.localeCompare(b.pending_since) || a.reservation_id - b.reservation_id),
    };
}

/** Fecha máxima de salida que la consulta debe traer: hoy + 2 días cubre las 48 h. */
export function horizonDay(now: Date, tz: string = HOSTAL_TZ): string {
    return addDays(localDay(now, tz), Math.ceil(DOC_THRESHOLDS.preventiveHours / 24));
}

export const BUCKET_LABEL: Record<Bucket, string> = {
    atrasada: "Salida vencida sin check-out",
    hoy: "Sale hoy",
    prioritario: "Menos de 24 h",
    preventivo: "Menos de 48 h",
    retirado: "Retirado: pendiente de regularizar",
};

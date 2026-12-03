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
    tax_pending: boolean;
    terms_origin: string | null;
    adjusted: boolean;
};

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
    if (row.status === "checked_out") return { ...base, bucket: "retirado" };
    const today = localDay(now, tz);
    const day = row.check_out.slice(0, 10);
    if (day < today || (day === today && now.getTime() >= exit.getTime())) return { ...base, bucket: "atrasada" };
    if (day === today) return { ...base, bucket: "hoy" };
    if (hours <= DOC_THRESHOLDS.priorityHours) return { ...base, bucket: "prioritario" };
    if (hours <= DOC_THRESHOLDS.preventiveHours) return { ...base, bucket: "preventivo" };
    return null; // salida lejana: todavía no corresponde avisar
}

export type Summary = {
    today: string;
    counts: { urgentes: number; proximas: number; retiradas: number; verificacion: number; total: number } & Record<Bucket, number>;
    urgentes: Classified[]; // hoy + atrasadas
    proximas: Classified[]; // ≤24 h y ≤48 h
    retiradas: Classified[]; // ya retirados sin regularizar
    verificaciones: PendingVerification[]; // check-out sin comprobación documental (fallo técnico), hasta verificarse
};

const ORDER = (a: Classified, b: Classified) => a.exit_at.localeCompare(b.exit_at) || a.reservation_id - b.reservation_id;

export function summarize(rows: ControlRow[], now: Date, checkoutHHMM: string, tz: string = HOSTAL_TZ, pending: PendingVerification[] = []): Summary {
    const list = rows.map((r) => classify(r, now, checkoutHHMM, tz)).filter((x): x is Classified => x !== null);
    const by = (b: Bucket) => list.filter((x) => x.bucket === b).sort(ORDER);
    const counts = { retirado: by("retirado").length, atrasada: by("atrasada").length, hoy: by("hoy").length, prioritario: by("prioritario").length, preventivo: by("preventivo").length };
    return {
        today: localDay(now, tz),
        counts: { ...counts, urgentes: counts.atrasada + counts.hoy, proximas: counts.prioritario + counts.preventivo, retiradas: counts.retirado, verificacion: pending.length, total: list.length + pending.length },
        urgentes: [...by("atrasada"), ...by("hoy")],
        proximas: [...by("prioritario"), ...by("preventivo")],
        retiradas: by("retirado"),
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

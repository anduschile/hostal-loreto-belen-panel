// LB-35 — Lector de iCal (RFC 5545) acotado a lo que publican Booking y Airbnb: reservas y bloqueos de día completo.
// Módulo PURO (sin red ni base). Reglas de seguridad de datos:
//  · Un feed truncado o que no es un calendario (p. ej. una página HTML de error) se RECHAZA: jamás se interpreta como «sin reservas».
//  · SUMMARY solo se usa para reconocer marcadores genéricos; DESCRIPTION y cualquier dato personal NO se leen ni se guardan.
//  · Los eventos que publicamos nosotros (UID con nuestro dominio) se ignoran: evita el ciclo exportar → importar.
import { HOSTAL_TZ, LIMITS, OWN_UID_DOMAIN, type IcalChannel } from "./config";

export type IcalEvent = { uid: string; start_date: string; end_date: string }; // end_date EXCLUSIVO (noche de salida libre)

export type ParseStats = {
    total: number; // VEVENT encontrados
    imported: number;
    cancelledInFeed: number;
    placeholders: number;
    own: number;
    transparent: number;
    recurring: number;
    overrides: number;
    invalid: number;
};
export type ParseResult = { events: IcalEvent[]; warnings: string[]; stats: ParseStats };

export class IcalParseError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "IcalParseError";
    }
}

const MAX_WARNINGS = 20;
/** Marcador genérico de Airbnb: reglas de disponibilidad de la cuenta (ventana de reserva, buffers), no una reserva real. */
const AIRBNB_PLACEHOLDERS = new Set(["airbnb (not available)"]);

// ---------- fechas (UTC puro, sin depender de la zona del servidor) ----------
const pad = (n: number) => String(n).padStart(2, "0");
export const isoOf = (ms: number): string => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const msOf = (iso: string): number => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
};
export const addDays = (iso: string, n: number): string => isoOf(msOf(iso) + n * 86_400_000);
export const diffDays = (a: string, b: string): number => Math.round((msOf(b) - msOf(a)) / 86_400_000);

const tzFmt = new Intl.DateTimeFormat("en-CA", { timeZone: HOSTAL_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

type Parsed = { date: string; midnight: boolean; hasTime: boolean };

/** DATE (YYYYMMDD) o DATE-TIME (YYYYMMDDTHHMMSS[Z]) → día calendario. UTC (Z) se convierte a la hora local del hostal. */
function parseIcsDate(value: string): Parsed | null {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim());
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const probe = new Date(Date.UTC(y, mo - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) return null; // 31 de febrero, etc.
    if (y < 2000 || y > 2100) return null;
    if (m[4] === undefined) return { date: `${m[1]}-${m[2]}-${m[3]}`, midnight: true, hasTime: false };
    const [hh, mm, ss] = [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
    if (hh > 23 || mm > 59 || ss > 60) return null;
    if (m[7]) {
        const parts: Record<string, string> = {};
        for (const p of tzFmt.formatToParts(new Date(Date.UTC(y, mo - 1, d, hh, mm, ss)))) parts[p.type] = p.value;
        const local = `${parts.year}-${parts.month}-${parts.day}`;
        return { date: local, midnight: Number(parts.hour) === 0 && Number(parts.minute) === 0 && Number(parts.second) === 0, hasTime: true };
    }
    return { date: `${m[1]}-${m[2]}-${m[3]}`, midnight: hh === 0 && mm === 0 && ss === 0, hasTime: true };
}

/** DURATION de días/semanas (P1D, P2W, P1DT0H). Otras duraciones (horas sueltas) no se interpretan. */
function parseDurationDays(v: string): number | null {
    const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T0*H?0*M?0*S?)?$/i.exec(v.trim());
    if (!m || (m[1] === undefined && m[2] === undefined)) return null;
    return Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0);
}

// ---------- líneas ----------
type Prop = { name: string; params: Record<string, string>; value: string };

function parseLine(line: string): Prop | null {
    let inQuote = false;
    let idx = -1;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') inQuote = !inQuote;
        else if (c === ":" && !inQuote) { idx = i; break; }
    }
    if (idx < 1) return null;
    const head = line.slice(0, idx);
    const value = line.slice(idx + 1);
    const parts = head.split(";");
    const name = parts[0].trim().toUpperCase();
    if (!/^[A-Z0-9-]+$/.test(name)) return null;
    const params: Record<string, string> = {};
    for (const p of parts.slice(1)) {
        const eq = p.indexOf("=");
        if (eq > 0) params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
    }
    return { name, params, value };
}

/** Parsea un feed. Lanza IcalParseError si no es un calendario completo y bien formado. */
export function parseIcs(text: string, opts: { channel: IcalChannel }): ParseResult {
    if (typeof text !== "string" || text.trim() === "") throw new IcalParseError("La respuesta está vacía");
    const body = text.replace(/^\uFEFF/, "").replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "");
    const lines = body.split("\n");

    // Estructura: calendario completo (rechaza HTML de error, JSON y descargas truncadas).
    const upper = lines.map((l) => l.trim().toUpperCase());
    if (!upper.includes("BEGIN:VCALENDAR")) throw new IcalParseError("La respuesta no es un calendario iCal válido");
    if (!upper.includes("END:VCALENDAR")) throw new IcalParseError("El calendario descargado está incompleto (truncado)");
    const begins = upper.filter((l) => l === "BEGIN:VEVENT").length;
    const ends = upper.filter((l) => l === "END:VEVENT").length;
    if (begins !== ends) throw new IcalParseError("El calendario descargado está incompleto (evento sin cerrar)");
    if (begins > LIMITS.maxEvents) throw new IcalParseError(`El calendario tiene demasiados eventos (${begins})`);

    const warnings: string[] = [];
    const warn = (w: string) => { if (warnings.length < MAX_WARNINGS) warnings.push(w); };
    const stats: ParseStats = { total: 0, imported: 0, cancelledInFeed: 0, placeholders: 0, own: 0, transparent: 0, recurring: 0, overrides: 0, invalid: 0 };

    type Raw = { uid: string | null; start: Prop | null; end: Prop | null; duration: string | null; summary: string; status: string; transp: string; rrule: boolean; recId: boolean };
    const raws: Raw[] = [];
    let cur: Raw | null = null;
    for (const line of lines) {
        const t = line.trim();
        if (t.toUpperCase() === "BEGIN:VEVENT") { cur = { uid: null, start: null, end: null, duration: null, summary: "", status: "", transp: "", rrule: false, recId: false }; continue; }
        if (t.toUpperCase() === "END:VEVENT") { if (cur) raws.push(cur); cur = null; continue; }
        if (!cur) continue;
        const p = parseLine(line);
        if (!p) continue;
        switch (p.name) {
            case "UID": cur.uid = p.value.trim() || null; break;
            case "DTSTART": cur.start = p; break;
            case "DTEND": cur.end = p; break;
            case "DURATION": cur.duration = p.value; break;
            case "SUMMARY": cur.summary = p.value.trim().toLowerCase(); break;
            case "STATUS": cur.status = p.value.trim().toUpperCase(); break;
            case "TRANSP": cur.transp = p.value.trim().toUpperCase(); break;
            case "RRULE": cur.rrule = true; break;
            case "RECURRENCE-ID": cur.recId = true; break;
        }
    }

    type Cand = { uid: string | null; start_date: string; end_date: string };
    const cands: Cand[] = [];
    for (const r of raws) {
        stats.total++;
        const uidLower = (r.uid ?? "").toLowerCase();
        if (uidLower.endsWith("@" + OWN_UID_DOMAIN)) { stats.own++; continue; }
        if (r.status === "CANCELLED") { stats.cancelledInFeed++; continue; }
        if (r.transp === "TRANSPARENT") { stats.transparent++; continue; }
        if (opts.channel === "airbnb" && AIRBNB_PLACEHOLDERS.has(r.summary)) { stats.placeholders++; continue; }
        if (r.recId) { stats.overrides++; warn("Se ignoró una excepción de evento recurrente (RECURRENCE-ID): no está soportada"); continue; }
        if (r.rrule) { stats.recurring++; warn("Hay un evento recurrente (RRULE): solo se importa su primera ocurrencia"); }

        const s = r.start ? parseIcsDate(r.start.value) : null;
        if (!s) { stats.invalid++; warn("Evento sin fecha de inicio válida: omitido"); continue; }
        let endDate: string | null = null;
        if (r.end) {
            const e = parseIcsDate(r.end.value);
            if (!e) { stats.invalid++; warn("Evento con fecha de término inválida: omitido"); continue; }
            endDate = e.date;
            // Evento con hora que termina el mismo día (o antes): ocupa al menos ese día.
            if (s.hasTime && endDate <= s.date) endDate = addDays(s.date, 1);
        } else if (r.duration) {
            const days = parseDurationDays(r.duration);
            if (days === null || days < 1) { stats.invalid++; warn("Evento con duración no soportada: omitido"); continue; }
            endDate = addDays(s.date, days);
        } else {
            endDate = addDays(s.date, 1); // RFC 5545: sin DTEND y con DATE dura 1 día
        }
        if (endDate <= s.date) { stats.invalid++; warn("Evento con término anterior o igual al inicio: omitido"); continue; }
        if (diffDays(s.date, endDate) > LIMITS.maxSpanDays) { stats.invalid++; warn("Evento con duración excesiva: omitido"); continue; }
        cands.push({ uid: r.uid, start_date: s.date, end_date: endDate });
    }

    // Clave estable por evento. UID repetido en el mismo feed (frecuente en cambios de reserva): se distingue por sus fechas.
    const uidCount = new Map<string, number>();
    for (const c of cands) if (c.uid) uidCount.set(c.uid, (uidCount.get(c.uid) ?? 0) + 1);
    const seen = new Set<string>();
    const events: IcalEvent[] = [];
    for (const c of cands) {
        const base = c.uid ?? `nouid:${c.start_date}_${c.end_date}`;
        let key = c.uid && (uidCount.get(c.uid) ?? 0) > 1 ? `${c.uid}#${c.start_date}_${c.end_date}` : base;
        key = key.slice(0, 512);
        if (seen.has(key)) continue; // duplicado exacto
        seen.add(key);
        events.push({ uid: key, start_date: c.start_date, end_date: c.end_date });
    }
    stats.imported = events.length;
    return { events, warnings, stats };
}

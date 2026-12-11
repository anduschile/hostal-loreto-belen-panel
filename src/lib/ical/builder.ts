// LB-35 — Constructor del iCal de EXPORTACIÓN. Módulo PURO. Solo publica fechas de ocupación:
// ningún nombre, teléfono, correo, importe, nota ni código de reserva. El UID usa solo el id interno numérico.
import { EXPORT_SUMMARY, OWN_UID_DOMAIN } from "./config";

export type ExportEvent = { id: number; check_in: string; check_out: string };

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** RFC 5545 §3.1: líneas de máx. 75 octetos, continuación con CRLF + espacio (sin cortar caracteres UTF-8). */
export function foldLine(line: string): string {
    const enc = new TextEncoder();
    if (enc.encode(line).length <= 75) return line;
    const out: string[] = [];
    let cur = "";
    let curBytes = 0;
    let limit = 75;
    for (const ch of line) {
        const b = enc.encode(ch).length;
        if (curBytes + b > limit) { out.push(cur); cur = ""; curBytes = 0; limit = 74; }
        cur += ch;
        curBytes += b;
    }
    if (cur) out.push(cur);
    return out.join("\r\n ");
}

function stamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

export function buildIcs(events: ExportEvent[], now: Date = new Date()): string {
    const ts = stamp(now);
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Hostal Loreto Belen//Ocupacion iCal 1.0//ES",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:Hostal Loreto Belen - Ocupacion",
        "X-PUBLISHED-TTL:PT1H",
    ];
    for (const e of events) {
        // Defensa en profundidad: solo se escribe lo que cumple el formato exacto (nada del contenido llega a una línea sin validar).
        if (!Number.isSafeInteger(e.id) || e.id <= 0 || !ISO.test(e.check_in) || !ISO.test(e.check_out) || e.check_out <= e.check_in) continue;
        lines.push(
            "BEGIN:VEVENT",
            `UID:lb-res-${e.id}@${OWN_UID_DOMAIN}`,
            `DTSTAMP:${ts}`,
            `DTSTART;VALUE=DATE:${e.check_in.replace(/-/g, "")}`,
            `DTEND;VALUE=DATE:${e.check_out.replace(/-/g, "")}`,
            `SUMMARY:${EXPORT_SUMMARY}`,
            "STATUS:CONFIRMED",
            "TRANSP:OPAQUE",
            "END:VEVENT"
        );
    }
    lines.push("END:VCALENDAR");
    return lines.map(foldLine).join("\r\n") + "\r\n";
}

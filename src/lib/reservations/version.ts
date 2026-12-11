// PANEL-55 · Bloque C — versión de una reserva para la edición con concurrencia optimista.
// La versión es hostal_reservations.updated_at (la base la actualiza en TODA escritura: trigger hostal_touch_reservation_version). El formulario la recibe junto con la
// reserva y la devuelve al guardar (expected_updated_at); la comprobación definitiva es la propia sentencia UPDATE ... WHERE updated_at = <versión> (atómica).
// Este archivo solo tiene reglas puras (sin base ni red) para poder probarlas.

export const VERSION_CONFLICT_CODE = "reservation_version_conflict";
export const VERSION_REQUIRED_CODE = "reservation_version_required";
export const VERSION_CONFLICT_MESSAGE =
    "Esta reserva fue modificada por otra persona (o por otra pantalla) después de que usted abrió el formulario. Sus cambios NO se guardaron. Actualice los datos de la reserva antes de continuar.";

const TS = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** Marca de tiempo → microsegundos desde la época (conserva los 6 decimales de PostgreSQL). null si no es una marca válida. */
export function versionMicros(v: unknown): number | null {
    if (typeof v !== "string") return null;
    const m = TS.exec(v.trim());
    if (!m) return null;
    let tz = m[4];
    if (tz !== "Z") { if (tz.length === 3) tz += ":00"; else if (!tz.includes(":")) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`; }
    const base = Date.parse(`${m[1]}T${m[2]}${tz}`);
    if (Number.isNaN(base)) return null;
    // base está en ms (sin fracción: el texto no se pasó con decimales a Date.parse); ms*1000 + microsegundos del segundo. < 2^53 hasta el año 2255 (sin BigInt: el proyecto compila con un objetivo anterior a ES2020).
    return base * 1000 + Number((m[3] ?? "").padEnd(6, "0"));
}

/** Versión recibida del cliente: cadena de marca de tiempo válida o null (ausente / basura). Se devuelve tal cual (el texto se reenvía a la base sin pasar por Date). */
export function parseExpectedVersion(v: unknown): string | null {
    return versionMicros(v) === null ? null : (v as string).trim();
}

/** ¿Es la misma versión? (compara el instante exacto, sin depender del formato de texto). */
export function sameVersion(a: unknown, b: unknown): boolean {
    const x = versionMicros(a), y = versionMicros(b);
    return x !== null && y !== null && x === y;
}

/** ¿El error de escritura es un conflicto de versión (la base no encontró la fila con esa versión)? */
export function isVersionConflict(err: unknown): boolean {
    const e = err as { code?: string; message?: string } | null;
    return !!e && (e.code === "VERSION_CONFLICT" || /reserva_modificada/.test(String(e.message ?? "")));
}

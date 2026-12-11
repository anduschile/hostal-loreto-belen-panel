// PANEL-57: búsqueda de una reserva por su código en la Lista de Reservas (?buscar=<código>).
// A diferencia del enlace directo del correo (?codigo=, solo solicitudes web pendientes), la búsqueda
// sirve para cualquier reserva, en cualquier estado.

import { isIsoDay } from "./range";

export type CodeSearchTarget = { code: string; check_in: string; check_out: string; status: string | null; source: string | null };

const day = (v: string | null | undefined) => String(v ?? "").slice(0, 10);

/** Normaliza el parámetro: vacío, múltiple o de largo excesivo => null. */
export function parseBuscarParam(v: string | string[] | undefined): string | null {
    const raw = Array.isArray(v) ? v[0] : v;
    const q = String(raw ?? "").trim();
    return q && q.length <= 64 ? q : null;
}

/** Escapa los comodines de LIKE para que el texto buscado se compare literalmente. */
export function escapeLike(q: string): string {
    return q.replace(/[\\%_]/g, (c) => "\\" + c);
}

/**
 * Rango a mostrar para un resultado de búsqueda. Si la URL trae su propio rango (from/to) se respeta;
 * si no, se usa la estadía de la reserva. Sin resultado, no cambia nada.
 */
export function rangeForCodeSearch(
    target: CodeSearchTarget | null,
    urlFrom: string | undefined,
    urlTo: string | undefined,
    fallback: { from: string; to: string }
): { from: string; to: string; highlightCode: string | null } {
    if (!target) return { ...fallback, highlightCode: null };
    if (isIsoDay(urlFrom) && isIsoDay(urlTo)) return { ...fallback, highlightCode: target.code };
    const ci = day(target.check_in);
    const co = day(target.check_out);
    if (!isIsoDay(ci) || !isIsoDay(co)) return { ...fallback, highlightCode: target.code };
    return { from: ci, to: co, highlightCode: target.code };
}

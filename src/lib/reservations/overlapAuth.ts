// Autorización de solape (excepción administrativa) — LB-COT-02 migración 03.
//
// Qué es: cuando un SUPERADMIN autoriza dejar una reserva solapada, la ruta del servidor deja constancia en dos columnas
// (overlap_authorized_by / overlap_authorized_at). El trigger de inventario de la base solo honra esa excepción si la escritura
// trae una autorización NUEVA, y la conversión de cotizaciones nunca puede usarla.
//
// Reglas de este módulo:
//  - La autorización SOLO se construye en el servidor, a partir del rol leído de la sesión (ver overlapGuard.ts).
//  - El navegador no puede aportarla: mapToDb() no copia esas claves y los esquemas Zod descartan claves desconocidas.
//  - Si las columnas aún no existen (migración 03 sin aplicar), la escritura se reintenta sin ellas: el código puede publicarse
//    antes o después de la migración.

export type OverlapAuthorization = { by: string; at: string };

/** Construye la autorización con quien la dio (correo del superadmin) y el instante actual. */
export function makeOverlapAuthorization(by: string, now: Date = new Date()): OverlapAuthorization {
    return { by: String(by).slice(0, 200), at: now.toISOString() };
}

/** Agrega las columnas de autorización a un payload de escritura (sin mutar el original). */
export function withOverlapAuth<T extends object>(payload: T, auth?: OverlapAuthorization | null): T & { overlap_authorized_by?: string; overlap_authorized_at?: string } {
    return auth ? { ...payload, overlap_authorized_by: auth.by, overlap_authorized_at: auth.at } : payload;
}

/** ¿El error de la base indica que las columnas de autorización todavía no existen? */
export function isMissingAuthColumn(error: { message?: string } | null | undefined): boolean {
    const m = String(error?.message ?? "");
    return /overlap_authorized/i.test(m) && /(column|schema cache|does not exist|could not find)/i.test(m);
}

/**
 * Ejecuta una escritura con la autorización y, si las columnas no existen, la repite sin ella (sin trigger no hay nada que autorizar).
 * `write(extra)` debe devolver { data, error } como el cliente de Supabase.
 */
export async function writeWithOverlapAuth<R extends { error: { message?: string } | null }>(auth: OverlapAuthorization | null | undefined, write: (extra: OverlapAuthorization | null) => PromiseLike<R>): Promise<R> {
    const first = await write(auth ?? null);
    if (auth && isMissingAuthColumn(first.error)) return write(null);
    return first;
}

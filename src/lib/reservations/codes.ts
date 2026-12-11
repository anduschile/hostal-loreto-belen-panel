// PANEL-61: código de las reservas manuales (R + AAAAMMDDHHMMSS UTC + 3 dígitos aleatorios) y reintento ante colisión.
//
// Antes el código era solo «R» + el instante en segundos: dos altas dentro del mismo segundo producían el mismo código y la segunda fallaba
// con 23505 (índice único hostal_reservations_code_key) → HTTP 400. Ahora el sufijo aleatorio (criptográfico, solo servidor) reparte las altas
// simultáneas en 1000 códigos por segundo y, si aun así dos coinciden, se reintenta con un código nuevo (acotado).
// El índice UNIQUE se mantiene: es la garantía real; este módulo solo evita llegar a él.
import { randomInt } from "node:crypto";

export const CODE_MAX_ATTEMPTS = 5;

/** Mismo prefijo y sello que los códigos históricos; el sufijo de 3 dígitos es nuevo (como el de las solicitudes web: W + sello + 3 dígitos). */
export function generateReservationCode(now: Date = new Date(), rnd: () => number = () => randomInt(0, 1000)): string {
    const stamp = now.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    return `R${stamp}${String(rnd()).padStart(3, "0")}`;
}

// Estado del proceso: dentro de un mismo segundo no se entrega dos veces el mismo código (garantía total en una instancia).
// Entre instancias distintas (serverless) solo queda el azar de 1/1000 por par, cubierto por el reintento de writeWithUniqueCode.
let issuedStamp = "";
const issued = new Set<string>();

/** Código nuevo, distinto de todos los entregados por este proceso en el mismo segundo. */
export function nextReservationCode(now: Date = new Date(), rnd: () => number = () => randomInt(0, 1000)): string {
    for (let i = 0; i < 5000; i++) {
        const code = generateReservationCode(now, rnd);
        const stamp = code.slice(1, 15);
        if (stamp !== issuedStamp) { issuedStamp = stamp; issued.clear(); }
        if (!issued.has(code)) { issued.add(code); return code; }
    }
    // Segundo agotado (1000 códigos): se usa el segundo siguiente.
    return nextReservationCode(new Date(now.getTime() + 1000), rnd);
}

type DbErr = { code?: string; message?: string; details?: string } | null | undefined;

/**
 * true SOLO para una violación de unicidad del código (23505 sobre hostal_reservations_code_key / «Key (code)=»).
 * Otros 23505 (p. ej. clave de idempotencia) y otros errores (23P01 habitación ocupada, 42501, etc.) NO cuentan.
 */
export function isCodeCollision(err: unknown): boolean {
    const e = err as DbErr;
    if (!e || e.code !== "23505") return false;
    const text = `${e.message ?? ""} ${e.details ?? ""}`;
    return /hostal_reservations_code_key/.test(text) || /Key \(code\)=/.test(text);
}

export type WriteResult<T> = { data: T | null; error: (NonNullable<DbErr> & { message: string }) | null };

/**
 * Ejecuta la escritura (una sola sentencia atómica por intento: si falla no queda nada escrito) con un código generado y, solo si el fallo
 * es una colisión del código, la repite con otro código hasta `maxAttempts`. Cualquier otro error se devuelve tal cual, sin reintentar.
 */
export async function writeWithUniqueCode<T>(
    write: (code: string) => PromiseLike<WriteResult<T>>,
    opts: { generate?: () => string; maxAttempts?: number } = {}
): Promise<WriteResult<T> & { attempts: number }> {
    const generate = opts.generate ?? (() => nextReservationCode());
    const max = Math.max(1, opts.maxAttempts ?? CODE_MAX_ATTEMPTS);
    let last: WriteResult<T> = { data: null, error: null };
    for (let attempt = 1; attempt <= max; attempt++) {
        last = await write(generate());
        if (!last.error || !isCodeCollision(last.error)) return { ...last, attempts: attempt };
    }
    return { ...last, attempts: max };
}

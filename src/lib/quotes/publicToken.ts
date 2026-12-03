// LB-COT-02 — Tokens de acceso público a una cotización (módulo sin base de datos ni red).
//
// Diseño:
//  - El token es 32 bytes aleatorios del CSPRNG (256 bits), en base64url. Va SOLO en el enlace del correo.
//  - En la base solo se guarda su hash SHA-256 (hex). Con 256 bits de entropía basta un hash rápido (no hace falta bcrypt).
//  - Cada token queda ligado a una VERSIÓN concreta de la cotización (hash del contenido comercial): si el contenido cambia,
//    el enlace deja de ser válido. Tiene vigencia propia, puede revocarse y registra su uso.
//  - Nunca se usa el id/número correlativo de la cotización como mecanismo de acceso.
//  - El token jamás debe escribirse en logs, analítica ni mensajes de error.

import { createHash, randomBytes } from "node:crypto";
import { todayInChile } from "./stateMachine";

export const TOKEN_BYTES = 32;
/** Largo exacto de un token válido en base64url sin relleno (32 bytes → 43 caracteres). */
export const TOKEN_LENGTH = 43;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Genera un token nuevo. `random` es inyectable solo para pruebas. */
export function generateToken(random: (n: number) => Buffer = randomBytes): string {
    // base64 → base64url a mano: el polyfill de Buffer del navegador (pantallas de demostración) no conoce "base64url"
    return random(TOKEN_BYTES).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** ¿Tiene la forma de un token? Descarta basura antes de consultar la base. No prueba que exista. */
export function isWellFormedToken(t: unknown): t is string {
    return typeof t === "string" && TOKEN_RE.test(t);
}

/** Hash que se almacena. `pepper` opcional (secreto del servidor) para que un volcado de la tabla no sirva por sí solo. */
export function hashToken(token: string, pepper = ""): string {
    return createHash("sha256").update(pepper).update("\u0000").update(token).digest("hex");
}

/** Comparación de hashes en tiempo constante. */
export function hashesEqual(a: string, b: string): boolean {
    // XOR acumulado (tiempo constante respecto al contenido). No usa timingSafeEqual: el polyfill de crypto del navegador
    // (pantallas de demostración) no lo trae.
    if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

/**
 * Huella de la versión comercial de una cotización: lo que el cliente ve y acepta. Excluye estado, fechas de envío y
 * datos de contacto (cambiarlos no altera lo aceptado). Serialización canónica (claves ordenadas) para que sea estable.
 */
export function quoteVersionHash(q: {
    number: number;
    company_name: string;
    check_in: string;
    check_out: string;
    lines: unknown;
    discount_type: string;
    discount_value: number;
    gross: number;
    discount: number;
    net: number;
    iva: number;
    total: number;
    valid_until: string | null;
    conditions: string | null;
}): string {
    const canon = (v: unknown): unknown =>
        Array.isArray(v) ? v.map(canon)
        : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v ?? null;
    return createHash("sha256").update(JSON.stringify(canon({
        number: q.number, company_name: q.company_name, check_in: q.check_in, check_out: q.check_out, lines: q.lines,
        discount_type: q.discount_type, discount_value: q.discount_value, gross: q.gross, discount: q.discount, net: q.net,
        iva: q.iva, total: q.total, valid_until: q.valid_until, conditions: q.conditions,
    }))).digest("hex");
}

/** Fila de la tabla futura hostal_quote_access_tokens. */
export type QuoteTokenRecord = {
    id: number;
    quote_id: number;
    token_hash: string;
    version_hash: string;
    expires_at: string; // ISO
    revoked_at: string | null;
    used_at: string | null; // se marca al registrar una decisión; un token no sirve para decidir dos veces
};

export type TokenCheck =
    | { ok: true; reason?: undefined }
    | { ok: false; reason: "no_encontrado" | "expirado" | "revocado" | "version_distinta" | "ya_usado" };

/**
 * Evalúa un registro de token. Orden deliberado: revocado y versión se comprueban antes que la expiración para no
 * revelar nada distinto a quien no debería ver la cotización. `forDecision` exige además que no se haya usado.
 * (La página puede seguir MOSTRANDO una respuesta ya registrada con un token usado; solo la decisión se bloquea.)
 */
export function checkToken(
    rec: QuoteTokenRecord | null,
    currentVersionHash: string,
    now: Date = new Date(),
    opts: { forDecision?: boolean } = {},
): TokenCheck {
    if (!rec) return { ok: false, reason: "no_encontrado" };
    if (rec.revoked_at) return { ok: false, reason: "revocado" };
    if (!hashesEqual(rec.version_hash, currentVersionHash)) return { ok: false, reason: "version_distinta" };
    if (new Date(rec.expires_at).getTime() <= now.getTime()) return { ok: false, reason: "expirado" };
    if (opts.forDecision && rec.used_at) return { ok: false, reason: "ya_usado" };
    return { ok: true };
}

/**
 * Vencimiento del token: el INSTANTE en que termina el último día válido de la cotización en hora de Chile
 * (medianoche del día siguiente, con el horario de verano/invierno correcto). `valid_until` es el último día válido inclusive.
 */
export function tokenExpiry(validUntil: string): string {
    const day = validUntil.slice(0, 10);
    const next = new Date(day + "T00:00:00Z");
    next.setUTCDate(next.getUTCDate() + 1);
    const nextDay = next.toISOString().slice(0, 10);
    // Chile es UTC−3 (verano) o UTC−4 (invierno): medianoche local = 03:00Z o 04:00Z del día siguiente.
    const c03 = new Date(nextDay + "T03:00:00Z");
    return (todayInChile(c03) === nextDay ? c03 : new Date(nextDay + "T04:00:00Z")).toISOString();
}

/** URL del enlace. Solo token en la ruta; sin correo, nombre, empresa ni número en la URL. */
export function buildReviewUrl(baseUrl: string, token: string): string {
    return `${baseUrl.replace(/\/+$/, "")}/cotizacion/${token}`;
}

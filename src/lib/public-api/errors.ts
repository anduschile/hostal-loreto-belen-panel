// Mapeo de errores de la base a respuestas HTTP. Nunca se devuelve el mensaje crudo.

export type PublicApiError = { status: number; error: string };

const KNOWN: { token: string; status: number; error: string }[] = [
    { token: "NO_DISPONIBLE", status: 409, error: "no_disponible" },
    { token: "FECHAS_INVALIDAS", status: 400, error: "fechas_invalidas" },
    { token: "ESTADIA_MUY_LARGA", status: 400, error: "estadia_muy_larga" },
    { token: "TIPO_INVALIDO", status: 400, error: "tipo_invalido" },
    { token: "DATOS_INVALIDOS", status: 400, error: "datos_invalidos" },
    { token: "DEMASIADAS_SOLICITUDES", status: 429, error: "demasiadas_solicitudes" },
    // WEB-67A Fase 5D: la tarifa vigente cambió respecto a la que el cliente aceptó.
    { token: "RATE_CHANGED", status: 409, error: "rate_changed" },
    // Defensa en profundidad: la base vuelve a exigir una tarifa aceptada aunque el esquema
    // Zod ya la haga obligatoria antes de llegar aquí.
    { token: "TARIFA_NO_ACEPTADA", status: 400, error: "tarifa_no_aceptada" },
    // El tipo de habitación no tiene ninguna tarifa pública configurada hoy. Nombre elegido a
    // propósito para no compartir subcadena con NO_DISPONIBLE (que es de disponibilidad de
    // habitación, no de tarifa): un msg.includes() ingenuo los confundiría si no fuera así.
    { token: "TARIFA_PUBLICA_NO_CONFIGURADA", status: 503, error: "tarifa_no_disponible" },
];

export const GENERIC_ERROR: PublicApiError = { status: 500, error: "error_interno" };

/** Traduce el mensaje de un error de la base (RAISE EXCEPTION) a estado y código cortos. */
export function mapDbError(message: string | null | undefined): PublicApiError {
    const msg = String(message ?? "");
    for (const k of KNOWN) {
        if (msg.includes(k.token)) return { status: k.status, error: k.error };
    }
    return GENERIC_ERROR;
}

/** Detalle estructurado que acompaña a RATE_CHANGED (RAISE EXCEPTION ... USING DETAIL = <json>). */
export type RateChangedDetail = { nightly_rate_clp: number; nights: number; total_price_clp: number };

/**
 * Interpreta `error.details` de un error RATE_CHANGED. Nunca fabrica datos: ante cualquier
 * forma inesperada o valor no positivo devuelve null, y el llamador responde sin esos campos
 * en vez de arriesgar un precio incorrecto.
 */
export function parseRateChangedDetail(details: string | null | undefined): RateChangedDetail | null {
    if (typeof details !== "string" || details.trim() === "") return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(details);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const { nightly_rate_clp, nights, total_price_clp } = parsed as Record<string, unknown>;
    const rate = Number(nightly_rate_clp);
    const n = Number(nights);
    const total = Number(total_price_clp);
    if (!Number.isFinite(rate) || rate <= 0 || !Number.isInteger(n) || n <= 0 || !Number.isFinite(total) || total <= 0) {
        return null;
    }
    return { nightly_rate_clp: Math.round(rate), nights: n, total_price_clp: Math.round(total) };
}

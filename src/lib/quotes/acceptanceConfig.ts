// LB-COT-02 — Banderas de activación. TODO cerrado por omisión.
//  · QUOTE_ACCEPTANCE_ENABLED=1 (+ QUOTE_TOKEN_PEPPER ≥ 16 caracteres): emite enlaces en los correos, sirve la página real
//    y acepta decisiones por POST. Requiere haber aplicado las migraciones 01-03 (hoy NO aplicadas).
//  · QUOTE_CONVERSION_ENABLED=1: habilita la conversión supervisada a reservas. Nunca automática.
//  · QUOTE_PUBLIC_DEMO=1: página con datos FICTICIOS. Solo fuera de producción (NODE_ENV y VERCEL_ENV): no puede activarse
//    por accidente en el despliegue real aunque alguien copie la variable.
export type Env = Record<string, string | undefined>;

export function acceptanceEnabled(env: Env = process.env): boolean {
    return env.QUOTE_ACCEPTANCE_ENABLED === "1" && (env.QUOTE_TOKEN_PEPPER ?? "").length >= 16;
}
export function conversionEnabled(env: Env = process.env): boolean {
    return env.QUOTE_CONVERSION_ENABLED === "1";
}
export function demoEnabled(env: Env = process.env): boolean {
    return env.QUOTE_PUBLIC_DEMO === "1" && env.NODE_ENV !== "production" && env.VERCEL_ENV !== "production";
}

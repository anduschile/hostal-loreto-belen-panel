// LB-EMP-02A — Configuración operativa del control documental. TODO cerrado por omisión.
//  · LB_EMP_DOC_CONTROL=1 activa: bloque del dashboard, comprobación en check-out y gestión documental.
//    Requiere haber aplicado la migración E01 (hoy NO aplicada en producción).
//  · HOSTAL_CHECKOUT_TIME (HH:MM, por omisión 11:00): hora de salida del hostal. El PDF de cotización (COT-0022) indica
//    «Check-out: hasta las 11:00 hrs». Sigue siendo configurable (no existe un ajuste en la base).
export type Env = Record<string, string | undefined>;

/** Zona horaria operativa de ESTE módulo: Magallanes (UTC-3 todo el año). Nunca la del navegador ni la del servidor.
 *  Solo rige el control documental: el resto del sistema conserva sus propias funciones horarias. */
export const HOSTAL_TZ = "America/Punta_Arenas";

/** Hora de salida por omisión (la que indica el PDF de cotización). */
export const DEFAULT_CHECKOUT_TIME = "11:00";

/** Umbrales PROPUESTOS (no confirmados): aviso preventivo 48 h y prioritario 24 h antes de la salida. */
export const DOC_THRESHOLDS = { preventiveHours: 48, priorityHours: 24 } as const;

export function docControlEnabled(env: Env = process.env): boolean {
    return env.LB_EMP_DOC_CONTROL === "1";
}

export function checkoutTime(env: Env = process.env): string {
    const v = (env.HOSTAL_CHECKOUT_TIME ?? "").trim();
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : DEFAULT_CHECKOUT_TIME;
}

// LB-35 — Configuración de la sincronización iCal con Booking y Airbnb. TODO cerrado por omisión.
//  · LB_ICAL_SYNC=1 activa: página de administración, importación, exportación y sincronización programada.
//    Requiere haber aplicado la migración 20261207120000_lb35_ical_sync.sql (hoy NO aplicada en ningún proyecto).
//  · ICAL_CRON_TOKEN (o CRON_SECRET de Vercel), mínimo 24 caracteres: credencial del endpoint de sincronización programada.
//    Sin ella el endpoint programado queda deshabilitado.
export type Env = Record<string, string | undefined>;

export const ICAL_CHANNELS = ["booking", "airbnb"] as const;
export type IcalChannel = (typeof ICAL_CHANNELS)[number];

export const CHANNEL_LABEL: Record<IcalChannel, string> = { booking: "Booking.com", airbnb: "Airbnb" };

export function isIcalChannel(v: unknown): v is IcalChannel {
    return typeof v === "string" && (ICAL_CHANNELS as readonly string[]).includes(v);
}

/** Zona horaria operativa (Magallanes, UTC-3 todo el año): la misma que usa la migración para «hoy». */
export const HOSTAL_TZ = "America/Punta_Arenas";

/** Dominio (no resoluble) de los UID que publicamos. Un evento entrante con este dominio es nuestro: se descarta (anti-ciclo). */
export const OWN_UID_DOMAIN = "hostal-loreto-belen.ical.invalid";

/** Texto único de los eventos exportados: nunca nombres, teléfonos ni notas. */
export const EXPORT_SUMMARY = "No disponible";

export const LIMITS = {
    maxBytes: 2 * 1024 * 1024, // tamaño máximo de un feed descargado
    timeoutMs: 15_000, // tiempo máximo de descarga (incluye redirecciones de una misma petición)
    maxRedirects: 3,
    maxEvents: 5000,
    maxSpanDays: 800, // un único bloqueo más largo que esto se considera inválido
    maxUrlLength: 2048,
    cronMinAgeMinutes: 10, // la programada no vuelve a sincronizar un calendario sincronizado hace menos
    cronBudgetMs: 50_000, // presupuesto de tiempo de una corrida programada (Vercel: maxDuration 60 s)
} as const;

export function icalEnabled(env: Env = process.env): boolean {
    return env.LB_ICAL_SYNC === "1";
}

/** Credencial del endpoint programado, o null si falta/es débil (endpoint deshabilitado). */
export function cronToken(env: Env = process.env): string | null {
    for (const v of [env.ICAL_CRON_TOKEN, env.CRON_SECRET]) {
        const t = (v ?? "").trim();
        if (t.length >= 24) return t;
    }
    return null;
}

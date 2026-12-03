// LB-COT-02 — Vista pública y decisión del cliente sobre una cotización (lógica PURA con dependencias inyectadas).
//
// NADA aquí está conectado a Supabase ni a una ruta real: `PublicQuoteStore` es una interfaz que hoy solo implementan
// las pruebas y los datos ficticios. La implementación real (compare-and-set en base de datos) está diseñada en
// docs/LB-COT-02_cotizaciones_reservas.md §4 y §7.
//
// Garantías de diseño:
//  - Una lectura (GET / render de la página) jamás cambia nada: `buildPublicQuoteView` es una función pura.
//  - La decisión exige POST, token bien formado, vigente, no revocado, de la versión actual y sin usar.
//  - Repetir la misma decisión es idempotente (devuelve «ya respondida», sin duplicar eventos ni reservas).
//  - La vista pública NO incluye correo, RUT, nombres de pasajeros ni identificadores internos.

import {
    OCCUPANCY_LABELS,
    describeLine,
    discountLabel,
    formatDateDMY,
    formatQuoteCode,
    normalizeDiscountType,
    stayText,
    type Occupancy,
    type QuoteStatus,
} from "./calc";
import { checkToken, hashToken, isWellFormedToken, quoteVersionHash, type QuoteTokenRecord } from "./publicToken";
import { effectiveStatus, transitionCommercial } from "./stateMachine";
import { buildReservationPlan } from "./conversion";
import type { QuoteRow } from "./service";

export type PublicDecision = "aceptar" | "rechazar";

/** Qué muestra la página. `pendiente` = vigente y sin respuesta (única que muestra los botones). */
export type PublicQuoteState = "pendiente" | "aceptada" | "rechazada" | "vencida" | "no_disponible";

export type PublicQuoteView = {
    state: PublicQuoteState;
    code: string;
    company_name: string;
    stay: string;
    lines: { occupancy: string; rooms: number; nights: number; when: string; subtotal: number; /** noches (ISO) cuando no son un rango continuo: se listan una a una */ dates: string[] }[];
    discount: { label: string; amount: number } | null;
    gross: number;
    net: number;
    iva: number;
    total: number;
    valid_until: string | null;
    valid_until_label: string | null;
    conditions: string[];
    /** Texto que se muestra tras aceptar. NUNCA afirma que existe una reserva confirmada. */
    acceptance_note: string;
    /**
     * Etapa del alojamiento (solo con la cotización aceptada). Se distinguen tres cosas:
     *  - «aceptada» (state) + lodging «pendiente_asignacion»: el cliente aceptó; NO hay habitaciones asignadas ni reserva.
     *  - lodging «asignado»: ya existen reservas vinculadas, aún sin confirmación final del hostal.
     *  - lodging «confirmado»: TODAS las reservas vinculadas están efectivamente confirmadas.
     */
    lodging: "pendiente_asignacion" | "asignado" | "confirmado" | null;
};

const CONFIRMED_RESERVATION = new Set(["confirmed", "checked_in", "checked_out"]);

export const ACCEPTANCE_NOTE =
    "Registramos su aceptación comercial. Esto NO es todavía una reserva confirmada: nuestro equipo asignará las habitaciones y se pondrá en contacto para confirmar.";

type ViewQuote = Partial<Pick<QuoteRow, "conversion_status">> & Pick<QuoteRow, "number" | "company_name" | "check_in" | "check_out" | "lines" | "discount_type" | "discount_value" | "discount_label" | "gross" | "discount" | "net" | "iva" | "total" | "valid_until" | "conditions" | "status">;

/** Vista mínima y segura para el cliente. `subtotal` por línea se toma de lo guardado (no se recalcula con tarifas vigentes). */
export function buildPublicQuoteView(q: ViewQuote, lineSubtotals: number[], now: Date = new Date(), opts: { reservationStatuses?: string[] } = {}): PublicQuoteView {
    const st: QuoteStatus = effectiveStatus(q, now);
    const state: PublicQuoteState = st === "enviada" ? "pendiente" : st === "aceptada" ? "aceptada" : st === "rechazada" ? "rechazada" : st === "vencida" ? "vencida" : "no_disponible"; // borrador: no visible
    const hasDiscount = normalizeDiscountType(q.discount_type) !== "ninguno" && q.discount > 0;
    return {
        state,
        code: formatQuoteCode(q.number),
        company_name: q.company_name,
        stay: stayText(q.lines, q.check_in, q.check_out).text,
        lines: q.lines.map((l, i) => ({
            occupancy: OCCUPANCY_LABELS[l.occupancy as Occupancy] ?? String(l.occupancy),
            rooms: l.rooms,
            nights: Array.isArray(l.dates) && l.dates.length ? l.dates.length : l.nights,
            when: describeLine(l, q.check_in, q.check_out),
            subtotal: lineSubtotals[i] ?? 0,
            dates: Array.isArray(l.dates) ? l.dates.map((d) => String(d).slice(0, 10)) : [],
        })),
        discount: hasDiscount ? { label: discountLabel(q.discount_type, q.discount_value, q.discount_label), amount: q.discount } : null,
        gross: q.gross,
        net: q.net,
        iva: q.iva,
        total: q.total,
        valid_until: q.valid_until,
        valid_until_label: q.valid_until ? formatDateDMY(q.valid_until) : null,
        conditions: (q.conditions || "").split("\n").map((c) => c.trim()).filter(Boolean),
        acceptance_note: ACCEPTANCE_NOTE,
        lodging: state !== "aceptada" ? null : lodgingStage(q, opts.reservationStatuses),
    };
}

const CANCELLED_RESERVATION = new Set(["cancelled", "cancelada", "rechazada"]);

/** Cuántas reservas generó (o debió generar) la conversión: una por habitación y tramo, según la cotización guardada. */
function expectedReservations(q: ViewQuote): number {
    return buildReservationPlan({ ...(q as any), id: 0, company_id: null }, { requireAccepted: false }).items.length;
}

/**
 * «Confirmado» exige que TODAS las reservas que debía generar la conversión existan y estén confirmadas. Una reserva vinculada
 * cancelada o ELIMINADA (ya no aparece) jamás deja mostrar alojamiento confirmado; si no queda ninguna vigente, no hay alojamiento asignado.
 */
function lodgingStage(q: ViewQuote, statuses?: string[]): PublicQuoteView["lodging"] {
    if (q.conversion_status !== "reservas_generadas") return "pendiente_asignacion"; // incluye conflicto: el cliente no ve detalles internos
    if (!statuses) return "asignado";
    const live = statuses.map((s) => String(s).trim().toLowerCase()).filter((s) => !CANCELLED_RESERVATION.has(s));
    if (live.length === 0) return "pendiente_asignacion";
    if (live.length >= expectedReservations(q) && live.every((s) => CONFIRMED_RESERVATION.has(s))) return "confirmado";
    return "asignado";
}

// ---------------------------------------------------------------------------
// Decisión
// ---------------------------------------------------------------------------

export const MAX_REASON_CHARS = 500;

/** Motivo de rechazo: texto plano, sin caracteres de control, recortado. Vacío → null. */
export function sanitizeReason(v: unknown): string | null {
    if (typeof v !== "string") return null;
    // eslint-disable-next-line no-control-regex
    const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "").trim().slice(0, MAX_REASON_CHARS);
    return t || null;
}

export type DecisionOutcome =
    | { result: "registrada"; decision: PublicDecision; conversion: "pendiente_asignacion" | "sin_reservas"; quote_id?: number; reason?: string | null }
    | { result: "ya_respondida"; decision: PublicDecision } // incluye el reintento idéntico (idempotente)
    | { result: "vencida" }
    | { result: "conflicto" } // la cotización cambió/ fue retirada: no se puede decidir sobre esta versión
    | { result: "invalida" } // token mal formado, desconocido, revocado o expirado: respuesta deliberadamente genérica
    | { result: "limitada" }; // demasiadas solicitudes

/** Lo que necesita el proceso de decisión. Implementaciones: memoria (pruebas/ficticio). La real se diseñará sobre Supabase. */
export interface PublicQuoteStore {
    findTokenByHash(hash: string): Promise<QuoteTokenRecord | null>;
    getQuote(quoteId: number): Promise<QuoteRow | null>;
    /**
     * COMPARE-AND-SET atómico: aplica la decisión solo si la cotización sigue `enviada` y el token sin usar.
     * Devuelve false si otra petición ganó la carrera. Debe escribir estado + evento + uso del token en UNA transacción.
     */
    recordDecision(args: {
        quoteId: number; tokenId: number; tokenHash: string; versionHash: string; decision: PublicDecision; reason: string | null; at: string;
        conversion: "pendiente_asignacion" | "sin_reservas";
        /** Huellas (hash) de IP y agente de usuario: nunca valores en claro. */
        origin: { ip_hash?: string; ua_hash?: string };
    }): Promise<boolean>;
    /** Decisión ya registrada (para repetir la respuesta de forma idempotente). */
    getRecordedDecision(quoteId: number): Promise<PublicDecision | null>;
    /** Estados de las reservas vinculadas (solo para distinguir «asignado» de «confirmado»). Opcional. */
    getReservationStatuses?(quoteId: number): Promise<string[]>;
}

export type DecisionDeps = {
    store: PublicQuoteStore;
    now?: () => Date;
    pepper?: string;
    /** Límite de abuso por clave (IP/huella). Devuelve false si se excedió. Opcional; en producción es obligatorio. */
    allow?: (key: string) => Promise<boolean>;
    /** `mode` del ajuste del cotizador: «automatico» solo ADELANTA el intento de conversión; nunca lo exige (ver §7). */
    conversionOnAccept?: "pendiente_asignacion" | "sin_reservas";
};

/**
 * Procesa la decisión de un cliente. No lee ni escribe nada fuera de `deps.store`. No revela por qué un token es inválido.
 * `limitKey` es una clave de abuso ya anonimizada (p. ej. hash de IP), jamás un dato personal en claro.
 */
export async function processPublicDecision(
    deps: DecisionDeps,
    input: { token: unknown; decision: unknown; reason?: unknown; limitKey?: string; origin?: { ip_hash?: string; ua_hash?: string } },
): Promise<DecisionOutcome> {
    const now = (deps.now ?? (() => new Date()))();
    if (deps.allow && !(await deps.allow(input.limitKey ?? "anon"))) return { result: "limitada" };
    if (input.decision !== "aceptar" && input.decision !== "rechazar") return { result: "invalida" };
    if (!isWellFormedToken(input.token)) return { result: "invalida" };
    const decision: PublicDecision = input.decision;

    const rec = await deps.store.findTokenByHash(hashToken(input.token, deps.pepper ?? ""));
    if (!rec) return { result: "invalida" };
    const quote = await deps.store.getQuote(rec.quote_id);
    if (!quote) return { result: "invalida" };

    // Si ya hay respuesta, se informa (idempotente) aunque el token figure usado.
    if (quote.status === "aceptada" || quote.status === "rechazada") {
        const recorded = (await deps.store.getRecordedDecision(quote.id)) ?? (quote.status === "aceptada" ? "aceptar" : "rechazar");
        return { result: "ya_respondida", decision: recorded };
    }

    const versionNow = quoteVersionHash(quote);
    const chk = checkToken(rec, versionNow, now, { forDecision: true });
    if (!chk.ok) {
        if (chk.reason === "version_distinta") return { result: "conflicto" };
        if (chk.reason === "ya_usado") return { result: "ya_respondida", decision: (await deps.store.getRecordedDecision(quote.id)) ?? decision };
        return { result: "invalida" };
    }

    const t = transitionCommercial(quote, { type: decision === "aceptar" ? "aceptar" : "rechazar", actor: "cliente" }, now);
    if (!t.ok) {
        if (effectiveStatus(quote, now) === "vencida") return { result: "vencida" };
        return { result: "conflicto" };
    }

    const conversion = decision === "aceptar" ? deps.conversionOnAccept ?? "pendiente_asignacion" : "sin_reservas";
    const won = await deps.store.recordDecision({
        quoteId: quote.id, tokenId: rec.id, tokenHash: rec.token_hash, versionHash: versionNow, decision, reason: decision === "rechazar" ? sanitizeReason(input.reason) : null,
        at: now.toISOString(), conversion, origin: input.origin ?? {},
    });
    if (!won) {
        const recorded = await deps.store.getRecordedDecision(quote.id);
        return recorded ? { result: "ya_respondida", decision: recorded } : { result: "conflicto" };
    }
    // quote_id y reason son para uso INTERNO del servidor (avisos); la respuesta HTTP al navegador no los incluye.
    return { result: "registrada", decision, conversion, quote_id: quote.id, reason: decision === "rechazar" ? sanitizeReason(input.reason) : null };
}

// ---------------------------------------------------------------------------
// Lectura pública (GET): solo lee, jamás escribe ni consume el token
// ---------------------------------------------------------------------------

/**
 * Vista pública de la cotización a la que da acceso un token, o null si el enlace no sirve (mal formado, desconocido o revocado:
 * respuesta indistinguible → 404). NO consume el token ni cambia estado alguno: los escáneres de correo pueden abrirlo sin efecto.
 * Los subtotales salen de las tarifas CONGELADAS en la cotización (nunca de las tarifas vigentes).
 */
export async function loadPublicView(
    deps: { store: PublicQuoteStore; pepper?: string; now?: () => Date },
    token: unknown,
): Promise<PublicQuoteView | null> {
    if (!isWellFormedToken(token)) return null;
    const rec = await deps.store.findTokenByHash(hashToken(token, deps.pepper ?? ""));
    if (!rec || rec.revoked_at) return null;
    const quote = await deps.store.getQuote(rec.quote_id);
    if (!quote) return null;
    const now = (deps.now ?? (() => new Date()))();
    const { frozenAmounts } = await import("./service");
    const calc = frozenAmounts(quote);
    if (!calc) return null; // importes no reconstruibles de forma coherente: el enlace no se sirve (mismo criterio que el PDF)
    const statuses = quote.status === "aceptada" && quote.conversion_status === "reservas_generadas" ? await deps.store.getReservationStatuses?.(quote.id) : undefined;
    const view = buildPublicQuoteView(quote, calc.lines.map((l) => l.subtotal), now, { reservationStatuses: statuses });
    // La cotización cambió desde que se emitió el enlace: ya no es lo que se envió.
    if (view.state === "pendiente" && !checkToken(rec, quoteVersionHash(quote), now).ok) return { ...view, state: "no_disponible" };
    return view;
}

/**
 * Fuente del PDF público: la MISMA cotización y los MISMOS importes congelados que la página. Mismas condiciones de acceso que la
 * lectura (token bien formado, existente, no revocado, de la versión actual; el borrador no es visible). No consume el token.
 * Devuelve una copia SIN RUT, contacto ni nombres de pasajeros: el enlace puede reenviarse y el PDF público no debe filtrarlos.
 */
export async function loadPublicPdfSource(
    deps: { store: PublicQuoteStore; pepper?: string; now?: () => Date },
    token: unknown,
): Promise<{ quote: QuoteRow; calc: import("./calc").QuoteCalcResult } | null> {
    if (!isWellFormedToken(token)) return null;
    const rec = await deps.store.findTokenByHash(hashToken(token, deps.pepper ?? ""));
    if (!rec || rec.revoked_at) return null;
    const quote = await deps.store.getQuote(rec.quote_id);
    if (!quote || quote.status === "borrador") return null;
    // La vigencia no impide DESCARGAR lo que se envió (la página explica que venció); revocación y versión sí.
    if (!checkToken(rec, quoteVersionHash(quote), new Date(0)).ok) return null;
    const { frozenAmounts } = await import("./service");
    const calc = frozenAmounts(quote);
    if (!calc) return null;
    const safe: QuoteRow = { ...quote, company_rut: null, contact_name: null, contact_email: null, notes: null, lines: quote.lines.map((l) => { const { passengers: _p, ...rest } = l as any; return rest; }) };
    return { quote: safe, calc };
}

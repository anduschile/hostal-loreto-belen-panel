// LB-COT-02 — Máquina de estados de cotizaciones (módulo PURO: sin red, sin base de datos, sin reloj propio).
//
// Dos ejes independientes:
//   1) Estado COMERCIAL (columna `status`, ya existente): borrador | enviada | aceptada | rechazada | vencida.
//   2) Estado de CONVERSIÓN a reservas (columna futura `conversion_status`): sin_reservas | pendiente_asignacion
//      | conflicto_disponibilidad | reservas_generadas.
//
// Todo cambio de estado debe pasar por estas funciones; ninguna ruta ni pantalla debe asignar `status` a mano.
// Los eventos distinguen el ORIGEN de la decisión (recepción vs. cliente por enlace) para poder auditarla.

import type { QuoteStatus } from "./calc";

export const CONVERSION_STATUSES = ["sin_reservas", "pendiente_asignacion", "conflicto_disponibilidad", "reservas_generadas"] as const;
export type ConversionStatus = (typeof CONVERSION_STATUSES)[number];

export const CONVERSION_LABELS: Record<ConversionStatus, string> = {
    sin_reservas: "Sin reservas",
    pendiente_asignacion: "Pendiente de asignación",
    conflicto_disponibilidad: "Conflicto de disponibilidad",
    reservas_generadas: "Reservas generadas",
};

/** Quién origina un evento. `sistema` = proceso automático (vencimiento, conversión). */
export type QuoteActor = "recepcion" | "cliente" | "sistema";

/** Eventos del historial de una cotización (tabla futura hostal_quote_events). */
export const QUOTE_EVENT_TYPES = [
    "enviada", // el proveedor de correo ACEPTÓ el mensaje (no garantiza entrega)
    "reenviada",
    "aceptada_recepcion", // registrada a mano por recepción (p. ej. aceptación telefónica)
    "aceptada_cliente", // aceptación electrónica desde el enlace público
    "rechazada_recepcion",
    "rechazada_cliente",
    "vencida",
    "conversion_pendiente", // aceptada, falta asignar habitaciones/huéspedes
    "conversion_conflicto", // no hay disponibilidad para generar todas las reservas
    "conversion_completada",
    "enlace_emitido",
    "enlace_revocado",
    "notificacion_reclamada", // reclamo atómico de un aviso por correo (evita duplicados); no se muestra en el historial
    "notificacion_resultado", // resultado del aviso: enviado | simulado | fallido | omitido
] as const;
export type QuoteEventType = (typeof QUOTE_EVENT_TYPES)[number];

export type QuoteEvent = {
    type: QuoteEventType;
    actor: QuoteActor;
    at: string; // ISO
    /** Datos mínimos y no sensibles (p. ej. motivo de rechazo, id del proveedor de correo). Nunca datos personales en bruto. */
    detail?: Record<string, string | number | boolean | null>;
};

// `reason?: undefined` / `next?: undefined` permiten leer ambos campos sin estrechar el tipo (el proyecto compila con strict: false).
export type TransitionResult<S> = { ok: true; next: S; reason?: undefined } | { ok: false; reason: string; next?: undefined };

const TERMINAL: readonly QuoteStatus[] = ["aceptada", "rechazada", "vencida"];
export const isTerminalStatus = (s: QuoteStatus) => TERMINAL.includes(s);

/** Fecha de hoy en Chile (YYYY-MM-DD). La vigencia es una fecha de calendario chilena, no UTC. */
export function todayInChile(now: Date = new Date()): string {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    return p; // en-CA entrega YYYY-MM-DD
}

/**
 * La vigencia incluye el día `valid_until`: una cotización con valid_until = hoy sigue vigente hasta las 23:59 (hora de Chile).
 * Sin valid_until (cotizaciones muy antiguas) se considera vigente: nunca se vence por un dato que no existe.
 */
export function isExpired(validUntil: string | null | undefined, now: Date = new Date()): boolean {
    if (!validUntil) return false;
    return todayInChile(now) > String(validUntil).slice(0, 10);
}

/**
 * Estado comercial efectivo: una cotización `enviada` cuya vigencia pasó se considera `vencida` aunque la fila
 * aún diga `enviada` (vencimiento perezoso: no requiere tareas programadas). Los demás estados no cambian.
 */
export function effectiveStatus(q: { status: QuoteStatus; valid_until?: string | null }, now: Date = new Date()): QuoteStatus {
    return q.status === "enviada" && isExpired(q.valid_until, now) ? "vencida" : q.status;
}

/**
 * ¿La estadía ya comenzó (en hora de Chile)? Un borrador o una cotización cuyo primer día de alojamiento ya pasó no puede
 * enviarse ni aceptarse: no se vende una noche pasada. Es distinto de la VIGENCIA de la oferta (`valid_until`).
 * Las tres fechas son independientes: vigencia del borrador (se renueva al enviar), vigencia de lo enviado (`valid_until`,
 * último día válido inclusive) y fechas de alojamiento (`check_in`).
 */
export function stayStarted(q: { check_in?: string | null }, now: Date = new Date()): boolean {
    return !!q.check_in && String(q.check_in).slice(0, 10) < todayInChile(now);
}

const STAY_PAST = "Las fechas de alojamiento ya pasaron. Duplica la cotización con fechas nuevas.";

export type CommercialEvent =
    | { type: "enviar" } // primer envío real (borrador → enviada)
    | { type: "reenviar" }
    | { type: "aceptar"; actor: "recepcion" | "cliente" }
    | { type: "rechazar"; actor: "recepcion" | "cliente" }
    | { type: "vencer" };

/**
 * Transición comercial. Reglas:
 *  - Solo `enviada` puede aceptarse, rechazarse o vencer: no se salta el envío ni se acepta un borrador.
 *  - `aceptada`, `rechazada` y `vencida` son terminales: no se reabren (se duplica como cotización nueva).
 *  - Un reenvío no cambia el estado; solo se permite en `borrador` (equivale al primer envío) y `enviada` vigente.
 *  - La aceptación de un cliente exige vigencia; la de recepción también (para registrar una aceptación fuera de plazo
 *    se duplica la cotización y se vuelve a enviar: queda trazabilidad de precios vigentes).
 */
export function transitionCommercial(
    current: { status: QuoteStatus; valid_until?: string | null; check_in?: string | null },
    event: CommercialEvent,
    now: Date = new Date(),
): TransitionResult<QuoteStatus> {
    const status = current.status;
    if (isTerminalStatus(status)) {
        return { ok: false, reason: `La cotización está ${status} y ya no admite cambios. Usa «Duplicar como nueva».` };
    }
    const expired = status === "enviada" && isExpired(current.valid_until, now);
    if ((event.type === "enviar" || event.type === "reenviar" || event.type === "aceptar") && !expired && stayStarted(current, now)) return { ok: false, reason: STAY_PAST };

    switch (event.type) {
        case "enviar":
            return status === "borrador" ? { ok: true, next: "enviada" } : { ok: false, reason: "Solo un borrador puede enviarse por primera vez." };
        case "reenviar":
            if (status !== "enviada") return { ok: false, reason: "Solo se reenvía una cotización enviada." };
            if (expired) return { ok: false, reason: "La cotización venció. Duplícala como nueva para enviarla con vigencia renovada." };
            return { ok: true, next: "enviada" };
        case "aceptar":
        case "rechazar":
            if (status !== "enviada") return { ok: false, reason: "Primero debe enviarse la cotización." };
            if (expired) return { ok: false, reason: "La cotización venció." };
            return { ok: true, next: event.type === "aceptar" ? "aceptada" : "rechazada" };
        case "vencer":
            if (status !== "enviada") return { ok: false, reason: "Solo una cotización enviada puede vencer." };
            return { ok: true, next: "vencida" };
    }
}

/** Cambios manuales de estado que recepción puede pedir hoy desde el panel (sustituye al PATCH libre). */
export const MANUAL_STATUS_TARGETS: Record<QuoteStatus, readonly QuoteStatus[]> = {
    borrador: [],
    enviada: ["aceptada", "rechazada", "vencida"],
    aceptada: [],
    rechazada: [],
    vencida: [],
};

/** Evento comercial equivalente a un cambio manual solicitado por recepción; null si no existe. */
export function manualStatusEvent(to: QuoteStatus): CommercialEvent | null {
    if (to === "aceptada") return { type: "aceptar", actor: "recepcion" };
    if (to === "rechazada") return { type: "rechazar", actor: "recepcion" };
    if (to === "vencida") return { type: "vencer" };
    return null;
}

/** Valida un cambio manual de estado (PATCH). Devuelve el estado resultante o el motivo del rechazo. */
export function validateManualStatusChange(
    current: { status: QuoteStatus; valid_until?: string | null; check_in?: string | null },
    to: QuoteStatus,
    now: Date = new Date(),
): TransitionResult<QuoteStatus> {
    if (to === current.status) return { ok: false, reason: "La cotización ya está en ese estado." };
    if (!MANUAL_STATUS_TARGETS[current.status].includes(to)) {
        return { ok: false, reason: current.status === "borrador" ? "Un borrador debe enviarse antes de aceptarse, rechazarse o vencer." : `Una cotización ${current.status} no puede pasar a ${to}.` };
    }
    const ev = manualStatusEvent(to);
    if (!ev) return { ok: false, reason: "Cambio de estado no permitido." };
    return transitionCommercial(current, ev, now);
}

/** Tipo de evento de historial que corresponde a un evento comercial. */
export function historyEventType(ev: CommercialEvent): QuoteEventType {
    switch (ev.type) {
        case "enviar": return "enviada";
        case "reenviar": return "reenviada";
        case "aceptar": return ev.actor === "cliente" ? "aceptada_cliente" : "aceptada_recepcion";
        case "rechazar": return ev.actor === "cliente" ? "rechazada_cliente" : "rechazada_recepcion";
        case "vencer": return "vencida";
    }
}

// ---------------------------------------------------------------------------
// Estado de conversión
// ---------------------------------------------------------------------------

export type ConversionEvent =
    | { type: "solicitar" } // la cotización fue aceptada y quedó lista para asignar
    | { type: "conflicto" }
    | { type: "resolver" } // recepción corrigió datos / liberó inventario y reintenta
    | { type: "completar" };

/** Transiciones de conversión. Solo parten de una cotización ACEPTADA con aceptación registrada por el flujo nuevo. */
export function transitionConversion(
    current: { status: QuoteStatus; conversion_status: ConversionStatus; accepted_via?: QuoteActor | null },
    event: ConversionEvent,
): TransitionResult<ConversionStatus> {
    if (current.status !== "aceptada") return { ok: false, reason: "Solo una cotización aceptada puede convertirse en reservas." };
    if (!current.accepted_via) return { ok: false, reason: "Cotización aceptada antes de LB-COT-02: no se generan reservas retroactivas." };
    const c = current.conversion_status;
    switch (event.type) {
        case "solicitar":
            return c === "sin_reservas" ? { ok: true, next: "pendiente_asignacion" } : { ok: false, reason: "La conversión ya fue iniciada." };
        case "conflicto":
            return c === "pendiente_asignacion" ? { ok: true, next: "conflicto_disponibilidad" } : { ok: false, reason: "Solo una conversión pendiente puede entrar en conflicto." };
        case "resolver":
            return c === "conflicto_disponibilidad" ? { ok: true, next: "pendiente_asignacion" } : { ok: false, reason: "No hay conflicto que resolver." };
        case "completar":
            return c === "pendiente_asignacion" ? { ok: true, next: "reservas_generadas" } : { ok: false, reason: c === "reservas_generadas" ? "Las reservas ya fueron generadas." : "La conversión no está lista para completarse." };
    }
}

/** ¿Se puede ofrecer la acción «Generar reservas»? Excluye cotizaciones antiguas y conversiones ya hechas. */
export function canGenerateReservations(q: { status: QuoteStatus; conversion_status: ConversionStatus; accepted_via?: QuoteActor | null }): boolean {
    return q.status === "aceptada" && !!q.accepted_via && (q.conversion_status === "pendiente_asignacion" || q.conversion_status === "conflicto_disponibilidad");
}

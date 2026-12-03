// LB-COT-02 — Avisos por correo de la aceptación, el rechazo y la conversión (módulo PURO: sin red ni base de datos).
// Todo entra por interfaces inyectadas: el envío real (Resend) y el registro de "ya enviado" viven en notificationsRuntime.ts.
//
// Garantías:
//  - Una falla de correo NUNCA deshace una aceptación o conversión ya confirmada: estas funciones no lanzan; devuelven el resultado.
//  - Sin duplicados: cada aviso (cotización + tipo) se RECLAMA de forma atómica antes de enviarse; repetir la solicitud, un reintento
//    del navegador o una carrera no genera un segundo correo. Una falla de envío queda registrada y NO se reintenta sola.
//  - El destinatario interno se configura de forma explícita (QUOTE_NOTIFY_INTERNAL_EMAIL); sin él, el aviso interno se omite y queda registrado.
//  - Los correos no contienen enlaces con token ni datos de pago; no prometen una reserva hasta que existe una asignación efectiva.

import { formatDateDMY, formatQuoteCode } from "./calc";
import type { QuoteRow } from "./service";

export type NotifyKind = "aceptacion_cliente" | "aceptacion_interna" | "rechazo_interna" | "reservas_cliente";

export type NotificationMessage = { kind: NotifyKind; to: string; subject: string; text: string; html: string };
export type MailResult = { simulated?: boolean; providerMessageId?: string | null };

export interface NotificationDeps {
    /** Envía un correo. Puede lanzar: se captura. */
    mail(msg: NotificationMessage): Promise<MailResult>;
    /** Reclama el aviso de forma atómica. false = ya reclamado antes (duplicado). Puede lanzar: se trata como "no enviar". */
    claim(quoteId: number, kind: NotifyKind): Promise<boolean>;
    /** Registra el resultado en el historial (nunca datos personales en bruto). */
    record(quoteId: number, kind: NotifyKind, r: { result: NotifyResult; provider_message_id?: string | null; error?: string }): Promise<void>;
    /** Correo interno del hostal (explícito, sin valor por omisión). */
    internalTo?: string | null;
}

export type NotifyResult = "enviado" | "simulado" | "fallido" | "duplicado" | "omitido";
export type NotifyOutcome = { kind: NotifyKind; result: NotifyResult };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

const FOOTER_TEXT = "Hostal Loreto Belén · Puerto Natales, Chile";
function wrap(title: string, paragraphs: string[], list?: string[]): { text: string; html: string } {
    const text = [title, "", ...paragraphs, ...(list?.length ? ["", ...list.map((l) => `- ${l}`)] : []), "", FOOTER_TEXT].join("\n");
    const html = `<!DOCTYPE html><html lang="es"><body style="margin:0;padding:24px;background:#f3f4f6;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
<tr><td style="padding:16px 24px;background:#111827;color:#f9fafb;font-size:18px;font-weight:600;">Hostal Loreto Belén</td></tr>
<tr><td style="padding:20px 24px 8px;color:#111827;font-size:18px;font-weight:600;">${esc(title)}</td></tr>
<tr><td style="padding:0 24px 16px;color:#374151;font-size:14px;line-height:1.6;">${paragraphs.map((p) => `<p style="margin:0 0 10px;">${esc(p)}</p>`).join("")}${list?.length ? `<ul style="margin:6px 0 0 18px;padding:0;">${list.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</td></tr>
<tr><td style="padding:12px 24px;background:#f9fafb;color:#9ca3af;font-size:11px;text-align:center;border-top:1px solid #e5e7eb;">${esc(FOOTER_TEXT)}</td></tr></table></body></html>`;
    return { text, html };
}

export function acceptanceClientMessage(q: Pick<QuoteRow, "number" | "contact_email">): NotificationMessage | null {
    const to = (q.contact_email ?? "").trim();
    const code = formatQuoteCode(q.number);
    const m = wrap(`Registramos su aceptación de la cotización ${code}`, [
        "Recibimos su aceptación comercial de la cotización. Gracias por elegirnos.",
        "Importante: esto todavía NO es una reserva confirmada. Nuestro equipo asignará las habitaciones y le confirmaremos el alojamiento por este mismo medio una vez realizada la asignación.",
        "Si necesita comunicarse con nosotros, responda este correo.",
    ]);
    return { kind: "aceptacion_cliente", to, subject: `Aceptación registrada · cotización ${code}`, ...m };
}

export function decisionInternalMessage(to: string, q: Pick<QuoteRow, "number" | "company_name" | "total">, decision: "aceptar" | "rechazar", reason: string | null): NotificationMessage {
    const code = formatQuoteCode(q.number);
    const acc = decision === "aceptar";
    const m = wrap(acc ? `Cotización ${code} ACEPTADA por el cliente` : `Cotización ${code} RECHAZADA por el cliente`, [
        `Empresa: ${q.company_name}`,
        `Total con IVA: $${q.total.toLocaleString("es-CL")}`,
        ...(acc ? ["Pendiente de asignación de habitaciones y huéspedes en el panel (Cotizaciones). No se ha creado ninguna reserva."] : [reason ? `Motivo indicado: ${reason}` : "El cliente no indicó un motivo."]),
        "La respuesta acredita la posesión del enlace enviado; no es una firma electrónica certificada.",
    ]);
    return { kind: acc ? "aceptacion_interna" : "rechazo_interna", to, subject: `${acc ? "Aceptada" : "Rechazada"} · cotización ${code} · ${q.company_name}`, ...m };
}

export type ReservationNotice = { code: string; check_in: string; check_out: string };
export function reservationsClientMessage(q: Pick<QuoteRow, "number" | "contact_email">, rs: ReservationNotice[], statusNote: string): NotificationMessage {
    const code = formatQuoteCode(q.number);
    const m = wrap(`Su alojamiento fue asignado · cotización ${code}`, [
        "Generamos las reservas correspondientes a su cotización aceptada.",
        statusNote,
    ], rs.map((r) => `Reserva ${r.code}: ${formatDateDMY(r.check_in)} → ${formatDateDMY(r.check_out)} (salida)`));
    return { kind: "reservas_cliente", to: (q.contact_email ?? "").trim(), subject: `Reservas generadas · cotización ${code}`, ...m };
}

/** Entrega una notificación con reclamo atómico y sin lanzar jamás. */
async function deliver(deps: NotificationDeps, quoteId: number, msg: NotificationMessage): Promise<NotifyOutcome> {
    const done = async (result: NotifyResult, extra: { provider_message_id?: string | null; error?: string } = {}): Promise<NotifyOutcome> => {
        try { await deps.record(quoteId, msg.kind, { result, ...extra }); } catch { /* el historial no debe romper el flujo */ }
        return { kind: msg.kind, result };
    };
    if (!msg.to || !EMAIL_RE.test(msg.to)) return done("omitido", { error: "sin destinatario válido" });
    let first: boolean;
    try { first = await deps.claim(quoteId, msg.kind); } catch { return { kind: msg.kind, result: "fallido" }; }
    if (!first) return { kind: msg.kind, result: "duplicado" }; // ya reclamado: no se vuelve a escribir ni a enviar
    try {
        const r = await deps.mail(msg);
        return await done(r.simulated ? "simulado" : "enviado", { provider_message_id: r.providerMessageId ?? null });
    } catch (e) {
        return done("fallido", { error: (e as Error)?.message?.slice(0, 120) ?? "error" });
    }
}

/** Tras registrar una decisión pública: aviso al cliente (solo si aceptó) y al hostal. */
export async function notifyDecision(deps: NotificationDeps, quote: QuoteRow, decision: "aceptar" | "rechazar", reason: string | null): Promise<NotifyOutcome[]> {
    const out: NotifyOutcome[] = [];
    try {
        if (decision === "aceptar") { const m = acceptanceClientMessage(quote); if (m) out.push(await deliver(deps, quote.id, m)); }
        const internal = (deps.internalTo ?? "").trim();
        const kind: NotifyKind = decision === "aceptar" ? "aceptacion_interna" : "rechazo_interna";
        if (internal) out.push(await deliver(deps, quote.id, decisionInternalMessage(internal, quote, decision, reason)));
        else { try { await deps.record(quote.id, kind, { result: "omitido", error: "destinatario interno no configurado" }); } catch { /* */ } out.push({ kind, result: "omitido" }); }
    } catch { /* nunca propagar */ }
    return out;
}

/** Tras generar las reservas: confirmación diferenciada al cliente con códigos y fechas. */
export async function notifyReservationsGenerated(deps: NotificationDeps, quote: QuoteRow, reservations: ReservationNotice[], statusNote: string): Promise<NotifyOutcome[]> {
    try {
        if (!reservations.length) return [];
        return [await deliver(deps, quote.id, reservationsClientMessage(quote, reservations, statusNote))];
    } catch { return []; }
}

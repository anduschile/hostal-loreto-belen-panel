// LB-COT-02 — Implementación REAL (solo servidor) de los avisos por correo. Nunca importar desde un componente cliente.
//  - Envío: Resend, igual que el resto del cotizador. Por seguridad solo sale de verdad con QUOTES_EMAIL_MODE=live; si no, simulado.
//  - Reclamo y registro: RPC de la migración 02 (reclamo atómico una vez por cotización y tipo). Solo con la aceptación activa.
//  - Destinatario interno: QUOTE_NOTIFY_INTERNAL_EMAIL, SIN valor por omisión (propuesta: reservas@loretobelen.cl).
import { Resend } from "resend";
import { createClient } from "../supabase/server";
import { QUOTE_FROM, QUOTE_REPLY_TO, isQuoteEmailLive } from "../email/sendQuoteEmail";
import type { NotificationDeps } from "./notifications";

export const internalNotifyEmail = () => (process.env.QUOTE_NOTIFY_INTERNAL_EMAIL ?? "").trim() || null;

export function supabaseNotificationDeps(): NotificationDeps {
    return {
        internalTo: internalNotifyEmail(),
        async claim(quoteId, kind) {
            const { data, error } = await createClient().rpc("hostal_quote_notification_claim", { p_quote_id: quoteId, p_kind: kind });
            if (error) throw new Error(error.message);
            return data === true;
        },
        async record(quoteId, kind, r) {
            const { error } = await createClient().rpc("hostal_quote_notification_result", { p_quote_id: quoteId, p_kind: kind, p_result: r.result === "duplicado" ? "omitido" : r.result, p_provider_id: r.provider_message_id ?? null, p_error: r.error ?? null });
            if (error) throw new Error(error.message);
        },
        async mail(msg) {
            if (!isQuoteEmailLive()) {
                // Nunca se registra el contenido ni el destinatario completo.
                console.log("[cotizador] MODO SIMULADO: aviso NO enviado", { kind: msg.kind });
                return { simulated: true };
            }
            if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY no está definida.");
            const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send({ from: QUOTE_FROM, replyTo: QUOTE_REPLY_TO, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text });
            if (error) throw new Error(`Error enviando aviso: ${error.message}`);
            return { simulated: false, providerMessageId: data?.id ?? null };
        },
    };
}

/** Aviso al cliente tras generar reservas. Nunca lanza: la conversión ya está confirmada en la base. Solo con la aceptación activa (usa el historial). */
export async function notifyConversionDone(quoteId: number, reservationIds: number[], initialStatus: "pending" | "confirmed"): Promise<void> {
    try {
        const { acceptanceEnabled } = await import("./acceptanceConfig");
        if (!acceptanceEnabled() || !reservationIds.length) return;
        const db = createClient();
        const [q, rs] = await Promise.all([
            db.from("hostal_quotes").select("*").eq("id", quoteId).maybeSingle(),
            db.from("hostal_reservations").select("code, check_in, check_out").in("id", reservationIds).order("check_in"),
        ]);
        if (q.error || rs.error || !q.data) return;
        const { notifyReservationsGenerated } = await import("./notifications");
        await notifyReservationsGenerated(supabaseNotificationDeps(), q.data as any, (rs.data ?? []) as any,
            initialStatus === "confirmed" ? "Las reservas quedan confirmadas." : "Las reservas quedan pendientes de la confirmación final del hostal, que le comunicaremos por este medio.");
    } catch { /* sin datos personales en logs */ }
}

// PANEL-59E: sin RESEND_API_KEY (Preview) ningún flujo puede enviar correo real.
import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.RESEND_API_KEY;
const sent: any[] = [];
// Sin red: todo fetch queda interceptado (el SDK de Resend envía por fetch). Cualquier otra URL falla.
globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).startsWith("https://api.resend.com/emails")) throw new Error("fetch bloqueado en pruebas: " + String(url));
    const b = JSON.parse(String(init.body));
    sent.push({ from: b.from, replyTo: b.reply_to ?? b.replyTo, to: b.to });
    return new Response(JSON.stringify({ id: "mock" }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
(process.env as any).NODE_ENV = "production"; // como en un build de Preview de Vercel

test("send-confirmation falla cerrado sin clave en producción/Preview", async () => {
    const { sendEmail } = await import("../src/lib/email/emailService");
    await assert.rejects(() => sendEmail({ to: "a@example.com", subject: "s", html: "x" }), /RESEND_API_KEY/);
    assert.equal(sent.length, 0);
});

test("voucher falla sin clave", async () => {
    const { sendReservationVoucherEmail } = await import("../src/lib/email/sendReservationVoucherEmail");
    await assert.rejects(() => sendReservationVoucherEmail({ toEmail: "a@example.com", publicCode: "X", pdfBuffer: Buffer.from("p") }), /RESEND_API_KEY/);
    assert.equal(sent.length, 0);
});

test("cotización simulada con QUOTES_EMAIL_MODE=off y falla sin clave en live", async () => {
    const { sendQuoteEmail } = await import("../src/lib/email/sendQuoteEmail");
    const p = { toEmail: "a@example.com", code: "C", pdfBuffer: Buffer.from("p") };
    process.env.QUOTES_EMAIL_MODE = "off";
    assert.deepEqual(await sendQuoteEmail(p), { simulated: true });
    process.env.QUOTES_EMAIL_MODE = "live";
    await assert.rejects(() => sendQuoteEmail(p), /RESEND_API_KEY/);
    assert.equal(sent.length, 0);
});

test("solicitudes web no envían con SEND_EMAILS=false ni con true sin clave", async () => {
    const { sendRequestEmails, sendConfirmationEmail } = await import("../src/lib/public-api/emails");
    const d: any = { code: "W1", check_in: "2026-12-28", check_out: "2026-12-30", room_type: "doble", adults: 1, children: 0, full_name: "A", email: "a@example.com" };
    process.env.PUBLIC_API_SEND_EMAILS = "false";
    await sendRequestEmails(d);
    assert.equal(await sendConfirmationEmail(d), false);
    process.env.PUBLIC_API_SEND_EMAILS = "true";
    await sendRequestEmails(d);
    assert.equal(await sendConfirmationEmail(d), false);
    assert.equal(sent.length, 0);
});

// PANEL-59E: remitente de los cuatro flujos de correo, con Resend simulado (sin envíos reales).
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.RESEND_API_KEY = "re_test_clave_falsa";
const sent: any[] = [];
// Sin red: todo fetch queda interceptado (el SDK de Resend envía por fetch). Cualquier otra URL falla.
globalThis.fetch = (async (url: any, init: any) => {
    if (!String(url).startsWith("https://api.resend.com/emails")) throw new Error("fetch bloqueado en pruebas: " + String(url));
    const b = JSON.parse(String(init.body));
    sent.push({ from: b.from, replyTo: b.reply_to ?? b.replyTo, to: b.to });
    return new Response(JSON.stringify({ id: "mock" }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const FROM_ESPERADO = "Hostal Loreto Belén <reservas@loretobelen.cl>";
const pdf = Buffer.from("pdf");

test("send-confirmation (emailService) usa reservas@loretobelen.cl", async () => {
    const { sendEmail } = await import("../src/lib/email/emailService");
    sent.length = 0;
    await sendEmail({ to: "huesped@example.com", subject: "s", html: "<p>x</p>" });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].from, FROM_ESPERADO);
    assert.deepEqual(sent[0].to, "huesped@example.com");
});

test("voucher usa reservas@loretobelen.cl y reply-to intacto", async () => {
    const { sendReservationVoucherEmail } = await import("../src/lib/email/sendReservationVoucherEmail");
    sent.length = 0;
    await sendReservationVoucherEmail({ toEmail: "h@example.com", guestName: "Ana", publicCode: "LB-1", pdfBuffer: pdf });
    assert.equal(sent[0].from, FROM_ESPERADO);
    assert.equal(sent[0].replyTo, "reservas@loretobelen.cl");
});

test("cotización (modo live) usa reservas@loretobelen.cl", async () => {
    const prev = process.env.QUOTES_EMAIL_MODE;
    process.env.QUOTES_EMAIL_MODE = "live";
    try {
        const { sendQuoteEmail } = await import("../src/lib/email/sendQuoteEmail");
        sent.length = 0;
        const r = await sendQuoteEmail({ toEmail: "e@example.com", code: "C-1", pdfBuffer: pdf });
        assert.equal(r.simulated, false);
        assert.equal(sent[0].from, FROM_ESPERADO);
        assert.equal(sent[0].replyTo, "reservas@loretobelen.cl");
    } finally {
        if (prev === undefined) delete process.env.QUOTES_EMAIL_MODE; else process.env.QUOTES_EMAIL_MODE = prev;
    }
});

test("solicitudes web (aviso y confirmación) usan reservas@loretobelen.cl", async () => {
    process.env.PUBLIC_API_SEND_EMAILS = "true";
    try {
        const { sendRequestEmails, sendConfirmationEmail } = await import("../src/lib/public-api/emails");
        const d: any = { code: "W1", check_in: "2026-12-28", check_out: "2026-12-30", room_type: "doble", adults: 2, children: 0, full_name: "Ana", email: "ana@example.com", phone: null, notes: null };
        sent.length = 0;
        await sendRequestEmails(d);
        assert.equal(sent.length, 2);
        for (const p of sent) assert.equal(p.from, FROM_ESPERADO);
        sent.length = 0;
        await sendConfirmationEmail(d);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].from, FROM_ESPERADO);
    } finally {
        delete process.env.PUBLIC_API_SEND_EMAILS;
    }
});

test("ningún archivo de src usa el dominio hostalloretobelen.cl", async () => {
    const { execSync } = await import("node:child_process");
    const out = execSync("git grep -n hostalloretobelen -- src || true", { encoding: "utf8" });
    assert.equal(out.trim(), "");
});

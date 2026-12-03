// LB-COT-02 (revisión independiente): el PDF público limita el cuerpo de forma EFECTIVA (bytes realmente recibidos), no por el
// encabezado Content-Length que declara el cliente. Prueba la ruta real con un almacén en memoria y datos ficticios.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { createQuote, sendQuote, type QuoteDeps, type QuoteRow, type SendEmailParams } from "../src/lib/quotes/service";
import { makeLinkProvider } from "../src/lib/quotes/acceptance";
import { createMemoryStore } from "../src/lib/quotes/memoryStore";
import { readBodyLimited, parseFormLimited } from "../src/lib/quotes/limitedBody";

const PEPPER = "pimienta-de-prueba-0123456789";
const ORIGIN = "https://app.example.invalid";
let token = ""; let POST: (req: Request) => Promise<Response>; let renders = 0;
const quotes = new Map<number, QuoteRow>();
const store = createMemoryStore(quotes);

before(async () => {
    process.env.QUOTE_ACCEPTANCE_ENABLED = "1"; process.env.QUOTE_TOKEN_PEPPER = PEPPER; process.env.NEXT_PUBLIC_APP_URL = ORIGIN;
    const sent: SendEmailParams[] = []; let n = 0;
    const deps: QuoteDeps = {
        repo: {
            getRates: async () => ({ single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 }),
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: n } as QuoteRow; quotes.set(q.id, q); return q; },
            getQuote: async (id) => quotes.get(id) ?? null,
            updateQuote: async (id, p) => { const q = { ...quotes.get(id)!, ...p }; quotes.set(id, q); return q; },
            deleteQuote: async () => {},
        },
        renderPdf: async () => { renders++; return Buffer.from("%PDF-ficticio"); },
        sendEmail: async (p) => { sent.push(p); return { simulated: false, providerMessageId: "re_1" }; },
        ...makeLinkProvider({ repo: store, baseUrl: ORIGIN, pepper: PEPPER }),
    };
    const q = await createQuote(deps, { company_name: "Empresa Ficticia", contact_email: "ana@example.invalid", check_in: "2027-02-01", check_out: "2027-02-04", lines: [{ occupancy: "doble", rooms: 1 }] });
    await sendQuote(deps, q.id);
    token = decodeURIComponent(sent[0].reviewUrl!.split("/").pop()!);
    mock.module(new URL("../src/lib/quotes/acceptanceRuntime.ts", import.meta.url).href, { namedExports: { supabaseAcceptanceStore: store, tokenPepper: () => PEPPER } });
    mock.module(new URL("../src/lib/quotes/deps.ts", import.meta.url).href, { namedExports: { quoteDeps: deps } });
    ({ POST } = await import("../src/app/api/public/quote-pdf/route"));
});

let ipn = 0;
const post = (body: BodyInit | null, headers: Record<string, string> = {}, init: Partial<RequestInit> = {}) =>
    POST(new Request(`${ORIGIN}/api/public/quote-pdf`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": `10.0.0.${++ipn}`, ...headers }, body, ...init } as any));
const stream = (parts: string[]) => new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });

test("descarga válida: el formulario de la página (urlencoded) sigue funcionando; PDF sin caché", async () => {
    const r = await post(`token=${encodeURIComponent(token)}`);
    assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "application/pdf"); assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), "%PDF-ficticio");
});

test("descarga válida también con multipart", async () => {
    const fd = new FormData(); fd.set("token", token);
    const r = await POST(new Request(`${ORIGIN}/api/public/quote-pdf`, { method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "10.9.9.9" }, body: fd }));
    assert.equal(r.status, 200);
});

test("encabezado Content-Length AUSENTE y cuerpo enorme enviado en trozos (sin longitud declarada): 413 sin procesarlo", async () => {
    const before = renders;
    const r = await post(stream(["token=", "x".repeat(600), "x".repeat(600)]) as any, {}, { duplex: "half" } as any);
    assert.equal(r.status, 413); assert.equal(renders, before);
});

test("encabezado Content-Length INCORRECTO (declara poco, el cuerpo es grande): se cuenta el cuerpo real → 413", async () => {
    const body = "token=" + "a".repeat(5000);
    const r = await post(body, { "content-length": "20" });
    // Algunos runtimes recortan al largo declarado; si no lo hacen, el límite efectivo lo detiene. Nunca debe responder 200 con el PDF.
    assert.notEqual(r.status, 200);
});

test("encabezado que declara más que el límite: rechazo temprano; cuerpo superior al límite sin encabezado engañoso: 413", async () => {
    assert.equal((await post("token=abc", { "content-length": "999999" })).status, 413);
    assert.equal((await post("token=" + "a".repeat(2000))).status, 413);
});

test("cuerpo justo en el límite se acepta; un byte más se rechaza (lector acotado)", async () => {
    const mk = (n: number) => new Request("https://x.invalid/", { method: "POST", body: "a".repeat(n) });
    assert.equal((await readBodyLimited(mk(1024), 1024))?.byteLength, 1024);
    assert.equal(await readBodyLimited(mk(1025), 1024), null);
    assert.equal((await readBodyLimited(new Request("https://x.invalid/", { method: "POST" }), 1024))?.byteLength, 0, "sin cuerpo");
});

test("la lectura se CANCELA al superar el límite (no se consume todo el flujo)", async () => {
    let pulled = 0; let cancelled = false;
    const s = new ReadableStream({ pull(c) { pulled++; c.enqueue(new TextEncoder().encode("x".repeat(400))); if (pulled > 1000) c.close(); }, cancel() { cancelled = true; } });
    const req = new Request("https://x.invalid/", { method: "POST", body: s, duplex: "half" } as any);
    assert.equal(await readBodyLimited(req, 1024), null);
    assert.equal(cancelled, true); assert.ok(pulled < 20, `se leyeron ${pulled} trozos, no los 1000`);
});

test("token mal formado, ausente o de otro tipo de contenido: 404/sin PDF, sin efectos", async () => {
    for (const body of ["token=corto", "token=" + "!".repeat(43), "otro=1", ""]) assert.equal((await post(body)).status, 404, body);
    assert.equal((await post(`token=${token}`, { "content-type": "application/json" })).status, 404, "tipo no soportado: no hay token que leer");
    assert.equal((await parseFormLimited(new Request("https://x.invalid/", { method: "POST", headers: { "content-type": "text/plain" }, body: "token=abc" }), 1024) as any).form, null);
});

test("se mantienen origen, caché y límite de abuso", async () => {
    assert.equal((await post(`token=${token}`, { origin: "https://otro.invalid" })).status, 403);
    const r = await post(`token=${encodeURIComponent(token)}`); assert.match(r.headers.get("referrer-policy") ?? "", /no-referrer/);
    let last = 0; for (let i = 0; i < 12; i++) last = (await POST(new Request(`${ORIGIN}/api/public/quote-pdf`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "10.77.77.77" }, body: `token=${encodeURIComponent(token)}` }))).status;
    assert.equal(last, 429);
});

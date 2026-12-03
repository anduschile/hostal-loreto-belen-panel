import { NextResponse } from "next/server";
import { acceptanceEnabled } from "@/lib/quotes/acceptanceConfig";
import { createRateLimiter } from "@/lib/quotes/acceptance";
import { getAppBaseUrl } from "@/lib/config/appUrl";
import { formatQuoteCode } from "@/lib/quotes/calc";
import { parseFormLimited } from "@/lib/quotes/limitedBody";

// PDF público de la cotización a la que da acceso el token (LB-COT-02).
//  - Cerrado por omisión: sin QUOTE_ACCEPTANCE_ENABLED=1 responde 404 y no toca la base.
//  - POST (formulario de la propia página), no GET: el token viaja en el CUERPO y no queda en la URL, el historial, los logs ni el referrer.
//    Es una lectura sin efectos: no consume el token ni cambia estado alguno.
//  - Mismo origen obligatorio; cuerpo ≤ 1 KB con límite EFECTIVO (se cuentan los bytes recibidos: Content-Length solo adelanta el rechazo);
//    respuesta sin caché. Es el PDF de la versión vigente SIN RUT, contacto ni pasajeros.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };
const MAX_PDF_BODY_BYTES = 1024;
const allow = createRateLimiter(10, 60_000); // por instancia; la regla durable va en el firewall del borde
const notFound = () => new NextResponse("No encontrado", { status: 404, headers: NO_STORE });

export async function POST(req: Request) {
    if (!acceptanceEnabled()) return notFound();
    const origin = req.headers.get("origin");
    const sameOrigin = origin ? origin === new URL(getAppBaseUrl()).origin : req.headers.get("sec-fetch-site") === "same-origin";
    if (!sameOrigin) return new NextResponse("Solicitud no permitida", { status: 403, headers: NO_STORE });

    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || req.headers.get("x-real-ip") || "anon";
    if (!(await allow(ip))) return new NextResponse("Demasiadas solicitudes", { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } });

    // Límite efectivo: se lee el cuerpo contando bytes (con o sin Content-Length, correcto o falso) y se corta al pasar el máximo.
    const parsed = await parseFormLimited(req, MAX_PDF_BODY_BYTES);
    if (!("form" in parsed)) return new NextResponse("Solicitud demasiado grande", { status: 413, headers: NO_STORE });
    const token = parsed.form?.get("token");
    try {
        const [{ supabaseAcceptanceStore, tokenPepper }, { loadPublicPdfSource }, { quoteDeps }] = await Promise.all([
            import("@/lib/quotes/acceptanceRuntime"), import("@/lib/quotes/publicQuote"), import("@/lib/quotes/deps"),
        ]);
        const src = await loadPublicPdfSource({ store: supabaseAcceptanceStore, pepper: tokenPepper() }, token);
        if (!src) return notFound(); // respuesta idéntica para token inválido, revocado o de otra versión
        const pdf = await quoteDeps.renderPdf(src.quote, src.calc);
        return new NextResponse(new Uint8Array(pdf), { headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="cotizacion_${formatQuoteCode(src.quote.number)}.pdf"` } });
    } catch {
        return new NextResponse("No se pudo generar el PDF", { status: 500, headers: NO_STORE });
    }
}

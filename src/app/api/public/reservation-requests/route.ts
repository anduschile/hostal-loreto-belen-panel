import { randomInt } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { jsonWithCors, preflightResponse } from "@/lib/public-api/cors";
import { computeClientRef, getClientIp, getSalt, MissingSaltError } from "@/lib/public-api/clientRef";
import { sendRequestEmails } from "@/lib/public-api/emails";
import { GENERIC_ERROR, mapDbError, parseRateChangedDetail } from "@/lib/public-api/errors";
import { getTurnstileSecret, verifyTurnstile } from "@/lib/public-api/turnstile";
import { checkFreshness, isUncertain } from "@/lib/ical/guard";
import { HOLD_HOURS, issueFields, ReservationRequestSchema } from "@/lib/public-api/schema";
import { checkTestAutomationAuthorization } from "@/lib/public-api/testAuth";
import { DIRECT_TEST, directTestCandidate, consumeDirectAuthorization, directPreflight, directCors } from "@/lib/public-api/directTest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_CHARS = 8_000;

export async function OPTIONS(req: Request) {
    if (process.env.LB_DIRECT_TEST_ENABLED === "true" ||
        req.headers.get("access-control-request-headers")?.toLowerCase().includes(DIRECT_TEST.header)) {
        return directPreflight(req);
    }
    return preflightResponse(req.headers.get("origin"));
}

/** Respuesta falsa pero de apariencia normal para bots que completan el honeypot. */
function fakeCreated(body: Record<string, unknown>, origin: string | null) {
    const str = (v: unknown, fallback: string) => (typeof v === "string" && v.length <= 40 ? v : fallback);
    const code = `LB-${String(randomInt(0, 100000)).padStart(5, "0")}`;
    const hold = new Date(Date.now() + HOLD_HOURS * 3_600_000).toISOString();
    return jsonWithCors(
        {
            code,
            check_in: str(body.check_in, ""),
            check_out: str(body.check_out, ""),
            room_type: str(body.room_type, ""),
            hold_expires_at: hold,
        },
        201,
        origin
    );
}

// POST /api/public/reservation-requests
// Crea una solicitud provisoria (pending con vencimiento). La disponibilidad, la estadía
// máxima y los límites anti-spam los aplica la función SQL; aquí no se duplican.
export async function POST(req: Request) {
    const response = await handlePost(req);
    if (process.env.LB_DIRECT_TEST_ENABLED === "true" || req.headers.has(DIRECT_TEST.header)) {
        for (const key of [...response.headers.keys()]) {
            if (key.toLowerCase().startsWith("access-control-")) response.headers.delete(key);
        }
        for (const [key, value] of Object.entries(directCors(req))) response.headers.set(key, value);
    }
    return response;
}

async function handlePost(req: Request) {
    const origin = req.headers.get("origin");
    let directTest = false;
    if (req.headers.has(DIRECT_TEST.header) && !directTestCandidate(req)) {
        return jsonWithCors({ error: "servicio_deshabilitado" }, 503, origin);
    }

    // Interruptor de activación comercial, cerrado por defecto: ausente, vacío, "false" o
    // cualquier valor distinto de "true" bloquea. Se evalúa antes de leer el cuerpo, Turnstile,
    // Supabase o cualquier otro efecto. Su habilitación requiere autorización independiente.
    //
    // LB-TAR-01/WEB-67A Fase 5B: con el interruptor comercial cerrado, una solicitud puede
    // igualmente llegar a las validaciones normales SOLO si trae una autorización temporal de
    // pruebas automatizadas de backend (ver testAuth.ts) — un mecanismo totalmente aparte,
    // nunca entregado a WEB-67A ni a ningún navegador, que falla cerrado ante cualquier
    // configuración ausente, incorrecta o ambigua, y que nunca toca este interruptor.
    if (process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED !== "true") {
        if (req.headers.has(DIRECT_TEST.header)) {
            if (!directTestCandidate(req)) return jsonWithCors({ error: "servicio_deshabilitado" }, 503, origin);
            directTest = true; // Still untrusted; MUST consume the exact grant below.
        } else {
        const testAuth = checkTestAutomationAuthorization(req.headers);
        if (!testAuth.authorized) {
            return jsonWithCors({ error: "servicio_deshabilitado" }, 503, origin);
        }
        console.error("[public-api][test-auth] solicitud de prueba automatizada autorizada en testing (interruptor comercial sigue cerrado).");
        }
    }

    let body: unknown;
    try {
        const raw = await req.text();
        if (raw.length > MAX_BODY_CHARS) return jsonWithCors({ error: "solicitud_muy_grande" }, 413, origin);
        body = JSON.parse(raw);
    } catch {
        return jsonWithCors({ error: "json_invalido" }, 400, origin);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonWithCors({ error: "solicitud_invalida" }, 400, origin);
    }

    // Honeypot: sin llamar a la base ni enviar correos.
    const website = (body as Record<string, unknown>).website;
    if (typeof website === "string" && website.trim() !== "") {
        if (directTest) return jsonWithCors({ error: "solicitud_invalida" }, 400, origin);
        return fakeCreated(body as Record<string, unknown>, origin);
    }

    // El token de Turnstile no forma parte del esquema (estricto): se separa antes de validar.
    const { turnstile_token: turnstileToken, ...formFields } = body as Record<string, unknown>;

    const parsed = ReservationRequestSchema.safeParse(formFields);
    if (!parsed.success) {
        return jsonWithCors({ error: "solicitud_invalida", fields: issueFields(parsed.error) }, 400, origin);
    }
    const d = parsed.data;

    if (directTest) {
        try {
            // Separate committed atomic consumption: even downstream failure burns the grant.
            if (!await consumeDirectAuthorization(createClient(), req, formFields)) {
                return jsonWithCors({ error: "autorizacion_invalida" }, 403, origin);
            }
        } catch {
            return jsonWithCors({ error: "autorizacion_invalida" }, 403, origin);
        }
    }

    // Turnstile: después de validar los campos (para no gastar el token con un formulario inválido)
    // y antes de los límites anti-spam y de la base.
    const clientIp = getClientIp(req.headers);
    const turnstileSecret = getTurnstileSecret();
    if (!turnstileSecret) {
        if (process.env.NODE_ENV === "production") {
            console.error("[public-api] Falta configurar TURNSTILE_SECRET_KEY en producción; la API pública está deshabilitada.");
            return jsonWithCors({ error: GENERIC_ERROR.error }, GENERIC_ERROR.status, origin);
        }
        // SOLO DESARROLLO LOCAL / PRUEBAS (NODE_ENV distinto de production): sin secreto se omite la
        // verificación para poder probar sin cuenta de Cloudflare. En producción esta rama nunca se ejecuta.
    } else {
        if (typeof turnstileToken !== "string" || turnstileToken.trim() === "") {
            return jsonWithCors({ error: "verificacion_requerida" }, 400, origin);
        }
        const verdict = await verifyTurnstile(turnstileToken.trim(), clientIp,
            directTest ? new URL(DIRECT_TEST.web).hostname : undefined);
        if (verdict.status === "rechazado") {
            console.error(`[public-api] Turnstile rechazó el token: ${verdict.errorCodes.join(",") || "sin códigos"}`);
            return jsonWithCors({ error: "verificacion_fallida" }, 400, origin);
        }
        if (verdict.status === "no_disponible") {
            console.error("[public-api] Turnstile no disponible (red, timeout o error HTTP de Cloudflare).");
            return jsonWithCors({ error: "verificacion_no_disponible" }, 503, origin);
        }
    }

    let clientRef: string;
    try {
        clientRef = computeClientRef(clientIp, getSalt());
    } catch (e) {
        if (e instanceof MissingSaltError) {
            console.error("[public-api] Falta configurar PUBLIC_API_HASH_SALT en producción; la API pública está deshabilitada.");
        } else {
            console.error("[public-api] No se pudo calcular la referencia del cliente.");
        }
        return jsonWithCors({ error: GENERIC_ERROR.error }, GENERIC_ERROR.status, origin);
    }

    try {
        // LB-35: con calendarios Booking/Airbnb desactualizados no se acepta la solicitud (falla cerrado); el hostal se contacta aparte.
        if (isUncertain(await checkFreshness(createClient()), d.room_type)) {
            console.error("[public-api] reservation-requests: disponibilidad no verificable (calendarios iCal desactualizados).");
            return jsonWithCors({ error: "disponibilidad_no_verificable" }, 503, origin);
        }
        const { data, error } = await createClient().rpc("hostal_public_create_request", {
            p_check_in: d.check_in,
            p_check_out: d.check_out,
            p_room_type: d.room_type,
            p_adults: d.adults,
            p_children: d.children,
            p_full_name: d.full_name,
            p_email: d.email,
            p_phone: d.phone || null,
            p_notes: d.notes || null,
            p_idempotency_key: d.idempotency_key || null,
            p_client_ref: clientRef,
            p_hold_hours: HOLD_HOURS,
            // WEB-67A Fase 5D: la base compara esto contra la tarifa vigente, en la misma
            // transacción con la que ya evita sobreventa, y congela el total solo si coinciden.
            p_accepted_nightly_rate_clp: d.accepted_nightly_rate_clp,
        });

        if (error) {
            const mapped = mapDbError(error.message);
            console.error(`[public-api] reservation-requests: ${mapped.error} (${error.code ?? "sin código"}) ${error.message}`);
            if (mapped.error === "rate_changed") {
                // La tarifa vigente cambió entre que el cliente la aceptó y esta solicitud: no se
                // crea nada. Se informa la tarifa actual (si la base la entregó) para que el
                // cliente la muestre y pida una nueva aceptación antes de reintentar.
                const detail = parseRateChangedDetail(error.details);
                return jsonWithCors({ error: "rate_changed", ...(detail ?? {}) }, mapped.status, origin);
            }
            return jsonWithCors({ error: mapped.error }, mapped.status, origin);
        }

        const row = (Array.isArray(data) ? data[0] : data) as
            | {
                  out_reservation_id: number;
                  out_code: string;
                  out_hold_expires_at: string;
                  out_nightly_rate_clp: number | null;
                  out_nights: number | null;
                  out_total_price_clp: number | null;
              }
            | null
            | undefined;
        if (!row?.out_code) {
            console.error("[public-api] reservation-requests: la base no devolvió la solicitud creada.");
            return jsonWithCors({ error: GENERIC_ERROR.error }, GENERIC_ERROR.status, origin);
        }

        const holdIso = new Date(row.out_hold_expires_at).toISOString();

        // Los correos nunca hacen fallar la solicitud (sendRequestEmails no lanza).
        await sendRequestEmails({
            code: row.out_code,
            check_in: d.check_in,
            check_out: d.check_out,
            room_type: d.room_type,
            adults: d.adults,
            children: d.children,
            full_name: d.full_name,
            email: d.email,
            phone: d.phone || null,
            notes: d.notes || null,
            hold_expires_at: holdIso,
        });

        return jsonWithCors(
            {
                reservation_id: row.out_reservation_id,
                code: row.out_code,
                check_in: d.check_in,
                check_out: d.check_out,
                room_type: d.room_type,
                hold_expires_at: holdIso,
                // WEB-67A Fase 5D: el precio efectivamente congelado en esta solicitud (el que la
                // base ya validó y guardó), nunca uno recalculado aquí con una nueva consulta.
                nightly_rate_clp: row.out_nightly_rate_clp,
                nights: row.out_nights,
                total_price_clp: row.out_total_price_clp,
            },
            201,
            origin
        );
    } catch (e) {
        console.error("[public-api] reservation-requests: error inesperado", e instanceof Error ? e.message : "desconocido");
        return jsonWithCors({ error: GENERIC_ERROR.error }, GENERIC_ERROR.status, origin);
    }
}

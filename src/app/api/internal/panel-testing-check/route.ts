// INT-64E6C B2 — PANEL TESTING: verificación temporal de correspondencia de entorno.
//
// SOLO para la rama aislada panel-testing-webintegracion. NO fusionar a master.
//
// Qué hace y qué no:
//   - Confirma, del lado del servidor, que NEXT_PUBLIC_SUPABASE_URL y
//     SUPABASE_SERVICE_ROLE_KEY corresponden al proyecto de testing
//     (fswcpfscdanufxqlubut), sin exponer jamás el valor de la clave.
//   - Si la clave tiene forma de JWT, decodifica solo su payload (nunca la firma) y
//     reporta los campos "ref" y "role" que ya trae ese payload.
//   - Si la clave NO tiene forma de JWT (p. ej. el nuevo formato de API keys de
//     Supabase, que no es JWT), no se asume nada sobre su contenido: se acredita su
//     funcionamiento exclusivamente por el resultado de una lectura real,
//     mínima y no destructiva contra la URL ya confirmada.
//   - Hace una única lectura real (`select id limit 1` sobre una tabla sin datos de
//     huéspedes), igual de mínima que la que ya hace /api/public/health.
//   - Comprueba también LB_ICAL_SYNC y los interruptores de correo, con el mismo
//     criterio que ya usa el código de producción (src/lib/ical/config.ts,
//     src/lib/public-api/emails.ts, src/lib/email/sendQuoteEmail.ts).
//   - Nunca devuelve la clave completa, el payload completo del JWT, ni ningún dato
//     de huéspedes o reservas.
//   - Se niega a responder fuera de Preview (VERCEL_ENV !== "preview") y fuera de
//     la rama panel-testing-webintegracion (VERCEL_GIT_COMMIT_REF): en producción,
//     y en cualquier otro Preview que no sea el de esta rama, siempre devuelve 404,
//     como si la ruta no existiera.
//
// Este archivo debe eliminarse antes de asignar el dominio público de testing
// (los dominios propios quedan exentos de la protección SSO de Vercel; esta ruta
// debe dejar de existir antes de eso).

import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXPECTED_REF = "fswcpfscdanufxqlubut";
const EXPECTED_BRANCH = "panel-testing-webintegracion";

function refFromSupabaseUrl(url: string): string | null {
  try {
    const host = new URL(url).hostname; // ej. fswcpfscdanufxqlubut.supabase.co
    const first = host.split(".")[0];
    return first || null;
  } catch {
    return null;
  }
}

function isJwtShape(value: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

function decodeJwtPayloadField(jwt: string, field: "ref" | "role"): string | null {
  try {
    const payload = jwt.split(".")[1];
    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json = Buffer.from(padded, "base64").toString("utf8");
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const value = parsed[field];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

export async function GET() {
  if (
    process.env.VERCEL_ENV !== "preview" ||
    process.env.VERCEL_GIT_COMMIT_REF !== EXPECTED_BRANCH
  ) {
    return new Response(null, { status: 404 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

  const urlRef = url ? refFromSupabaseUrl(url) : null;
  const urlRefMatches = urlRef === EXPECTED_REF;

  let keyFormat: "jwt" | "opaque" | "missing" = "missing";
  let keyRef: string | null = null;
  let keyRole: string | null = null;
  if (key) {
    keyFormat = isJwtShape(key) ? "jwt" : "opaque";
    if (keyFormat === "jwt") {
      keyRef = decodeJwtPayloadField(key, "ref");
      keyRole = decodeJwtPayloadField(key, "role");
    }
  }

  // Lectura real, mínima y no destructiva: prueba que URL+clave autentican de
  // verdad contra una base viva, sin depender de lo que diga (o no diga) el JWT.
  let liveReadOk = false;
  let liveReadError: string | null = null;
  try {
    const { error } = await createClient().from("hostal_rooms").select("id").limit(1);
    liveReadOk = !error;
    liveReadError = error ? error.code ?? "error_desconocido" : null;
  } catch (e) {
    liveReadError = e instanceof Error ? e.message : "error_inesperado";
  }

  const icalSyncDisabled = process.env.LB_ICAL_SYNC !== "1";
  const publicApiEmailsDisabled = process.env.PUBLIC_API_SEND_EMAILS !== "true";
  const quoteEmailsDisabled = process.env.QUOTES_EMAIL_MODE !== "live";

  const correspondenceAccredited =
    urlRefMatches &&
    liveReadOk &&
    (keyFormat !== "jwt" || keyRole === "service_role") &&
    (keyFormat !== "jwt" || keyRef === EXPECTED_REF);

  return Response.json({
    url_ref: urlRef,
    url_ref_matches_testing: urlRefMatches,
    key_format: keyFormat,
    key_ref: keyRef,
    key_role: keyRole,
    live_read_ok: liveReadOk,
    live_read_error: liveReadError,
    ical_sync_disabled: icalSyncDisabled,
    public_api_emails_disabled: publicApiEmailsDisabled,
    quote_emails_disabled: quoteEmailsDisabled,
    correspondence_accredited: correspondenceAccredited,
  });
}

// LB-TAR-01 / WEB-67A — Fase 5B: autorización temporal, exclusiva de pruebas automatizadas de
// BACKEND, para POST /api/public/reservation-requests en testing. Es independiente del
// interruptor comercial PUBLIC_API_RESERVATION_REQUESTS_ENABLED (ver route.ts): ese sigue
// cerrado por defecto y este módulo nunca lo lee ni lo modifica. Su único propósito es permitir
// que un script de pruebas de servidor llegue a las validaciones reales SIN abrir el endpoint a
// nadie más (ni a WEB-67A, ni a Turnstile de pruebas, ni a CORS, que no son autenticación).
//
// Nunca se usa desde el navegador ni se entrega a WEB-67A: solo lo invoca este archivo de
// servidor, a partir de un encabezado HTTP que únicamente conoce quien ejecuta la prueba.
//
// Cierra por defecto ante CUALQUIER configuración ausente, incorrecta o ambigua: la falta de
// una sola condición basta para no autorizar, sin mensajes distintos entre los distintos motivos
// de rechazo (para no filtrar por qué exactamente falló).

import { createHash, timingSafeEqual } from "node:crypto";

const HEADER_NAME = "x-lb-test-auth";
const TOKEN_ENV_VAR = "LB_WEB67A_TEST_AUTH_TOKEN";

// Referencia (subdominio) del proyecto de Supabase de TESTING. No es secreta: es solo un
// identificador de proyecto, ya documentado en informes previos (Fase 2, Fase 5A). Su único rol
// aquí es defensivo: aunque alguien configurara mal el secreto o el entorno en Producción, este
// módulo se niega a autorizar nada si el proyecto de Supabase apuntado no es el de testing.
const TESTING_SUPABASE_PROJECT_REF = "fswcpfscdanufxqlubut";

// Rama de Git autorizada para este mecanismo. Solo se exige cuando Vercel expone de forma
// fiable VERCEL_GIT_COMMIT_REF en runtime (ver Fase 5C): si no está disponible, esta capa
// adicional simplemente no se aplica — nunca se usa su ausencia para autorizar nada, las demás
// condiciones (entorno, destino de Supabase, secreto) siguen siendo obligatorias igual.
const TESTING_GIT_BRANCH = "panel-testing-webintegracion";

function sha256(value: string): Buffer {
    return createHash("sha256").update(value, "utf8").digest();
}

/** Extrae el "ref" (subdominio) de una URL de Supabase (`https://<ref>.supabase.co`). */
function supabaseProjectRefFromUrl(url: string | undefined): string | null {
    if (typeof url !== "string" || url.trim() === "") return null;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    const ref = parsed.hostname.split(".")[0];
    return ref && ref.length > 0 ? ref : null;
}

export type TestAuthResult =
    | { authorized: true }
    | {
          authorized: false;
          reason: "entorno_no_preview" | "rama_no_autorizada" | "destino_supabase_no_testing" | "configuracion_incompleta" | "secreto_incorrecto";
      };

/**
 * Autoriza una solicitud de prueba automatizada SOLO si TODAS las condiciones se cumplen a la
 * vez. Cualquier ausencia, error de parseo o ambigüedad falla CERRADO.
 *
 *   1. El entorno de ejecución remoto es exactamente "preview" según VERCEL_ENV (lista de
 *      permitidos, no de excluidos: cualquier otro valor — "production", "development", o
 *      ausente — se rechaza). A propósito NO se usa NODE_ENV como indicador de este entorno
 *      comercial: Vercel compila igual con NODE_ENV=production tanto Producción como Preview
 *      (NODE_ENV describe el modo de build de Next.js, no el entorno de despliegue), así que
 *      usarlo como único indicador habría rechazado también el Preview legítimo de testing —
 *      error detectado y corregido en la Fase 5C antes de publicar nada.
 *   2. Si Vercel expone de forma fiable la rama de Git en runtime (VERCEL_GIT_COMMIT_REF), debe
 *      ser exactamente la rama de testing autorizada. Si esa variable no está disponible, esta
 *      capa adicional no se aplica (no se usa su ausencia para autorizar: las demás condiciones
 *      igual son obligatorias).
 *   3. El destino de Supabase configurado (NEXT_PUBLIC_SUPABASE_URL) es el proyecto de testing
 *      conocido, nunca otro (y nunca el de producción).
 *   4. Existe la variable de entorno del secreto, no vacía.
 *   5. El encabezado `x-lb-test-auth` de la solicitud coincide EXACTAMENTE con ese secreto
 *      (comparación de tiempo constante sobre el hash SHA-256 de cada valor, no sobre el valor
 *      en bruto: evita filtrar incluso la longitud del secreto por temporización).
 */
export function checkTestAutomationAuthorization(headers: Headers): TestAuthResult {
    if (process.env.VERCEL_ENV !== "preview") {
        return { authorized: false, reason: "entorno_no_preview" };
    }

    const gitBranch = process.env.VERCEL_GIT_COMMIT_REF;
    if (typeof gitBranch === "string" && gitBranch.trim() !== "" && gitBranch !== TESTING_GIT_BRANCH) {
        return { authorized: false, reason: "rama_no_autorizada" };
    }

    const projectRef = supabaseProjectRefFromUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
    if (projectRef !== TESTING_SUPABASE_PROJECT_REF) {
        return { authorized: false, reason: "destino_supabase_no_testing" };
    }

    const expected = process.env[TOKEN_ENV_VAR];
    const provided = headers.get(HEADER_NAME);
    if (typeof expected !== "string" || expected.trim() === "" || typeof provided !== "string" || provided.trim() === "") {
        return { authorized: false, reason: "configuracion_incompleta" };
    }

    const expectedHash = sha256(expected);
    const providedHash = sha256(provided);
    if (!timingSafeEqual(expectedHash, providedHash)) {
        return { authorized: false, reason: "secreto_incorrecto" };
    }

    return { authorized: true };
}

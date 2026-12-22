import { requireRole } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";
import { DIRECT_TEST, directTestConfigured, issueDirectAuthorization } from "@/lib/public-api/directTest";
import { directOperatorPage } from "@/lib/public-api/directOperator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reply = (body: unknown, status: number) => Response.json(body, { status,
    headers: { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" } });

// Private human operator view. GET never issues a grant; POST below is unchanged.
export async function GET(req: Request) {
    if (!directTestConfigured(req) || new URL(req.url).search) {
        return reply({ error: "no_encontrado" }, 404);
    }
    const auth = await requireRole(["superadmin"]);
    if ("response" in auth) {
        auth.response.headers.set("Cache-Control", "no-store, private");
        return auth.response;
    }
    const { html, headers } = directOperatorPage();
    return new Response(html, { status: 200, headers });
}

// Private operator endpoint. No CORS; cookies must belong to an active superadmin.
// No issuance endpoint callable anonymously from WEB, no query-string credentials.
export async function POST(req: Request) {
    if (!directTestConfigured(req) || req.headers.get("origin") !== DIRECT_TEST.panel ||
        !/^application\/json(?:\s*;.*)?$/i.test(req.headers.get("content-type") || "") || new URL(req.url).search) {
        return reply({ error: "no_encontrado" }, 404);
    }
    const auth = await requireRole(["superadmin"]);
    if ("response" in auth) {
        auth.response.headers.set("Cache-Control", "no-store");
        return auth.response;
    }
    try {
        const raw = await req.text();
        if (raw.length > 8_000) return reply({ error: "solicitud_invalida" }, 400);
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some(k => !["request", "ttl_seconds"].includes(k))) return reply({ error: "solicitud_invalida" }, 400);
        const issued = await issueDirectAuthorization(createClient(), body.request, body.ttl_seconds ?? 300, auth.user.id);
        return issued ? reply(issued, 201) : reply({ error: "autorizacion_no_emitida" }, 409);
    } catch {
        return reply({ error: "autorizacion_no_emitida" }, 409);
    }
}

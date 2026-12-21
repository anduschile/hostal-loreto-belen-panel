// Server-only capability for ONE synthetic browser request. Never import into UI.
import { createHash, randomBytes } from "node:crypto";
import { ReservationRequestSchema, type ReservationRequestInput } from "./schema";

export const DIRECT_TEST = Object.freeze({
    branch: "testing/lb-release02-direct",
    panel: "https://reservaslb-testing.anduschile.com",
    web: "https://loretobelen-web-git-feature-w-df61e8-joseurraira-9244s-projects.vercel.app",
    database: "https://fswcpfscdanufxqlubut.supabase.co",
    header: "x-lb-direct-test",
    path: "/api/public/reservation-requests",
    maxTtl: 300,
});
type Env = Record<string, string | undefined>;
export type DirectDb = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> };

export function directTestConfigured(req: Request, env: Env = process.env): boolean {
    return env.LB_DIRECT_TEST_ENABLED === "true" && env.VERCEL_ENV === "preview" &&
        env.VERCEL_GIT_COMMIT_REF === DIRECT_TEST.branch &&
        env.NEXT_PUBLIC_SUPABASE_URL === DIRECT_TEST.database &&
        new URL(req.url).origin === DIRECT_TEST.panel &&
        env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED !== "true" &&
        !env.LB_WEB67A_TEST_AUTH_TOKEN && env.PUBLIC_API_SEND_EMAILS === "false" &&
        env.QUOTES_EMAIL_MODE === "off" && env.LB_ICAL_SYNC === "0" &&
        !!env.TURNSTILE_SECRET_KEY?.trim();
}

export function directTestCandidate(req: Request, env: Env = process.env): boolean {
    return directTestConfigured(req, env) && req.headers.get("origin") === DIRECT_TEST.web &&
        req.method === "POST" && new URL(req.url).pathname === DIRECT_TEST.path &&
        !new URL(req.url).search &&
        /^application\/json(?:\s*;.*)?$/i.test(req.headers.get("content-type") || "") &&
        /^[a-f0-9]{64}$/.test(req.headers.get(DIRECT_TEST.header) || "");
}

export function directCors(req: Request, env: Env = process.env): Record<string, string> {
    const headers: Record<string, string> = { Vary: "Origin", "Cache-Control": "no-store" };
    if (directTestConfigured(req, env) && req.headers.get("origin") === DIRECT_TEST.web) {
        headers["Access-Control-Allow-Origin"] = DIRECT_TEST.web;
        headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
        headers["Access-Control-Allow-Headers"] = `Content-Type, ${DIRECT_TEST.header}`;
        headers["Access-Control-Max-Age"] = "0";
    }
    return headers;
}

export function directPreflight(req: Request): Response {
    const requested = (req.headers.get("access-control-request-headers") || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
    const permitted = directTestConfigured(req) && req.headers.get("origin") === DIRECT_TEST.web &&
        req.headers.get("access-control-request-method") === "POST" &&
        requested.every(h => h === "content-type" || h === DIRECT_TEST.header);
    return new Response(null, { status: permitted ? 204 : 403,
        headers: permitted ? directCors(req) : { Vary: "Origin", "Cache-Control": "no-store" } });
}

export function syntheticRequest(raw: unknown): ReservationRequestInput | null {
    const parsed = ReservationRequestSchema.safeParse(raw);
    if (!parsed.success) return null;
    const d = parsed.data;
    if (!d.idempotency_key || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(d.idempotency_key) ||
        !/^PRUEBA LB-RELEASE-02(?: |$)/.test(d.full_name) ||
        !/^lb-release02[.+a-z0-9-]*@example\.invalid$/.test(d.email) || d.website) return null;
    return d;
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
// Exact fields and values as emitted by WEB (only object key order is irrelevant).
// Turnstile is deliberately excluded: it is solved after the form is frozen.
export function requestDigest(raw: Record<string, unknown>): string {
    const ordered = Object.fromEntries(Object.keys(raw).sort().map(k => [k, raw[k]]));
    return digest(JSON.stringify({ origin: DIRECT_TEST.web, method: "POST", path: DIRECT_TEST.path, request: ordered }));
}

export async function issueDirectAuthorization(db: DirectDb, raw: unknown, ttl: number, actor: string,
    generate: () => string = () => randomBytes(32).toString("hex")) {
    const d = syntheticRequest(raw);
    if (!d || !Number.isInteger(ttl) || ttl < 1 || ttl > DIRECT_TEST.maxTtl) return null;
    const token = generate();
    if (!/^[a-f0-9]{64}$/.test(token)) return null;
    const { data, error } = await db.rpc("lb_release02_issue", {
        p_token_hash: digest(token), p_request_hash: requestDigest(raw as Record<string, unknown>),
        p_idempotency_key: d.idempotency_key, p_ttl_seconds: ttl, p_actor: actor,
    });
    if (error || typeof data !== "string" || !Number.isFinite(Date.parse(data))) return null;
    return { authorization: token, expires_at: data };
}

export async function consumeDirectAuthorization(db: DirectDb, req: Request, raw: Record<string, unknown>): Promise<boolean> {
    if (!directTestCandidate(req)) return false;
    const d = syntheticRequest(raw);
    if (!d) return false;
    const { data, error } = await db.rpc("lb_release02_consume", {
        p_token_hash: digest(req.headers.get(DIRECT_TEST.header)!), p_request_hash: requestDigest(raw),
        p_idempotency_key: d.idempotency_key,
    });
    return !error && data === true;
}

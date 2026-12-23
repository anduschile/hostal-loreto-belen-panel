// Testing-only diagnostics behind the existing Vercel Authentication protection.
// No clients, credentials, network calls or operational helpers belong in this route.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(req: Request) {
    const env = process.env;
    const url = new URL(req.url);
    const deployment = env.VERCEL_DEPLOYMENT_ID;
    const sha = env.VERCEL_GIT_COMMIT_SHA;
    // Use the platform's own immutable URL, never Host/X-Forwarded-Host or an alias.
    const hostname = env.VERCEL_URL;
    if (env.VERCEL_PROJECT_ID !== "prj_efWO6U4e3bNZ4xpc12d0HmVwjMN7" ||
        env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "testing/lb-release02-direct" ||
        !hostname || !/^hostal-loreto-belen-panel-[a-z0-9]+-joseurraira-9244s-projects\.vercel\.app$/.test(hostname) ||
        url.origin !== `https://${hostname}` || url.search ||
        !deployment || !/^dpl_[A-Za-z0-9]+$/.test(deployment) || !sha || !/^[a-f0-9]{40}$/.test(sha)) {
        return Response.json({ error: "no_encontrado" }, { status: 404, headers });
    }

    const controls = {
        preview_exact: env.VERCEL_ENV === "preview",
        testing_branch_exact: env.VERCEL_GIT_COMMIT_REF === "testing/lb-release02-direct",
        // Same static reference as src/lib/supabase/server.ts: Next inlines this at build time.
        // Do not replace it with env.NEXT_PUBLIC_SUPABASE_URL (a different runtime lookup).
        testing_database_url_exact: process.env.NEXT_PUBLIC_SUPABASE_URL === "https://fswcpfscdanufxqlubut.supabase.co",
        b_disabled_exact: env.LB_DIRECT_TEST_ENABLED === "false",
        commercial_guard_closed_exact: env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED === "false",
        public_emails_disabled_exact: env.PUBLIC_API_SEND_EMAILS === "false",
        quote_emails_off_exact: env.QUOTES_EMAIL_MODE === "off",
        ical_disabled_exact: env.LB_ICAL_SYNC === "0",
        legacy_token_absent: !Object.prototype.hasOwnProperty.call(env, "LB_WEB67A_TEST_AUTH_TOKEN"),
    };
    return Response.json({
        identity: { deployment_id: deployment, commit_sha: sha },
        controls: { ...controls, all_required_controls_pass: Object.values(controls).every(value => value === true) },
    }, { headers });
}

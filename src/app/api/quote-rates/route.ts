import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { getRates, getRatesHistory, saveRates } from "@/lib/quotes/repository";
import { actorRef } from "@/lib/docs/actor";

export const dynamic = "force-dynamic";

// GET: tarifas del cotizador (con ?history=1, sus últimos cambios).
export async function GET(req?: Request) {
    const auth = await requirePermission("quotes:rates");
    if ("response" in auth) return auth.response;

    try {
        const history = req && new URL(req.url).searchParams.get("history") === "1" ? await getRatesHistory() : undefined;
        return NextResponse.json({ ok: true, data: await getRates(), ...(history ? { history } : {}) });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
    }
}

// PUT { <ocupación>: neto, ..., expected: { <ocupación>: neto visto } }: superadmin y supervisor.
export async function PUT(req: Request) {
    const auth = await requirePermission("quotes:rates");
    if ("response" in auth) return auth.response;

    try {
        const { expected, ...rates } = await req.json();
        if (!expected || typeof expected !== "object") {
            return NextResponse.json({ ok: false, error: "Faltan las tarifas vistas: recargue la página.", code: "version_requerida" }, { status: 428 });
        }
        await saveRates(rates, expected, await actorRef(auth.user));
        return NextResponse.json({ ok: true, data: await getRates() });
    } catch (e: any) {
        if (String(e?.message ?? "").includes("RATE_CHANGED")) {
            return NextResponse.json({ ok: false, error: "Otra persona cambió las tarifas. Recargue la página.", code: "tarifa_cambiada" }, { status: 409 });
        }
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/server";
import { actorRef } from "@/lib/docs/actor";
import { ROOM_TYPES } from "@/lib/public-api/schema";
import { getPublicRateHistory, getPublicRates, setPublicRate, clearPublicRate } from "@/lib/public-rates/repository";

export const dynamic = "force-dynamic";

// GET: lectura de las tarifas públicas vigentes (y, si se pide, su historial de cambios).
// Recepción también puede leerlas (las necesita para cargar reservas particulares), pero
// escriben superadmin y supervisor (PUT); retirar una tarifa es solo de superadmin (DELETE).
export async function GET(req: Request) {
    const auth = await requirePermission("publicrates:read");
    if ("response" in auth) return auth.response;

    try {
        const withHistory = new URL(req.url).searchParams.get("history") === "1";
        const rates = await getPublicRates();
        const history = withHistory ? await getPublicRateHistory() : undefined;
        return NextResponse.json({ ok: true, data: { rates, ...(history ? { history } : {}) } });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
    }
}

// PUT { room_type, rate_clp, expected_rate_clp, reason? }: publicrates:write. `expected_rate_clp` es la tarifa que la persona tenía a la vista
// (null = sin tarifa): si ya cambió, 409 y no se escribe.
export async function PUT(req: Request) {
    const auth = await requirePermission("publicrates:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();
        const roomType = String(body.room_type || "").trim().toLowerCase();
        if (!(ROOM_TYPES as readonly string[]).includes(roomType)) {
            return NextResponse.json({ ok: false, error: "tipo_invalido" }, { status: 400 });
        }
        const rate = Math.round(Number(body.rate_clp));
        if (!(rate > 0)) {
            return NextResponse.json({ ok: false, error: "tarifa_invalida" }, { status: 400 });
        }
        const expected = body.expected_rate_clp === null ? null : Number(body.expected_rate_clp);
        if (body.expected_rate_clp === undefined || (expected !== null && !Number.isInteger(expected))) {
            return NextResponse.json({ ok: false, error: "Falta la tarifa vista: recargue la página.", code: "version_requerida" }, { status: 428 });
        }
        const actor = await actorRef(auth.user);
        const row = await setPublicRate(roomType as any, rate, actor, body.reason ?? null, expected);
        return NextResponse.json({ ok: true, data: row });
    } catch (e: any) {
        if (String(e?.message ?? "").includes("RATE_CHANGED")) {
            return NextResponse.json({ ok: false, error: "Otra persona cambió esta tarifa. Recargue la página y revise el valor vigente.", code: "tarifa_cambiada" }, { status: 409 });
        }
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

// DELETE ?room_type=...&reason=...: retira la tarifa (vuelve a "sin tarifa", nunca a 0).
export async function DELETE(req: Request) {
    const auth = await requirePermission("publicrates:clear");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const roomType = String(searchParams.get("room_type") || "").trim().toLowerCase();
        if (!(ROOM_TYPES as readonly string[]).includes(roomType)) {
            return NextResponse.json({ ok: false, error: "tipo_invalido" }, { status: 400 });
        }
        const actor = await actorRef(auth.user);
        await clearPublicRate(roomType as any, actor, searchParams.get("reason"));
        return NextResponse.json({ ok: true });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

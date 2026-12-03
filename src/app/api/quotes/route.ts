import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { countQuotes, listQuotes } from "@/lib/quotes/repository";
import { acceptanceEnabled, conversionEnabled } from "@/lib/quotes/acceptanceConfig";
import { reservationCounts } from "@/lib/quotes/trackingRuntime";
import { createQuote } from "@/lib/quotes/service";
import { quoteDeps } from "@/lib/quotes/deps";

export const dynamic = "force-dynamic";

export async function GET() {
    const auth = await requirePermission("quotes:read");
    if ("response" in auth) return auth.response;

    try {
        const [data, total] = await Promise.all([listQuotes(), countQuotes()]);
        // `data` conserva su forma; se agregan el total real (para avisar que la lista está truncada) y las reservas vinculadas (solo con el flujo activo).
        return NextResponse.json({ ok: true, data, total, truncated: total > data.length, reservation_counts: await reservationCounts(data.map((q) => q.id)), flags: { acceptance: acceptanceEnabled(), conversion: conversionEnabled() } });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    const auth = await requirePermission("quotes:write");
    if ("response" in auth) return auth.response;

    try {
        const quote = await createQuote(quoteDeps, await req.json());
        return NextResponse.json({ ok: true, data: quote }, { status: 201 });
    } catch (e: any) {
        return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
}

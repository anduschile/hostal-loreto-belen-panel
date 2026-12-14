import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { fetchAll } from "@/lib/supabase/fetchAll";
import { isReservedSource } from "@/lib/reservations/overlap";

export const dynamic = "force-dynamic";

// GET /api/guests-log?from=YYYY-MM-DD&to=YYYY-MM-DD
// Misma consulta que antes hacía GuestsLogClient desde el navegador.
export async function GET(req: Request) {
    const auth = await requirePermission("guests:read");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const from = searchParams.get("from");
        const to = searchParams.get("to");

        if (!from || !to) {
            return NextResponse.json({ error: "Parámetros from y to requeridos" }, { status: 400 });
        }

        const supabase = createClient();
        const data = await fetchAll<any>((rFrom, rTo) => supabase
            .from("hostal_reservations")
            .select(`
                id, check_in, check_out, status, notes, source,
                hostal_rooms (name),
                hostal_guests (full_name, document_id)
            `)
            .gte("check_in", from)
            .lte("check_in", to)
            .order("check_in", { ascending: false })
            .order("id", { ascending: false })
            .range(rFrom, rTo), { label: "guests-log" });

        // INT-64C: una ocupación técnica iCal no representa otro huésped, aun si su bloqueo quedó cancelado tras conciliar.
        return NextResponse.json(data.filter(row => !isReservedSource(row.source)));
    } catch (error: any) {
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

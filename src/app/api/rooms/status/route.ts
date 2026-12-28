import { requirePermission } from "@/lib/auth/server";
import { can } from "@/lib/auth/permissions";
import { NextResponse } from "next/server";
import { updateRoom } from "@/lib/data/rooms";

export async function POST(req: Request) {
    const auth = await requirePermission("rooms:status");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();
        const { id, status } = body;

        if (!id || !status) {
            return NextResponse.json(
                { ok: false, error: "Falta id o status" },
                { status: 400 }
            );
        }

        // LB-COORD-32: archivar retira la habitación; exige permiso de modificar habitaciones.
        if (/^(archivad|archived|inactiv)/i.test(String(status ?? "")) && !can(auth.role, "rooms:write")) {
            return NextResponse.json({ ok: false, error: "No tiene permiso para archivar habitaciones." }, { status: 403 });
        }

        await updateRoom(Number(id), { status });

        return NextResponse.json({ ok: true });
    } catch (e: any) {
        return NextResponse.json(
            { ok: false, error: e.message },
            { status: 500 }
        );
    }
}

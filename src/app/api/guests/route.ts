import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { getGuests, createGuest, updateGuest, deleteGuest } from "@/lib/data/guests";
import { guestSchema, guestUpdateSchema } from "@/lib/validators/guests";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const auth = await requirePermission("guests:read");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const search = searchParams.get("q") || undefined;

        const guests = await getGuests({ search });
        return NextResponse.json({ ok: true, data: guests });
    } catch (error: any) {
        return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
}

export async function POST(req: Request) {
    const auth = await requirePermission("guests:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();
        const validated = guestSchema.parse(body);
        const newGuest = await createGuest(validated);
        return NextResponse.json({ ok: true, data: newGuest });
    } catch (error: any) {
        return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
}

export async function PUT(req: Request) {
    const auth = await requirePermission("guests:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json().catch(() => undefined);
        // SEG-04: contrato explícito (strict). Nada se escribe si la validación falla.
        const parsed = guestUpdateSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
        }
        const { id, ...updates } = parsed.data;

        const updatedGuest = await updateGuest(id, updates);
        return NextResponse.json({ ok: true, data: updatedGuest });
    } catch (error: any) {
        return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
}

export async function DELETE(req: Request) {
    const auth = await requirePermission("guests:delete");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const id = searchParams.get("id");
        if (!id) throw new Error("ID es requerido");

        await deleteGuest(Number(id));
        return NextResponse.json({ ok: true });
    } catch (error: any) {
        return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
}

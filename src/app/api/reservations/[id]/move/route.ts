// LB-36 — Traslado de una reserva a otra habitación desde el calendario.
//   GET  /api/reservations/:id/move  -> qué habitaciones aceptan la reserva (disponibles / con motivo de bloqueo)
//   GET  ...?check_in=&check_out=    -> igual, evaluando las fechas DESTINO (PANEL-54; la duración debe coincidir con la original)
//   POST /api/reservations/:id/move  -> { room_id, check_in?, check_out?, expected? } traslada (validación completa de nuevo en el servidor).
//        Con fechas (PANEL-54): misma habitación = arrastre horizontal, otra = diagonal; conserva duración e importe; una sola escritura.
// Mismo permiso que editar una reserva (recepción y administración).
import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { actorRef } from "@/lib/docs/actor";
import { defaultMoveDeps, getMoveOptions, moveReservation } from "@/lib/reservations/moveService";

export const dynamic = "force-dynamic";

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}/);
const BodySchema = z.object({
    room_id: z.number().int().positive(),
    check_in: dateStr.optional(),
    check_out: dateStr.optional(),
    expected: z.object({
        room_id: z.number().int().nullable().optional(),
        check_in: dateStr.optional(),
        check_out: dateStr.optional(),
    }).strict().optional(),
}).strict().refine((b) => (b.check_in === undefined) === (b.check_out === undefined), { message: "check_in y check_out van juntos" });

function parseId(raw: string): number | null {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("reservations:write");
    if ("response" in auth) return auth.response;
    const id = parseId((await params).id);
    if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });
    try {
        const sp = new URL(req.url).searchParams;
        const ci = sp.get("check_in"), co = sp.get("check_out");
        if ((ci === null) !== (co === null)) return NextResponse.json({ ok: false, error: "invalid_dates" }, { status: 400 });
        const r = await getMoveOptions(id, defaultMoveDeps(), ci !== null && co !== null ? { check_in: ci, check_out: co } : undefined);
        if (r.ok === false) { const f = r as { error: string; status: number }; return NextResponse.json({ ok: false, error: f.error }, { status: f.status }); }
        return NextResponse.json({ ok: true, data: r });
    } catch (e) {
        console.error("GET move options:", (e as Error).message);
        return NextResponse.json({ ok: false, error: "No se pudo consultar la disponibilidad" }, { status: 500 });
    }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("reservations:write");
    if ("response" in auth) return auth.response;
    const id = parseId((await params).id);
    if (!id) return NextResponse.json({ ok: false, error: "ID de reserva inválido" }, { status: 400 });

    let body: unknown;
    try { body = await req.json(); } catch { return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 }); }
    const parsed = BodySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ ok: false, error: "Datos inválidos" }, { status: 400 });

    try {
        const r = await moveReservation(
            { id, toRoomId: parsed.data.room_id, toCheckIn: parsed.data.check_in, toCheckOut: parsed.data.check_out, expected: parsed.data.expected, actor: await actorRef(auth.user) },
            defaultMoveDeps()
        );
        if (r.ok === false) { const f = r as { error: string; status: number; reason?: string; conflicts?: unknown }; return NextResponse.json({ ok: false, error: f.error, reason: f.reason, conflicts: f.conflicts }, { status: f.status }); }
        if (r.ok !== true) throw new Error("unreachable");
        return NextResponse.json({ ok: true, data: r.data });
    } catch (e) {
        console.error("POST move:", (e as Error).message);
        return NextResponse.json({ ok: false, error: "No se pudo guardar el traslado" }, { status: 500 });
    }
}

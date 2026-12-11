import { requirePermission } from "@/lib/auth/server";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { reservationStatusSchema } from "@/lib/validators/reservation-status";
import { revalidatePath } from "next/cache";
import { guardOverlap, fetchStoredReservation, overlapRejection } from "@/lib/reservations/overlapGuard";
import { appendNote } from "@/lib/reservations/overlap";
import { buildStatusUpdatePayload, notifyConfirmation, planStatusChange } from "@/lib/reservations/statusChange";
import { sendConfirmationEmail } from "@/lib/public-api/emails";
import { guardCheckout } from "@/lib/docs/checkoutGuard";
import { actorRef } from "@/lib/docs/actor";

export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const auth = await requirePermission("reservations:write");
    if ("response" in auth) return auth.response;

    try {
        const { id } = await params;
        const body = await req.json();

        // 1. Zod Validation
        const validation = reservationStatusSchema.safeParse(body);
        if (!validation.success) {
            return NextResponse.json(
                { ok: false, error: validation.error.flatten() },
                { status: 400 }
            );
        }

        const { status, allow_overlap } = validation.data;
        const reservationId = Number(id);

        if (isNaN(reservationId)) {
            return NextResponse.json(
                { ok: false, error: "ID de reserva inválido" },
                { status: 400 }
            );
        }

        // 1b. Solapamiento: cambiar de un estado ignorado (p. ej. cancelled) a uno que bloquea se valida;
        //     cancelar nunca se valida.
        const prev = await fetchStoredReservation(reservationId);
        if (!prev) {
            return NextResponse.json(
                { ok: false, error: "Reserva no encontrada" },
                { status: 404 }
            );
        }
        const guard = await guardOverlap({
            prev,
            next: { ...prev, status },
            excludeId: reservationId,
            allowOverlap: allow_overlap === true,
        });
        if ("response" in guard) return guard.response;

        // LB-EMP-02A: si faltan documentos de respaldo, el check-out exige revisión y observación (validado AQUÍ, en el servidor).
        // Nunca impide la salida: solo detiene esta petición hasta que la revisión quede registrada.
        const gate = await guardCheckout({
            reservationId, prevStatus: prev.status, nextStatus: status,
            review: validation.data.doc_review, actor: () => actorRef(auth.user),
        });
        if ("body" in gate) return NextResponse.json(gate.body, { status: gate.status });

        // Solicitudes web: al confirmar o rechazar se limpia el hold; al confirmar además se avisa al huésped.
        const plan = planStatusChange(prev, status);
        const updatePayload = buildStatusUpdatePayload(
            status,
            plan,
            guard.notesLine ? appendNote(prev.notes, guard.notesLine) : null
        );

        // 2. Database Update
        const supabase = createClient();
        // LB-37A: con solapamiento autorizado por superadmin se escribe con la función que marca solo esa transacción; si no, el trigger
        // de la base revalida el cruce bajo el candado compartido y lo rechaza (23P01) si otra operación ocupó la habitación.
        const { data, error } = "actor" in guard && guard.actor
            ? await supabase.rpc("hostal_reservation_write_overlap_authorized", { p_id: reservationId, p_row: updatePayload, p_actor: guard.actor })
            : await supabase
                .from("hostal_reservations")
                .update(updatePayload)
                .eq("id", reservationId)
                .select()
                .single();

        if (error) {
            const busy = overlapRejection(error);
            if (busy) return busy;
            console.error("Error actualizando estado:", error);
            return NextResponse.json(
                { ok: false, error: error.message },
                { status: 500 }
            );
        }

        if (!data) {
            return NextResponse.json(
                { ok: false, error: "Reserva no encontrada" },
                { status: 404 }
            );
        }

        // El correo nunca hace fallar el cambio de estado (notifyConfirmation no lanza).
        if (plan.sendConfirmation) {
            await notifyConfirmation(supabase as any, reservationId, sendConfirmationEmail);
        }

        // Optional: Revalidate paths if caching is aggressive
        revalidatePath("/panel/libro-dia");
        revalidatePath("/panel/reservas");

        return NextResponse.json({ ok: true, data, ...(gate.verification ? { doc_verification: gate.verification } : {}) });

    } catch (error: any) {
        console.error("Server Error:", error);
        return NextResponse.json(
            { ok: false, error: error.message || "Error interno" },
            { status: 500 }
        );
    }
}

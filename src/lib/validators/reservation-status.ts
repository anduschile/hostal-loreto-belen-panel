import { z } from "zod";
import { docReviewSchema } from "@/lib/validators/docs";

export const reservationStatusSchema = z.object({
    status: z.enum([
        "pending",
        "confirmed",
        "checked_in",
        "checked_out",
        "cancelled",
        "rechazada",
        "blocked",
    ]),
    // Solo lo respeta el servidor si el usuario autenticado es superadmin.
    allow_overlap: z.boolean().optional(),
    // LB-EMP-02A: revisión documental previa al check-out (el servidor la exige solo si faltan documentos).
    doc_review: docReviewSchema.optional(),
});

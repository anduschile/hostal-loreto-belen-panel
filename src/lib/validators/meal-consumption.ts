import { z } from "zod";

// SEG-04 / H-04: contrato PÚBLICO de PUT /api/meal-consumption/[id]. Es lo que el navegador puede pedir:
//   · eleccion            → MealConsumptionTable.handleUpdateChoice ("A" | "B" | null)
//   · estado_whatsapp     → MealConsumptionTable.handleUpdateStatus / WhatsappPreviewModal
//   · whatsapp_enviado_at → WhatsappPreviewModal (ISO)
//   · notas               → columna editable sin uso actual en la interfaz (se conserva en el contrato)
// precio_snapshot y menu_servido_id NO están aquí: los calcula solo el servidor al elegir A/B (tarifa vigente y plato
// servido). strictObject => enviarlos produce 400 y no se escribe nada.
export const mealConsumptionUpdateSchema = z
    .strictObject({
        eleccion: z.enum(["A", "B"]).nullable().optional(),
        estado_whatsapp: z.enum(["pendiente", "enviado", "respondido", "sin_respuesta"]).optional(),
        whatsapp_enviado_at: z.iso.datetime({ offset: true }).nullable().optional(),
        notas: z.string().max(1000).nullable().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, { message: "No hay campos para actualizar" });

export type MealConsumptionPublicUpdate = z.infer<typeof mealConsumptionUpdateSchema>;

/** Contrato INTERNO de persistencia: incluye los campos que solo el servidor puede fijar. */
export type MealConsumptionInternalUpdate = MealConsumptionPublicUpdate & {
    precio_snapshot?: number | null;
    menu_servido_id?: number | null;
};

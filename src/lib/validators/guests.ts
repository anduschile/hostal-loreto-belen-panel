import { z } from "zod";

export const guestSchema = z.object({
    full_name: z.string().min(1, "El nombre completo es obligatorio"),
    document_id: z.string().optional().nullable(),
    email: z.string().email("Email inválido").optional().nullable().or(z.literal("")),
    phone: z.string().optional().nullable(),
    country: z.string().optional().nullable(),
    notes: z.string().optional().nullable(),
    is_active: z.boolean().default(true),
});

export type GuestFormValues = z.infer<typeof guestSchema>;

// ---- SEG-04 / H-04: actualización parcial (PUT /api/guests) ----
// Lista explícita de campos editables = las columnas del formulario (HuespedesClient) y el cambio de email desde
// ReservationFormModal. `id` identifica el registro; `created_at`/`updated_at` los gestiona el servidor.
// strictObject: cualquier otra propiedad (p. ej. created_at, id anidado, columnas futuras) se rechaza con 400.
const optText = (max: number) => z.string().max(max).nullable().optional();

export const guestUpdateSchema = z
    .strictObject({
        id: z.number().int().positive("ID inválido"),
        full_name: z.string().trim().min(1, "El nombre completo es obligatorio").max(200).optional(), // no admite null: la columna es NOT NULL
        document_id: optText(100),
        email: z.string().max(200).email("Email inválido").nullable().optional().or(z.literal("")),
        phone: optText(100),
        country: optText(100),
        notes: optText(2000),
        is_active: z.boolean().optional(),
    })
    .refine((v) => Object.keys(v).some((k) => k !== "id"), { message: "No hay campos para actualizar" });

export type GuestUpdateValues = Omit<z.infer<typeof guestUpdateSchema>, "id">;

/** Campos que la capa de datos acepta al escribir un huésped (defensa en profundidad frente a otros consumidores). */
export const GUEST_WRITABLE_FIELDS = ["full_name", "document_id", "email", "phone", "country", "notes", "is_active"] as const;

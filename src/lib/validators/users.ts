// SEG-05 / H-06 — contratos estrictos de /api/users (POST) y /api/users/[id] (PATCH).
// Roles = los reconocidos por la matriz H-03; la contraseña respeta el mínimo que ya exige la interfaz (6) y el
// límite de bcrypt (72 bytes UTF-8). `is_active` NO forma parte del contrato actual (la interfaz no lo envía): se rechaza.
import { z } from "zod";
import { PANEL_ROLES } from "@/lib/auth/permissions";

export const PASSWORD_MAX_BYTES = 72;
const email = z.string().trim().max(200).email("Correo electrónico inválido").transform((s) => s.toLowerCase());
const fullName = z.string().trim().min(1, "El nombre es obligatorio").max(120, "El nombre es demasiado largo");
const role = z.enum(PANEL_ROLES, { message: "Rol inválido" });

export const userCreateSchema = z.strictObject({
    email,
    // Mínimo actual (6, compatibilidad con la interfaz). Máximo: 72 BYTES UTF-8 (límite de bcrypt), nunca caracteres;
    // no se recorta ni se trunca en silencio: una contraseña más larga se rechaza.
    password: z
        .string()
        .min(6, "La contraseña debe tener al menos 6 caracteres")
        .refine((v) => new TextEncoder().encode(v).length <= PASSWORD_MAX_BYTES, { message: "La contraseña es demasiado larga (máximo 72 bytes; los acentos y emojis ocupan más de un byte)" }),
    full_name: fullName,
    role,
});

export const userUpdateSchema = z
    .strictObject({ full_name: fullName.optional(), role: role.optional() })
    .refine((v) => Object.keys(v).length > 0, { message: "No hay campos para actualizar" });

export type UserCreateValues = z.infer<typeof userCreateSchema>;
export type UserUpdateValues = z.infer<typeof userUpdateSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** supabase_user_id recibido en la URL; null si no es un UUID. */
export function parseUserId(raw: string): string | null {
    return UUID.test(raw) ? raw.toLowerCase() : null;
}

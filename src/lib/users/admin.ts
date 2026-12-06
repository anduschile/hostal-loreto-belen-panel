// SEG-05 / H-06 — utilidades de administración de usuarios (servidor).
//
// AISLAMIENTO ENTRE APLICACIONES: la instancia de Supabase Auth es COMPARTIDA con otras aplicaciones de AndusChile.
// `auth.users` es una identidad GLOBAL. Los endpoints ordinarios del hostal:
//   · NO borran, bloquean, ni modifican identidades de Auth (ni credenciales, ni metadatos, ni sesiones);
//   · solo CREAN una identidad nueva (POST) cuando el correo no existe, y nunca vinculan una existente;
//   · retiran el acceso al hostal operando EXCLUSIVAMENTE sobre la fila de `hostal_users` (la membresía).
// Fuente de autoridad de permisos: la fila ACTIVA de hostal_users (rol leído en el servidor, H-03).
// La limpieza/conciliación de identidades globales queda en un procedimiento administrativo independiente.
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const LAST_SUPERADMIN_MSG = "No se puede eliminar, desactivar ni degradar al último superadministrador activo.";
export const USER_COLUMNS = "id, supabase_user_id, email, full_name, role, is_active, created_at";

/** Error de creación en Auth, clasificado sin exponer mensajes internos. */
export function authFailure(err: any): { status: number; code: string; message: string } {
    const code = String(err?.code ?? "");
    const msg = String(err?.message ?? "").toLowerCase();
    if (code === "email_exists" || code === "user_already_exists" || msg.includes("already been registered") || msg.includes("already registered"))
        return {
            status: 409,
            code: "email_exists",
            message: "Ese correo ya tiene una cuenta de acceso global (puede pertenecer a otra aplicación). Vincularla al hostal requiere un procedimiento administrativo; no se modificó nada.",
        };
    if (code === "weak_password") return { status: 400, code: "weak_password", message: "La contraseña no cumple los requisitos de seguridad." };
    return { status: 502, code: "auth_error", message: "No se pudo completar la operación con el servicio de autenticación." };
}

/** Escapa los comodines de LIKE/ILIKE (`%`, `_`, `\`) para comparar un correo literal. */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** ¿Existe otro superadministrador activo distinto de `excludeId`? Solo para el mensaje previo; la garantía es el trigger. */
export async function hasOtherActiveSuperadmin(excludeId: string): Promise<boolean> {
    const { data, error } = await supabaseAdmin
        .from("hostal_users")
        .select("supabase_user_id")
        .eq("role", "superadmin")
        .eq("is_active", true)
        .neq("supabase_user_id", excludeId)
        .limit(1);
    if (error) throw error;
    return (data?.length ?? 0) > 0;
}

/** El trigger de la migración SEG-05 rechaza con este mensaje; se traduce a 409. */
export const isLastSuperadminDbError = (e: any) => /ultimo_superadmin/.test(String(e?.message ?? ""));
/** Violación de clave foránea (p. ej. el usuario figura como creador de un servicio de comidas). */
export const isFkViolation = (e: any) => String(e?.code ?? "") === "23503";

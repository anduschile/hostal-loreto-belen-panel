import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { userUpdateSchema, parseUserId } from "@/lib/validators/users";
import { hasOtherActiveSuperadmin, isFkViolation, isLastSuperadminDbError, LAST_SUPERADMIN_MSG } from "@/lib/users/admin";

// AISLAMIENTO ENTRE APLICACIONES (ver src/lib/users/admin.ts): este archivo NO llama a ninguna operación administrativa
// de Auth. La identidad global (auth.users), sus metadatos, credenciales y sesiones pertenecen a todas las aplicaciones
// de la instancia; aquí solo se gestiona la membresía del hostal (fila de hostal_users).

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const NOT_FOUND = "Usuario no encontrado.";
const CHANGED = "El usuario fue modificado o eliminado por otra solicitud. Recarga los datos e inténtalo de nuevo.";

async function readUser(id: string) {
    const { data, error } = await supabaseAdmin
        .from("hostal_users")
        .select("supabase_user_id, role, is_active")
        .eq("supabase_user_id", id)
        .maybeSingle();
    if (error) throw error;
    return data as { supabase_user_id: string; role: string; is_active: boolean } | null;
}

// PATCH: nombre y/o rol dentro del hostal. ID = supabase_user_id (UUID). Una sola escritura condicionada; sin reversiones.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("users:admin");
    if ("response" in auth) return auth.response;

    const id = parseUserId((await params).id);
    if (!id) return fail(400, "ID de usuario inválido");
    const parsed = userUpdateSchema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
    }
    const d = parsed.data;

    try {
        const current = await readUser(id);
        if (!current) return fail(404, NOT_FOUND);

        // Mensaje previo amigable. La GARANTÍA del último superadmin es el trigger de la base (migración SEG-05).
        const demoting = current.role === "superadmin" && current.is_active && d.role !== undefined && d.role !== "superadmin";
        if (demoting && !(await hasOtherActiveSuperadmin(id))) return fail(409, LAST_SUPERADMIN_MSG);

        // Una escritura condicionada al rol y estado leídos: un cambio concurrente de rol/estado (o el borrado de la
        // membresía) no se pisa, y nunca se restauran valores antiguos.
        const { data: updated, error } = await supabaseAdmin
            .from("hostal_users")
            .update({ ...d, updated_at: new Date().toISOString() })
            .eq("supabase_user_id", id)
            .eq("role", current.role)
            .eq("is_active", current.is_active)
            .select("supabase_user_id");
        if (error) {
            if (isLastSuperadminDbError(error)) return fail(409, LAST_SUPERADMIN_MSG);
            throw error;
        }
        if (!updated || updated.length === 0) return fail(409, CHANGED);

        return NextResponse.json({ success: true });
    } catch (error: any) {
        console.error("users PATCH:", error?.message);
        return fail(500, "No se pudo actualizar el usuario.");
    }
}

// DELETE: retira el acceso al HOSTAL. Elimina la membresía (fila de hostal_users); si la fila está referenciada
// (p. ej. creó un servicio de comidas) se CONSERVA desactivada para no perder historial. La identidad global de Auth
// no se toca nunca. Un usuario sin fila en hostal_users → 404 sin ninguna operación.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("users:admin");
    if ("response" in auth) return auth.response;

    const id = parseUserId((await params).id);
    if (!id) return fail(400, "ID de usuario inválido");

    try {
        const current = await readUser(id);
        if (!current) return fail(404, NOT_FOUND);

        if (current.role === "superadmin" && current.is_active && !(await hasOtherActiveSuperadmin(id))) return fail(409, LAST_SUPERADMIN_MSG);

        const { data: gone, error: delError } = await supabaseAdmin.from("hostal_users").delete().eq("supabase_user_id", id).select("supabase_user_id");
        if (!delError) {
            if (!gone || gone.length === 0) return fail(404, NOT_FOUND); // ya la había retirado otra solicitud
            return NextResponse.json({ success: true, mode: "removed", message: "Acceso al hostal retirado. La cuenta global de acceso no se modificó." });
        }
        if (isLastSuperadminDbError(delError)) return fail(409, LAST_SUPERADMIN_MSG);
        if (!isFkViolation(delError)) throw delError;

        // La fila tiene registros asociados: se conserva desactivada (sin acceso al hostal, historial intacto).
        const { data: off, error: offError } = await supabaseAdmin
            .from("hostal_users")
            .update({ is_active: false, updated_at: new Date().toISOString() })
            .eq("supabase_user_id", id)
            .select("supabase_user_id");
        if (offError) {
            if (isLastSuperadminDbError(offError)) return fail(409, LAST_SUPERADMIN_MSG);
            throw offError;
        }
        if (!off || off.length === 0) return fail(409, CHANGED);
        return NextResponse.json({ success: true, mode: "deactivated", message: "El usuario tiene registros asociados: se conservó desactivado, sin acceso al hostal. La cuenta global de acceso no se modificó." });
    } catch (error: any) {
        console.error("users DELETE:", error?.message);
        return fail(500, "No se pudo retirar el acceso del usuario.");
    }
}

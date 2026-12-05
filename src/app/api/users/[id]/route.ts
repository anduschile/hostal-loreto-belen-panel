import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { userUpdateSchema, parseUserId } from "@/lib/validators/users";
import { authFailure, hasOtherActiveSuperadmin, anyActiveSuperadmin, isLastSuperadminDbError, LAST_SUPERADMIN_MSG } from "@/lib/users/admin";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const NOT_FOUND = "Usuario no encontrado.";
const CHANGED = "El usuario fue modificado por otra solicitud. Recarga los datos e inténtalo de nuevo.";

async function readUser(id: string) {
    const { data, error } = await supabaseAdmin
        .from("hostal_users")
        .select("supabase_user_id, full_name, role, is_active")
        .eq("supabase_user_id", id)
        .maybeSingle();
    if (error) throw error;
    return data as { supabase_user_id: string; full_name: string; role: string; is_active: boolean } | null;
}

// PATCH: Update user details (role, full_name). ID = supabase_user_id (UUID)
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

        const demoting = current.role === "superadmin" && current.is_active && d.role !== undefined && d.role !== "superadmin";
        if (demoting && !(await hasOtherActiveSuperadmin(id))) return fail(409, LAST_SUPERADMIN_MSG);

        // Escritura condicionada al rol leído (control optimista): no pisa un cambio concurrente.
        const { data: updated, error } = await supabaseAdmin
            .from("hostal_users")
            .update({ ...d, updated_at: new Date().toISOString() })
            .eq("supabase_user_id", id)
            .eq("role", current.role)
            .select("supabase_user_id");
        if (error) {
            if (isLastSuperadminDbError(error)) return fail(409, LAST_SUPERADMIN_MSG);
            throw error;
        }
        if (!updated || updated.length === 0) return fail(409, CHANGED);

        const revert = () => supabaseAdmin.from("hostal_users").update({ full_name: current.full_name, role: current.role }).eq("supabase_user_id", id);

        // Verificación posterior: dos degradaciones simultáneas no pueden dejar el sistema sin superadministrador.
        if (demoting && !(await anyActiveSuperadmin())) {
            await revert();
            return fail(409, LAST_SUPERADMIN_MSG);
        }

        // Metadatos de Auth (informativos): si no se pueden sincronizar se revierte, sin éxito silencioso.
        const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(id, {
            user_metadata: { full_name: d.full_name ?? current.full_name, role: d.role ?? current.role },
        });
        if (authError) {
            const f = authFailure(authError);
            console.error("users PATCH auth sync:", f.code);
            await revert();
            return fail(f.status === 404 ? 502 : f.status, "No se pudo sincronizar el usuario con el servicio de autenticación. No se realizaron cambios.");
        }

        return NextResponse.json({ success: true });
    } catch (error: any) {
        console.error("users PATCH:", error?.message);
        return fail(500, "No se pudo actualizar el usuario.");
    }
}

// DELETE: Remove user. Orden: desactivar (reversible) → borrar de Auth → borrar la fila. Un fallo intermedio deja
// el usuario DESACTIVADO (sin acceso) y el borrado reintentable, nunca "borrado a medias" con acceso vigente.
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
    const auth = await requirePermission("users:admin");
    if ("response" in auth) return auth.response;

    const id = parseUserId((await params).id);
    if (!id) return fail(400, "ID de usuario inválido");

    try {
        const current = await readUser(id);

        if (!current) {
            // Sin fila: puede ser un resto de un borrado parcial anterior (cuenta de Auth sin fila). Se limpia o se informa 404.
            const { error: e } = await supabaseAdmin.auth.admin.deleteUser(id);
            if (e) {
                const f = authFailure(e);
                return f.code === "user_not_found" ? fail(404, NOT_FOUND) : fail(f.status, f.message);
            }
            return NextResponse.json({ success: true });
        }

        const wasActiveSuper = current.role === "superadmin" && current.is_active;
        if (wasActiveSuper && !(await hasOtherActiveSuperadmin(id))) return fail(409, LAST_SUPERADMIN_MSG);

        // 1. Desactivar (corta el acceso al panel de inmediato)
        if (current.is_active) {
            const { data: off, error } = await supabaseAdmin
                .from("hostal_users")
                .update({ is_active: false, updated_at: new Date().toISOString() })
                .eq("supabase_user_id", id)
                .eq("is_active", true)
                .select("supabase_user_id");
            if (error) {
                if (isLastSuperadminDbError(error)) return fail(409, LAST_SUPERADMIN_MSG);
                throw error;
            }
            if (!off || off.length === 0) return fail(409, CHANGED);
            if (wasActiveSuper && !(await anyActiveSuperadmin())) {
                await supabaseAdmin.from("hostal_users").update({ is_active: true }).eq("supabase_user_id", id);
                return fail(409, LAST_SUPERADMIN_MSG);
            }
        }

        // 2. Auth
        const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(id);
        if (authError && authFailure(authError).code !== "user_not_found") {
            console.error("users DELETE auth:", authFailure(authError).code);
            return fail(502, "No se pudo eliminar la cuenta de acceso. El usuario quedó desactivado; vuelve a intentar la eliminación.");
        }

        // 3. Fila
        const { data: gone, error: delError } = await supabaseAdmin.from("hostal_users").delete().eq("supabase_user_id", id).select("supabase_user_id");
        if (delError) {
            console.error("users DELETE db:", delError.message);
            return fail(500, "La cuenta de acceso se eliminó pero no el registro del panel (queda desactivado). Vuelve a intentar la eliminación.");
        }
        if (!gone || gone.length === 0) return fail(409, CHANGED);

        return NextResponse.json({ success: true });
    } catch (error: any) {
        console.error("users DELETE:", error?.message);
        return fail(500, "No se pudo eliminar el usuario.");
    }
}

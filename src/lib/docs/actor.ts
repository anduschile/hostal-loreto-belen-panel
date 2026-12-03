// Identidad del responsable que se registra en el historial documental. Sale SIEMPRE de la sesión en el servidor.
import type { User } from "@supabase/supabase-js";
import { getUserProfile } from "@/lib/auth/server";

export async function actorRef(user: Pick<User, "id">): Promise<string> {
    let name = "usuario";
    try { name = (await getUserProfile(user.id))?.full_name?.trim() || name; } catch { /* el nombre es solo informativo */ }
    return `${name.slice(0, 60)} [${user.id.slice(0, 8)}]`;
}

// src/lib/auth/page.ts
// Autorización de páginas del panel en el SERVIDOR. Llamar al inicio de cada page.tsx / layout.tsx
// de servidor, ANTES de consultar datos: redirect() corta la renderización.
// (Un layout no basta para proteger una página: se renderizan en paralelo; por eso cada página
// que lee datos llama a esta función ella misma.)

import { redirect } from "next/navigation";
import { getSessionUser, getUserProfile } from "@/lib/auth/server";
import { PAGE_PERMISSIONS, ROLE_HOME, can, isPanelRole, type PanelPage } from "@/lib/auth/permissions";

/**
 * - sin sesión, usuario inactivo/sin fila o rol desconocido => /login (esa página no redirige de vuelta
 *   cuando /api/me responde 403, así que no hay bucle);
 * - rol válido sin permiso => página de inicio de su rol (que siempre es accesible para él).
 */
export async function requirePagePermission(page: PanelPage) {
    const user = await getSessionUser();
    if (!user) redirect("/login");

    const profile = await getUserProfile(user.id);
    if (!profile || !profile.is_active || !isPanelRole(profile.role)) redirect("/login");

    if (!can(profile.role, PAGE_PERMISSIONS[page])) {
        const home = ROLE_HOME[profile.role];
        // Defensa extra contra bucles: nunca redirigir a la misma página.
        redirect(home === page ? "/login" : home);
    }
    return { user, role: profile.role };
}

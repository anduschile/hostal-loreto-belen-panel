"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { AuthProvider } from "@/contexts/AuthContext";

/**
 * Rutas PÚBLICAS: se renderizan sin el proveedor de autenticación interno. Así la página de una cotización no crea el
 * cliente de Supabase del navegador, no consulta la sesión, no llama a /api/me ni puede redirigir al login.
 * Es la alternativa de menor impacto: no mueve ninguna ruta existente. Solo prefijos exactos (con «/» o fin de ruta).
 */
export const PUBLIC_PATH_PREFIXES = ["/cotizacion"] as const;

export function isPublicPath(pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    return PUBLIC_PATH_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + "/"));
}

export function AuthBoundary({ children }: { children: ReactNode }) {
    const pathname = usePathname();
    if (isPublicPath(pathname)) return <>{children}</>;
    return <AuthProvider>{children}</AuthProvider>;
}

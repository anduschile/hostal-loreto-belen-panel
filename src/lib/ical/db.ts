// LB-35 — Adaptador de base para el servidor: RPC propias de la sincronización iCal, solo con service_role (nunca con la clave anon).
import { createClient } from "@/lib/supabase/server";
import type { Db } from "./sync";

export function serverDb(): Db {
    const c = createClient();
    return {
        async rpc(fn, args) {
            const r = await c.rpc(fn, args ?? {});
            return { data: r.data, error: r.error ? { message: r.error.message } : null };
        },
    };
}

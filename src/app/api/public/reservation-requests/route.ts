import { jsonWithCors, preflightResponse } from "@/lib/public-api/cors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request) {
    return preflightResponse(req.headers.get("origin"));
}

// LB-RELEASE-04: candidato puente. Cierre incondicional durante migraciones y rollback.
// No interpreta variables de activación ni credenciales de testing. Para reabrir se requiere
// publicar otro candidato autorizado. No lee cuerpo, no importa clientes BD ni envía correos.
export async function POST(req: Request) {
    return jsonWithCors({ error: "servicio_deshabilitado" }, 503, req.headers.get("origin"));
}

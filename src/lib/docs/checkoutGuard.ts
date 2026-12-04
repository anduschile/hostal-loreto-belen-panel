// LB-EMP-02A — Comprobación documental EN EL SERVIDOR antes de registrar un check-out.
//  · Solo se exige revisión + observación; NUNCA se impide físicamente la salida ni se mantiene ocupada la habitación.
//  · Si la comprobación no puede ejecutarse por un fallo técnico, el check-out continúa (no se bloquea la habitación por un
//    problema de infraestructura) PERO un fallo NO equivale a «documentación completa»: se intenta dejar persistida una
//    «verificación pendiente» que el dashboard muestra hasta que pueda comprobarse. Si ni siquiera eso se puede guardar,
//    la respuesta lo informa (`verification: "no_registrada"`) y queda en el registro del servidor.
import { checkoutReview, listRefs, markVerificationPending, type Db, type DocRef, type Missing } from "./repository";
import { docControlEnabled } from "./config";
import { docReviewSchema } from "@/lib/validators/docs";

export type DocPendingBody = { ok: false; error: "documentacion_pendiente"; message: string; missing: Missing; registered: DocRef[] };
export type CheckoutGuardResult =
    | { proceed: true; reviewed: boolean; skipped?: "apagado" | "no_aplica" | "fallo_tecnico"; verification?: "pendiente" | "no_registrada" }
    | { proceed: false; status: 409; body: DocPendingBody }
    | { proceed: false; status: 409; body: { ok: false; error: string; code: "empresa_y_salida_simultaneas"; message: string } };

/** ¿La edición cambia la empresa a la vez que registra el check-out? `next === undefined` = la empresa no se envía (no cambia). */
export function companyChangesWithCheckout(prevCompanyId: number | null | undefined, nextCompanyId: number | null | undefined): boolean {
    if (nextCompanyId === undefined) return false;
    return (prevCompanyId ?? null) !== (nextCompanyId ?? null);
}
export const COMPANY_AND_CHECKOUT_MESSAGE =
    "No se puede cambiar la empresa y registrar el check-out en la misma edición: la documentación se comprueba contra la empresa vigente. Guarde primero el cambio de empresa (y resuelva su revisión documental si corresponde) y luego registre el check-out.";

/** ¿Este cambio de estado es un check-out nuevo? */
export function isNewCheckout(prevStatus: string | null | undefined, nextStatus: string | null | undefined): boolean {
    return nextStatus === "checked_out" && prevStatus !== "checked_out";
}

export async function guardCheckout(args: {
    reservationId: number; prevStatus: string | null | undefined; nextStatus: string | null | undefined;
    review: unknown; actor: string | (() => Promise<string>); db?: Db; enabled?: boolean;
    /** Solo para la edición de la reserva (PUT): empresa guardada y empresa que se pretende guardar. */
    prevCompanyId?: number | null; nextCompanyId?: number | null;
}): Promise<CheckoutGuardResult> {
    const enabled = args.enabled ?? docControlEnabled();
    if (!enabled) return { proceed: true, reviewed: false, skipped: "apagado" };
    if (!isNewCheckout(args.prevStatus, args.nextStatus)) return { proceed: true, reviewed: false, skipped: "no_aplica" };
    // La comprobación documental debe corresponder al estado EFECTIVO que se registra. Si la misma edición cambia la empresa, la comprobación
    // (hecha antes de guardar) se haría contra la empresa anterior: se rechaza y se pide hacerlo en dos pasos.
    if (companyChangesWithCheckout(args.prevCompanyId, args.nextCompanyId)) {
        return { proceed: false, status: 409, body: { ok: false, error: COMPANY_AND_CHECKOUT_MESSAGE, code: "empresa_y_salida_simultaneas", message: COMPANY_AND_CHECKOUT_MESSAGE } };
    }
    const parsed = args.review == null ? null : docReviewSchema.safeParse(args.review);
    const review = parsed?.success ? parsed.data : { acknowledged: false, justification: "" };
    let actor = "";
    try {
        actor = typeof args.actor === "function" ? await args.actor() : args.actor;
        const r = await checkoutReview(args.reservationId, review, actor, args.db);
        if (r.result === "completo") return { proceed: true, reviewed: false };
        if (r.result === "revisado") return { proceed: true, reviewed: true };
        const registered = (await listRefs(args.reservationId, args.db)).filter((d) => d.status === "vigente");
        return {
            proceed: false, status: 409,
            body: { ok: false, error: "documentacion_pendiente", message: "Faltan documentos de respaldo. Revise y deje una observación para continuar con el check-out.", missing: r.missing, registered },
        };
    } catch (e) {
        console.error("[docs] no se pudo comprobar la documentación del check-out; queda verificación pendiente:", (e as Error).message);
        try {
            await markVerificationPending(args.reservationId, "fallo técnico al comprobar el check-out", actor || "sistema", args.db);
            return { proceed: true, reviewed: false, skipped: "fallo_tecnico", verification: "pendiente" };
        } catch (e2) {
            console.error("[docs] tampoco se pudo registrar la verificación pendiente:", (e2 as Error).message);
            return { proceed: true, reviewed: false, skipped: "fallo_tecnico", verification: "no_registrada" };
        }
    }
}

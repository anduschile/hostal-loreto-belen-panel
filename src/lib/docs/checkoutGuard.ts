// LB-EMP-02A — Comprobación documental EN EL SERVIDOR antes de registrar un check-out.
//  · Solo se exige revisión + observación; NUNCA se impide físicamente la salida ni se mantiene ocupada la habitación.
//  · Si la comprobación no puede ejecutarse por un fallo técnico, el check-out continúa (no se bloquea la habitación por un
//    problema de infraestructura) PERO un fallo NO equivale a «documentación completa»: se intenta dejar persistida una
//    «verificación pendiente» que el dashboard muestra hasta que pueda comprobarse. Si ni siquiera eso se puede guardar,
//    la respuesta lo informa (`verification: "no_registrada"`) y queda en el registro del servidor.
import { checkoutReview, listRefs, markVerificationPending, recordHistoricalEntry, type Db, type DocRef, type Missing } from "./repository";
import { docControlEnabled, HOSTAL_TZ } from "./config";
import { isFinishedStatus, localDay } from "./exitControl";
import { docReviewSchema } from "@/lib/validators/docs";

export type DocPendingBody = { ok: false; error: "documentacion_pendiente"; message: string; missing: Missing; registered: DocRef[] };
export type CheckoutGuardResult =
    | { proceed: true; reviewed: boolean; skipped?: "apagado" | "no_aplica" | "fallo_tecnico"; verification?: "pendiente" | "no_registrada" }
    | { proceed: false; status: 409; body: DocPendingBody }
    | { proceed: false; status: 409; body: { ok: false; error: string; code: "empresa_y_salida_simultaneas" | "pasajeros_y_salida_simultaneos" | "checkout_directo_no_permitido"; message: string } };

/** ¿La edición cambia la empresa a la vez que registra el check-out? `next === undefined` = la empresa no se envía (no cambia). */
export function companyChangesWithCheckout(prevCompanyId: number | null | undefined, nextCompanyId: number | null | undefined): boolean {
    if (nextCompanyId === undefined) return false;
    return (prevCompanyId ?? null) !== (nextCompanyId ?? null);
}
export const COMPANY_AND_CHECKOUT_MESSAGE =
    "No se puede cambiar la empresa y registrar el check-out en la misma edición: la documentación se comprueba contra la empresa vigente. Guarde primero el cambio de empresa (y resuelva su revisión documental si corresponde) y luego registre el check-out.";
export const PASSENGERS_AND_CHECKOUT_MESSAGE =
    "No se puede cambiar el titular, los acompañantes o la cantidad de ocupantes y registrar el check-out en la misma edición: el CECO y los documentos se comprueban contra los pasajeros vigentes. Guarde primero el cambio de pasajeros y luego registre el check-out.";
export const DIRECT_CHECKOUT_CREATE_MESSAGE =
    "Para ingresar una estadía ya finalizada indique el motivo del ingreso histórico (10 a 300 caracteres): queda registrado con su usuario y fecha. Si el pasajero se retira hoy, cree la reserva y registre el check-out normal.";
export const HISTORICAL_DATE_MESSAGE =
    "El ingreso histórico solo admite estadías cuya salida es anterior a hoy (hora de Magallanes). Para una salida de hoy o futura cree la reserva y registre el check-out normal.";

/** Ocupantes y pasajeros efectivos de una operación (lo que la comprobación documental evalúa). */
export type PassengerState = { guest_id?: number | null; companions_json?: unknown; adults?: number | null; children?: number | null };
const norm = (v: unknown): string => {
    const arr = Array.isArray(v) ? v : [];
    return JSON.stringify(arr.map((c: any) => ({ g: Number.isInteger(Number(c?.guest_id)) && Number(c?.guest_id) > 0 ? Number(c.guest_id) : null, n: String(c?.name ?? "").trim().toLowerCase() }))
        .filter((c) => c.g !== null || c.n !== "").sort((a, b) => (a.g ?? 0) - (b.g ?? 0) || a.n.localeCompare(b.n)));
};
/** ¿La edición cambia titular, acompañantes u ocupantes declarados? Un campo no enviado (undefined) no cambia. */
export function passengersChange(prev: PassengerState | null | undefined, next: PassengerState | null | undefined): boolean {
    if (!prev || !next) return false;
    if (next.guest_id !== undefined && (prev.guest_id ?? null) !== (next.guest_id ?? null)) return true;
    if (next.companions_json !== undefined && norm(prev.companions_json) !== norm(next.companions_json)) return true;
    if (next.adults !== undefined && next.adults !== null && Number(prev.adults ?? 0) !== Number(next.adults)) return true;
    if (next.children !== undefined && next.children !== null && Number(prev.children ?? 0) !== Number(next.children)) return true;
    return false;
}

/** Crear una reserva DIRECTAMENTE en checked_out saltaría la comprobación: exige el ingreso histórico explícito (motivo, usuario y fecha en el historial)
 *  y SOLO para estadías cuya salida es anterior a hoy en Magallanes; las salidas de hoy o futuras usan el check-out normal. */
export function guardCreateAsCheckedOut(args: { status: string | null | undefined; historicalEntry: unknown; checkOut?: string | null; now?: Date; enabled?: boolean }):
    { ok: true; reason?: string } | { ok: false; status: 409; body: { ok: false; error: string; code: "checkout_directo_no_permitido" | "historico_fecha_invalida"; message: string } } {
    if (!(args.enabled ?? docControlEnabled()) || args.status !== "checked_out") return { ok: true };
    const reason = typeof (args.historicalEntry as any)?.reason === "string" ? (args.historicalEntry as any).reason.trim() : "";
    if (reason.length < 10 || reason.length > 300) return { ok: false, status: 409, body: { ok: false, error: DIRECT_CHECKOUT_CREATE_MESSAGE, code: "checkout_directo_no_permitido", message: DIRECT_CHECKOUT_CREATE_MESSAGE } };
    const out = String(args.checkOut ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(out) || out >= localDay(args.now ?? new Date(), HOSTAL_TZ))
        return { ok: false, status: 409, body: { ok: false, error: HISTORICAL_DATE_MESSAGE, code: "historico_fecha_invalida", message: HISTORICAL_DATE_MESSAGE } };
    return { ok: true, reason };
}
/** Tras crear la estadía histórica: deja el ingreso en el historial. Si no puede (fallo técnico) queda verificación pendiente; nunca bloquea ni da por completo. */
export async function recordHistoricalCreate(reservationId: number, reason: string, actor: () => Promise<string>, db?: Db): Promise<"registrado" | "pendiente" | "no_registrada"> {
    let who = "sistema";
    try {
        who = await actor();
        await recordHistoricalEntry(reservationId, reason, who, db);
        return "registrado";
    } catch (e) {
        console.error("[docs] no se pudo registrar el ingreso histórico; queda verificación pendiente:", (e as Error).message);
        try { await markVerificationPending(reservationId, "fallo técnico al registrar el ingreso histórico", who, db); return "pendiente"; }
        catch { return "no_registrada"; }
    }
}

/** ¿Este cambio de estado es un check-out nuevo? */
export function isNewCheckout(prevStatus: string | null | undefined, nextStatus: string | null | undefined): boolean {
    return nextStatus === "checked_out" && !isFinishedStatus(prevStatus);
}

export async function guardCheckout(args: {
    reservationId: number; prevStatus: string | null | undefined; nextStatus: string | null | undefined;
    review: unknown; actor: string | (() => Promise<string>); db?: Db; enabled?: boolean;
    /** Solo para la edición de la reserva (PUT): estado guardado y estado que se pretende guardar (empresa y pasajeros efectivos). */
    prevCompanyId?: number | null; nextCompanyId?: number | null;
    prevPassengers?: PassengerState | null; nextPassengers?: PassengerState | null;
}): Promise<CheckoutGuardResult> {
    const enabled = args.enabled ?? docControlEnabled();
    if (!enabled) return { proceed: true, reviewed: false, skipped: "apagado" };
    if (!isNewCheckout(args.prevStatus, args.nextStatus)) return { proceed: true, reviewed: false, skipped: "no_aplica" };
    // La comprobación documental debe corresponder al estado EFECTIVO que se registra. Si la misma edición cambia la empresa, la comprobación
    // (hecha antes de guardar) se haría contra la empresa anterior: se rechaza y se pide hacerlo en dos pasos.
    if (companyChangesWithCheckout(args.prevCompanyId, args.nextCompanyId)) {
        return { proceed: false, status: 409, body: { ok: false, error: COMPANY_AND_CHECKOUT_MESSAGE, code: "empresa_y_salida_simultaneas", message: COMPANY_AND_CHECKOUT_MESSAGE } };
    }
    if (passengersChange(args.prevPassengers, args.nextPassengers)) {
        return { proceed: false, status: 409, body: { ok: false, error: PASSENGERS_AND_CHECKOUT_MESSAGE, code: "pasajeros_y_salida_simultaneos", message: PASSENGERS_AND_CHECKOUT_MESSAGE } };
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

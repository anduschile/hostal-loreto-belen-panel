// LB-EMP — Validación (servidor) de las entradas del control documental y de las condiciones por empresa.
import { z } from "zod";
import { DOC_KINDS, REQUIRABLE_KINDS } from "@/lib/docs/kinds";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (AAAA-MM-DD)");
const text = (max: number) => z.string().trim().max(max);

export const docRefCreateSchema = z.object({
    kind: z.enum(DOC_KINDS),
    reference: z.string().trim().min(1, "La referencia es obligatoria").max(80),
    doc_date: isoDay.nullish(),
    origin: z.enum(["empresa", "hostal", "tributario_externo"]).nullish(),
    guest_id: z.number().int().positive().nullish(),
    notes: text(500).nullish(),
}).strict();

export const docRefInvalidateSchema = z.object({
    ref_id: z.number().int().positive(),
    reason: z.string().trim().min(5, "Indique el motivo (mínimo 5 caracteres)").max(300),
}).strict();

export const groupsSchema = z.array(z.array(z.enum(REQUIRABLE_KINDS)).min(1).max(5)).max(5);

/** CECO común de la reserva (basta uno vigente) o exigido individualmente por pasajero identificado. */
export const cecoModeSchema = z.enum(["reserva", "pasajero"]);

export const adjustTermsSchema = z.object({
    tracking: z.boolean(),
    ceco_required: z.boolean(),
    ceco_mode: cecoModeSchema.optional(),
    groups: groupsSchema,
    reason: z.string().trim().min(10, "Indique el motivo (mínimo 10 caracteres)").max(300),
}).strict();

export const companyTermsSchema = z.object({
    internal_quote: z.boolean(),
    send_quote_to_client: z.boolean(),
    direct_booking: z.boolean(),
    pending_roster_allowed: z.boolean(),
    ceco_required: z.boolean(),
    ceco_mode: cecoModeSchema.default("reserva"),
    doc_tracking: z.boolean(),
    notes: text(500).nullish(),
    groups: groupsSchema,
}).strict().superRefine((v, ctx) => {
    if (!v.doc_tracking && (v.ceco_required || v.groups.length > 0)) {
        ctx.addIssue({ code: "custom", path: ["doc_tracking"], message: "Para exigir CECO o documentos hay que activar el seguimiento documental." });
    }
});

/** Revisión previa al check-out: el servidor la exige cuando faltan documentos. */
export const docReviewSchema = z.object({
    acknowledged: z.boolean(),
    justification: text(300),
}).strict();
export type DocReview = z.infer<typeof docReviewSchema>;

/** Resolución explícita del cambio de empresa de una reserva con documentos. «sin_seguimiento» es una excepción: solo el superadministrador. */
export const companyChangeSchema = z.object({
    action: z.enum(["nuevas_condiciones", "sin_seguimiento"]),
    reason: z.string().trim().min(10, "Indique el motivo (mínimo 10 caracteres)").max(300),
}).strict();

/** Incorporación supervisada de estadías vigentes: se confirma la cantidad que el usuario vio (si el alcance cambió, se rechaza). */
export const incorporateCurrentSchema = z.object({ expected: z.number().int().min(0).max(5000) }).strict();

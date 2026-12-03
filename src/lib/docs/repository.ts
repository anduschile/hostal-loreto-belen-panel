// LB-EMP — Acceso a datos del control documental (solo servidor, service_role). Toda ESCRITURA pasa por RPC de la migración E01;
// las tablas solo se leen. Las funciones reciben el cliente para poder probarlas con una base simulada.
import { createClient } from "@/lib/supabase/server";
import type { ControlRow, PendingVerification } from "./exitControl";
export type { PendingVerification };

export type Db = {
    rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string; code?: string } | null }>;
    from: (table: string) => any;
};
const real = () => createClient() as unknown as Db;

/** Código de error de las RPC (el mensaje de PostgreSQL es el código), traducido a estado HTTP y texto para el usuario. */
const RPC_ERRORS: Record<string, [number, string]> = {
    RESERVA_NO_EXISTE: [404, "La reserva no existe."],
    EMPRESA_NO_EXISTE: [404, "La empresa no existe."],
    DOCUMENTO_NO_EXISTE: [404, "El documento no existe."],
    SIN_CONDICIONES: [409, "Esta reserva no tiene condiciones documentales registradas."],
    RESERVA_NO_APLICA: [409, "La reserva no corresponde a un servicio efectivo (cancelada, rechazada, bloqueada, pendiente o derivada)."],
    TIPO_INVALIDO: [400, "Tipo de documento no válido."],
    REFERENCIA_INVALIDA: [400, "La referencia es inválida (1 a 80 caracteres; observaciones hasta 500)."],
    FECHA_INVALIDA: [400, "La fecha del documento es inválida."],
    PROCEDENCIA_INVALIDA: [400, "La procedencia no corresponde al tipo de documento."],
    PASAJERO_NO_PERTENECE: [400, "El pasajero no pertenece a esta reserva."],
    MOTIVO_INVALIDO: [400, "El motivo es obligatorio y debe ser suficiente."],
    TERMINOS_INVALIDOS: [400, "Las condiciones enviadas no son válidas."],
    GRUPOS_INVALIDOS: [400, "Los grupos de documentos requeridos no son válidos."],
    REQUISITOS_SIN_SEGUIMIENTO: [400, "Para exigir CECO o documentos hay que activar el seguimiento documental."],
};
export class DocError extends Error {
    constructor(public code: string, public status: number, message: string) { super(message); }
}
export function toDocError(err: { message: string; code?: string } | null): DocError | null {
    if (!err) return null;
    const key = Object.keys(RPC_ERRORS).find((k) => err.message.includes(k));
    if (key) return new DocError(key, RPC_ERRORS[key][0], RPC_ERRORS[key][1]);
    // Cualquier otro error (p. ej. la migración E01 aún no aplicada) no se detalla al navegador.
    console.error("[docs] error de base de datos:", err.message);
    return new DocError("ERROR_INTERNO", 500, "No se pudo completar la operación documental.");
}
async function call<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await db.rpc(fn, args);
    const e = toDocError(error);
    if (e) throw e;
    return data as T;
}

export type DocRef = {
    id: number; reservation_id: number; guest_id: number | null; kind: string; category: string; reference: string; doc_date: string | null;
    origin: string; status: "vigente" | "invalidado"; notes: string | null; created_by: string | null; created_at: string;
    invalidated_at: string | null; invalidated_by: string | null; invalid_reason: string | null;
};
export type Missing = { tracked: boolean; commercial_missing: string[][]; ceco_missing: boolean; tax_pending: boolean };
export type ReservationTerms = {
    company_id: number; origin: string; tracking: boolean; ceco_required: boolean; required_groups: string[][];
    company_terms_version: number | null; snapshot_at: string; adjusted_at: string | null; adjust_reason: string | null;
};

/** Salidas con documentación pendiente hasta `horizon` (incluye las ya vencidas y las ya retiradas sin regularizar). */
export async function getDocControl(horizon: string, db: Db = real()): Promise<ControlRow[]> {
    const rows = await call<ControlRow[] | null>(db, "hostal_emp_doc_control", { p_horizon: horizon });
    return (rows ?? []).map((r) => ({ ...r, commercial_missing: (r.commercial_missing ?? []) as string[][] }));
}

/** Check-outs cuya comprobación documental no pudo hacerse (fallo técnico) y siguen sin verificarse. Un fallo NO equivale a «completo». */
export async function getPendingVerifications(db: Db = real()): Promise<PendingVerification[]> {
    return (await call<PendingVerification[] | null>(db, "hostal_emp_pending_verifications", {})) ?? [];
}
export async function markVerificationPending(reservationId: number, context: string, actor: string, db: Db = real()): Promise<{ result: "registrada" | "ya_pendiente" | "no_aplica" }> {
    return call(db, "hostal_emp_mark_verification_pending", { p_reservation_id: reservationId, p_context: context, p_actor: actor });
}
export async function verifyPending(reservationId: number, actor: string, db: Db = real()): Promise<{ result: "verificada" | "sin_pendiente"; missing?: Missing }> {
    return call(db, "hostal_emp_verify_pending", { p_reservation_id: reservationId, p_actor: actor });
}

/** Todo lo que necesita el bloque del dashboard. Si CUALQUIERA de las dos consultas falla, lanza: nunca se muestra «0 pendientes» por un fallo. */
export async function loadControl(horizon: string, db: Db = real()): Promise<{ rows: ControlRow[]; pending: PendingVerification[] }> {
    const [rows, pending] = await Promise.all([getDocControl(horizon, db), getPendingVerifications(db)]);
    return { rows, pending };
}

export async function getMissing(reservationId: number, db: Db = real()): Promise<Missing> {
    return call<Missing>(db, "hostal_emp_missing", { p_reservation_id: reservationId });
}

export async function listRefs(reservationId: number, db: Db = real()): Promise<DocRef[]> {
    const { data, error } = await db.from("hostal_doc_refs").select("*").eq("reservation_id", reservationId).order("id", { ascending: true });
    const e = toDocError(error);
    if (e) throw e;
    return (data ?? []) as DocRef[];
}

export async function getReservationTerms(reservationId: number, db: Db = real()): Promise<ReservationTerms | null> {
    const { data, error } = await db.from("hostal_reservation_doc_terms").select("*").eq("reservation_id", reservationId).maybeSingle();
    const e = toDocError(error);
    if (e) throw e;
    return (data as ReservationTerms | null) ?? null;
}

export type ReservationSummary = {
    id: number; code: string | null; status: string; check_in: string; check_out: string; company_id: number | null; guest_id: number | null;
    room_code: string | null; company_name: string | null; guest_name: string | null; invoice_status: string | null; fulfillment_type: string | null;
  /** Titular y acompañantes IDENTIFICADOS (con guest_id): los únicos a quienes se puede asociar un documento por pasajero. */
  passengers: { guest_id: number; name: string; titular: boolean }[];
};
export async function getReservationSummary(reservationId: number, db: Db = real()): Promise<ReservationSummary | null> {
    const { data, error } = await db.from("hostal_reservations")
        .select("id, code, status, check_in, check_out, company_id, guest_id, invoice_status, fulfillment_type, company_name_snapshot, companions_json, hostal_rooms ( code ), hostal_guests ( full_name ), hostal_companies ( name )")
        .eq("id", reservationId).maybeSingle();
    const e = toDocError(error);
    if (e) throw e;
    if (!data) return null;
    const one = (v: any) => (Array.isArray(v) ? v[0] : v);
    const passengers: ReservationSummary["passengers"] = [];
    if (data.guest_id) passengers.push({ guest_id: Number(data.guest_id), name: one(data.hostal_guests)?.full_name ?? "Titular", titular: true });
    for (const c of Array.isArray(data.companions_json) ? data.companions_json : []) {
        const gid = Number(c?.guest_id);
        if (Number.isInteger(gid) && gid > 0 && !passengers.some((p) => p.guest_id === gid)) passengers.push({ guest_id: gid, name: String(c?.name ?? `Acompañante ${gid}`), titular: false });
    }
    return {
        id: data.id, code: data.code ?? null, status: data.status, check_in: String(data.check_in).slice(0, 10), check_out: String(data.check_out).slice(0, 10),
        company_id: data.company_id ?? null, guest_id: data.guest_id ?? null, invoice_status: data.invoice_status ?? null, fulfillment_type: data.fulfillment_type ?? null,
        room_code: one(data.hostal_rooms)?.code ?? null, guest_name: one(data.hostal_guests)?.full_name ?? null,
        company_name: one(data.hostal_companies)?.name ?? data.company_name_snapshot ?? null, passengers,
    };
}

export type AddRefInput = { kind: string; reference: string; doc_date?: string | null; origin?: string | null; guest_id?: number | null; notes?: string | null };
export async function addDocRef(reservationId: number, input: AddRefInput, actor: string, db: Db = real()): Promise<{ result: "creada" | "duplicada"; id?: number }> {
    return call(db, "hostal_emp_add_doc_ref", {
        p_reservation_id: reservationId, p_kind: input.kind, p_reference: input.reference, p_doc_date: input.doc_date ?? null, p_origin: input.origin ?? null,
        p_guest_id: input.guest_id ?? null, p_notes: input.notes ?? null, p_actor: actor,
    });
}
export async function invalidateDocRef(refId: number, reason: string, actor: string, db: Db = real()): Promise<{ result: string; reservation_id: number }> {
    return call(db, "hostal_emp_invalidate_doc_ref", { p_ref_id: refId, p_reason: reason, p_actor: actor });
}
export async function adjustTerms(reservationId: number, v: { tracking: boolean; ceco_required: boolean; groups: string[][]; reason: string }, actor: string, db: Db = real()) {
    return call<{ result: string }>(db, "hostal_emp_adjust_reservation_terms", { p_reservation_id: reservationId, p_tracking: v.tracking, p_ceco_required: v.ceco_required, p_groups: v.groups, p_reason: v.reason, p_actor: actor });
}
export async function incorporateHistorical(reservationId: number, actor: string, db: Db = real()) {
    return call<{ result: string }>(db, "hostal_emp_incorporate_historical", { p_reservation_id: reservationId, p_actor: actor });
}
export type CheckoutReviewResult = { result: "completo" | "requiere_revision" | "revisado"; missing: Missing };
export async function checkoutReview(reservationId: number, review: { acknowledged: boolean; justification: string }, actor: string, db: Db = real()): Promise<CheckoutReviewResult> {
    return call(db, "hostal_emp_checkout_review", { p_reservation_id: reservationId, p_acknowledged: review.acknowledged, p_justification: review.justification, p_actor: actor });
}

// ---- Empresa ----
export type CompanyTerms = {
    internal_quote: boolean; send_quote_to_client: boolean; direct_booking: boolean; pending_roster_allowed: boolean; ceco_required: boolean; doc_tracking: boolean;
    notes: string | null; groups: string[][]; version: number | null; updated_at: string | null; configured: boolean;
};
export const DEFAULT_COMPANY_TERMS: CompanyTerms = {
    internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: false,
    notes: null, groups: [], version: null, updated_at: null, configured: false,
};
export async function getCompanyTerms(companyId: number, db: Db = real()): Promise<CompanyTerms> {
    const [t, g] = await Promise.all([
        db.from("hostal_company_terms").select("*").eq("company_id", companyId).maybeSingle(),
        db.from("hostal_company_doc_groups").select("group_no, doc_kind").eq("company_id", companyId).order("group_no").order("doc_kind"),
    ]);
    const e = toDocError(t.error) ?? toDocError(g.error);
    if (e) throw e;
    if (!t.data) return { ...DEFAULT_COMPANY_TERMS }; // empresa sin configuración: conservador (todo apagado)
    const groups: string[][] = [];
    for (const r of (g.data ?? []) as { group_no: number; doc_kind: string }[]) (groups[r.group_no - 1] ??= []).push(r.doc_kind);
    return {
        internal_quote: !!t.data.internal_quote, send_quote_to_client: !!t.data.send_quote_to_client, direct_booking: !!t.data.direct_booking,
        pending_roster_allowed: !!t.data.pending_roster_allowed, ceco_required: !!t.data.ceco_required, doc_tracking: !!t.data.doc_tracking,
        notes: t.data.notes ?? null, groups: groups.filter(Boolean), version: t.data.version ?? null, updated_at: t.data.updated_at ?? null, configured: true,
    };
}
export async function setCompanyTerms(companyId: number, v: Omit<CompanyTerms, "version" | "updated_at" | "configured">, actor: string, db: Db = real()) {
    const { groups, ...terms } = v;
    return call<{ version: number; groups: string[][] }>(db, "hostal_emp_set_company_terms", { p_company_id: companyId, p_terms: terms, p_groups: groups, p_actor: actor });
}

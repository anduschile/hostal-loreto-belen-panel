import { z } from "zod";

// SEG-04 / H-04: contrato de actualización de empresas (PATCH /api/companies/[id]).
// Editables = columnas del formulario de /panel/empresas (+ is_active para activar/desactivar).
// El servidor controla id, created_at y updated_at; las condiciones documentales (LB-EMP) viven en tablas aparte
// y solo se modifican por /api/companies/[id]/terms.
const text = (max: number) => z.string().max(max).nullable().optional();
const money = z.number().finite().min(0).max(1_000_000_000);

export const DISCOUNT_MSG = "El descuento porcentual no puede superar 100";

/** Regla sobre la combinación EFECTIVA tipo/valor (la del cuerpo completada con la guardada). */
export function discountError(type: string | null | undefined, value: number | null | undefined): string | null {
    return type === "porcentaje" && typeof value === "number" && value > 100 ? DISCOUNT_MSG : null;
}

export const companyUpdateSchema = z
    .strictObject({
        name: z.string().trim().min(1, "El nombre de la empresa es obligatorio").max(200).optional(), // NOT NULL: sin null
        rut: text(50),
        contact_name: text(200),
        contact_email: text(200),
        contact_phone: text(100),
        notes: text(2000),
        discount_type: z.enum(["porcentaje", "monto_fijo", "ninguno"]).optional(),
        discount_value: money.optional(),
        credit_days: z.number().int().min(0).max(3650).optional(),
        precio_preferencial: money.optional(),
        precio_normal: money.optional(),
        is_active: z.boolean().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, { message: "No hay campos para actualizar" })
    .refine((v) => discountError(v.discount_type, v.discount_value) === null, {
        message: DISCOUNT_MSG,
        path: ["discount_value"],
    });

export type CompanyUpdateValues = z.infer<typeof companyUpdateSchema>;

/** Identificador numérico positivo recibido en la URL; null si no lo es (evita "7abc", "1e3", "0", "-1"). */
export function parsePositiveId(raw: string): number | null {
    if (!/^[1-9]\d{0,15}$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : null;
}

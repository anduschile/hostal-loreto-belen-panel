// LB-EMP-02A — Tipos de referencia documental (módulo PURO, sin red). Debe coincidir con los CHECK de la migración E01.
// Separa tres cosas que NO deben mezclarse: autorización comercial (OC, HES…), centro de costo (CECO) y respaldos
// administrativos/tributarios. Una cotización NO es un tipo de documento: nunca satisface un requisito.

export const DOC_KINDS = ["oc", "hes", "ceco", "factura", "boleta", "constancia_alojamiento", "guia_despacho_externa", "confirmacion_empresa", "otro_respaldo"] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** Tipos que una empresa puede exigir como documentación comercial (grupos). El CECO tiene su propia bandera; lo tributario es aparte. */
export const REQUIRABLE_KINDS = ["oc", "hes", "confirmacion_empresa", "constancia_alojamiento", "otro_respaldo"] as const;
export type RequirableKind = (typeof REQUIRABLE_KINDS)[number];

export type DocCategory = "autorizacion_comercial" | "centro_costo" | "respaldo_administrativo" | "tributario";
export type DocOrigin = "empresa" | "hostal" | "tributario_externo";

export const KIND_LABEL: Record<DocKind, string> = {
    oc: "Orden de compra (OC)",
    hes: "HES",
    ceco: "CECO (centro de costo)",
    factura: "Factura",
    boleta: "Boleta",
    constancia_alojamiento: "Constancia de alojamiento",
    guia_despacho_externa: "Guía de despacho (registrada externamente)",
    confirmacion_empresa: "Confirmación de reserva de la empresa",
    otro_respaldo: "Otro respaldo comercial",
};

export const KIND_SHORT: Record<DocKind, string> = {
    oc: "OC", hes: "HES", ceco: "CECO", factura: "Factura", boleta: "Boleta", constancia_alojamiento: "Constancia",
    guia_despacho_externa: "Guía (externa)", confirmacion_empresa: "Confirmación empresa", otro_respaldo: "Otro respaldo",
};

export const CATEGORY_LABEL: Record<DocCategory, string> = {
    autorizacion_comercial: "Autorización comercial",
    centro_costo: "Centro de costo",
    respaldo_administrativo: "Respaldo administrativo",
    tributario: "Respaldo tributario",
};
export const ORIGIN_LABEL: Record<DocOrigin, string> = { empresa: "Empresa", hostal: "Hostal", tributario_externo: "Documento tributario externo" };

export function categoryOf(kind: DocKind): DocCategory {
    if (kind === "oc" || kind === "hes" || kind === "confirmacion_empresa" || kind === "otro_respaldo") return "autorizacion_comercial";
    if (kind === "ceco") return "centro_costo";
    if (kind === "constancia_alojamiento") return "respaldo_administrativo";
    return "tributario";
}

/** Procedencia por defecto (la base valida la coherencia tipo/procedencia). */
export function defaultOrigin(kind: DocKind): DocOrigin {
    const c = categoryOf(kind);
    if (c === "tributario") return "tributario_externo";
    return kind === "constancia_alojamiento" ? "hostal" : "empresa";
}

/** «OC o HES» / «OC y HES». */
export function describeGroups(groups: string[][] | null | undefined): string {
    const g = (groups ?? []).filter((x) => Array.isArray(x) && x.length);
    if (!g.length) return "Sin documentos comerciales requeridos";
    const name = (k: string) => KIND_SHORT[k as DocKind] ?? k;
    // orden canónico de presentación («OC o HES»), sin importar el orden en que la base devuelva las alternativas
    const rank = (k: string) => { const i = (REQUIRABLE_KINDS as readonly string[]).indexOf(k); return i < 0 ? 99 : i; };
    return g.map((alts) => [...alts].sort((a, b) => rank(a) - rank(b)).map(name).join(" o ")).join(" y ");
}

/** Texto de lo que falta: «OC o HES · CECO». En CECO por pasajero indica cuántos faltan; un cambio de empresa sin resolver se nombra aparte. */
export function describeMissing(commercial: string[][] | null | undefined, cecoMissing: boolean, extra?: { companyReview?: boolean; cecoGuests?: number; cecoUnidentified?: number }): string {
    const parts: string[] = [];
    if (extra?.companyReview) parts.push("Cambio de empresa: revisión pendiente");
    parts.push(...(commercial ?? []).map((g) => describeGroups([g])));
    if (cecoMissing) {
        const g = extra?.cecoGuests ?? 0, u = extra?.cecoUnidentified ?? 0;
        const det = [g > 0 ? `${g} pasajero${g === 1 ? "" : "s"}` : "", u > 0 ? `${u} sin identificar` : ""].filter(Boolean).join(", ");
        parts.push(det ? `CECO (${det})` : "CECO");
    }
    return parts.join(" · ") || "—";
}

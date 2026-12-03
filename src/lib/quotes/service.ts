// Flujo de cotizaciones con dependencias inyectadas (repositorio, PDF, correo),
// para poder probarlo sin base de datos ni correos reales.
import {
    addDays,
    normalizePassengers,
    normalizeDateMode,
    type DateMode,
    passengersError,
    passengersText,
    calculateQuote,
    withTableIva,
    normalizeDiscountType,
    COMPANY_DISCOUNT_LABEL,
    MANUAL_DISCOUNT_LABEL,
    type DiscountMode,
    formatQuoteCode,
    nightsBetween,
    effectiveDates,
    periodFromDates,
    validateDates,
    describeLine,
    stayText,
    OCCUPANCY_LABELS,
    OCCUPANCIES,
    type DiscountType,
    type Occupancy,
    type QuoteCalcResult,
    type QuoteStatus,
    type RateTable,
} from "./calc";
import { effectiveStatus, historyEventType, todayInChile, transitionCommercial, validateManualStatusChange, type CommercialEvent, type QuoteEvent } from "./stateMachine";

export type QuoteSettings = {
    validity_days: number;
    validity_provisional: boolean;
    mode: "automatico" | "revision";
    default_conditions: string;
};

export type QuoteRow = {
    id: number;
    number: number;
    company_id: number | null;
    company_name: string;
    company_rut: string | null;
    contact_name: string | null;
    contact_email: string | null;
    check_in: string;
    check_out: string;
    /** `dates`: una fecha ISO por noche. Las cotizaciones antiguas no la tienen (usan el rango check_in/check_out). */
    lines: { occupancy: Occupancy; rooms: number; nights: number; dates?: string[]; rate_override: number | null; rate_with_iva?: number; passengers?: string[]; date_mode?: DateMode }[];
    discount_type: DiscountType;
    discount_value: number;
    discount_label: string | null;
    gross: number;
    discount: number;
    net: number;
    iva: number;
    total: number;
    validity_days: number;
    valid_until: string | null;
    conditions: string | null;
    notes: string | null;
    status: QuoteStatus;
    sent_at: string | null;
    created_at?: string;
    /** Marca de versión de la fila (la usan las comprobaciones optimistas de edición y envío). */
    updated_at?: string;
    // LB-COT-02 (migración 02, aún NO aplicada): opcionales hasta que existan las columnas en la base.
    conversion_status?: "sin_reservas" | "pendiente_asignacion" | "conflicto_disponibilidad" | "reservas_generadas";
    first_sent_at?: string | null;
    responded_at?: string | null;
    accepted_via?: "cliente" | "recepcion" | null;
    rejection_reason?: string | null;
};

export type QuoteInput = {
    company_id?: number | null;
    company_name: string;
    company_rut?: string | null;
    contact_name?: string | null;
    contact_email?: string | null;
    check_in: string;
    check_out: string;
    /** `dates` opcional: si falta, la línea usa el rango entrada-salida de la cotización. */
    lines: { occupancy: Occupancy; rooms: number; dates?: string[]; rate_override?: number | null; rate_with_iva?: number | null; passengers?: unknown; date_mode?: unknown }[];
    /** «ninguno» | «empresa» | «manual». Si falta: «empresa» si la empresa tiene descuento; si no, «ninguno». */
    discount_mode?: DiscountMode;
    /** Solo modo manual */
    discount_type?: DiscountType;
    discount_value?: number;
    discount_reason?: string | null;
    validity_days?: number;
    conditions?: string | null;
    notes?: string | null;
};

export interface QuoteRepo {
    getRates(): Promise<RateTable>;
    getSettings(): Promise<QuoteSettings>;
    getCompanyDiscount(companyId: number): Promise<{ discount_type: DiscountType; discount_value: number } | null>;
    insertQuote(row: Omit<QuoteRow, "id" | "number" | "created_at">): Promise<QuoteRow>;
    getQuote(id: number): Promise<QuoteRow | null>;
    /**
     * `expectStatus`: compare-and-set. Si se indica y la fila ya no tiene ese estado, NO escribe y devuelve null
     * (otra operación —enviar, aceptar, editar— ganó la carrera). Sin `expectStatus` actualiza sin condición (uso heredado).
     * `expectUpdatedAt`: versión optimista. El estado solo no basta (una edición simultánea de un borrador conserva «borrador»
     * pero cambia las condiciones): si la fila ya no tiene esa marca, tampoco escribe y devuelve null.
     */
    updateQuote(id: number, patch: Partial<QuoteRow>, opts?: { expectStatus?: QuoteStatus; expectUpdatedAt?: string | null }): Promise<QuoteRow | null>;
    deleteQuote(id: number): Promise<void>;
    /**
     * Historial de eventos (envíos, decisiones). OPCIONAL: la tabla hostal_quote_events aún no existe en la base
     * (ver docs/LB-COT-02_migraciones_propuestas.sql); mientras no se aplique, el repositorio real no lo implementa.
     */
    recordEvent?(quoteId: number, event: QuoteEvent): Promise<void>;
}

export type ReviewLink = { url: string; tokenId?: number };

export type SendEmailParams = {
    toEmail: string;
    contactName?: string | null;
    code: string;
    pdfBuffer: Buffer;
    /** Una línea de texto por línea de habitaciones (fechas resumidas y subtotal), para el cuerpo del correo. */
    lineSummaries?: string[];
    /** Línea de estadía: «Entrada · Salida · N noches» o «Primera noche · Última noche (salida …)». */
    stay?: string;
    /** Pasajeros por línea de habitaciones (mismo orden que lineSummaries); «» si no hay. Texto libre: el correo lo escapa. */
    linePassengers?: string[];
    /** Enlace para revisar y responder la cotización (botón del correo). Si falta, el correo sale solo con el PDF. */
    reviewUrl?: string;
};

/**
 * Resultado del envío. `simulated`: el correo NO salió. `simulated:false` significa que el PROVEEDOR ACEPTÓ el mensaje
 * (Resend lo recibió y devolvió un id); NO garantiza que llegue a la bandeja del destinatario.
 */
export type SendEmailResult = { simulated: boolean; providerMessageId?: string | null };

const moneyCl = (n: number) => "$" + n.toLocaleString("es-CL");

/** «1 × Doble — Dom y lun, del 6 al 28 de diciembre: 8 noches — $440.000 neto» */
export function describeLines(quote: QuoteRow, calc: QuoteCalcResult): string[] {
    return calc.lines.map((l, i) => {
        return `${l.rooms} × ${OCCUPANCY_LABELS[l.occupancy]} — ${describeLine(quote.lines[i] ?? {}, quote.check_in, quote.check_out)} — ${moneyCl(l.subtotal)} neto`;
    });
}

export interface QuoteDeps {
    repo: QuoteRepo;
    renderPdf(quote: QuoteRow, calc: QuoteCalcResult): Promise<Buffer>;
    sendEmail(p: SendEmailParams): Promise<SendEmailResult>;
    /** Reloj inyectable (pruebas). Por omisión, la hora actual. */
    now?: () => Date;
    /** Emite el enlace público de revisión para el correo. Opcional; aún NO está conectado a ninguna base. */
    /**
     * Emite el enlace de revisión/respuesta de ESTE envío (token nuevo; solo se guarda su hash). `ctx.validUntil` es la vigencia que
     * tendrá la cotización tras el envío (en el primer envío se renueva), para ligar el enlace a esa versión exacta.
     * Devuelve la URL (y opcionalmente el id del token para el ciclo de vida) o null si el flujo de aceptación no está activo.
     */
    reviewLink?: (quote: QuoteRow, ctx: { validUntil: string | null; recipient: string; expectedUpdatedAt?: string | null }) => Promise<ReviewLink | string | null>;
    /** Resultado del envío para el enlace emitido: enviado (reemplaza los anteriores) o no enviado (se revoca el nuevo). */
    onLinkResult?: (r: { quoteId: number; tokenId?: number; sent: boolean }) => Promise<void>;
    /** ¿El correo saldrá de verdad (QUOTES_EMAIL_MODE=live)? Si no, el envío es simulado y no escribe nada. Por omisión: sí. */
    emailLive?: () => boolean;
}

export function validateQuoteInput(input: QuoteInput): string | null {
    if (!input.company_name?.trim()) return "Falta el nombre de la empresa.";
    if (!Array.isArray(input.lines) || !input.lines.length) return "Agrega al menos una línea de ocupación.";
    const rangeOk = nightsBetween(input.check_in, input.check_out) > 0;
    for (const l of input.lines) {
        if (!OCCUPANCIES.includes(l.occupancy)) return "Ocupación no válida.";
        if (!Number.isInteger(Number(l.rooms)) || Number(l.rooms) < 1) return "La cantidad de habitaciones debe ser 1 o más.";
        if (l.dates !== undefined && l.dates !== null) {
            const e = validateDates(l.dates);
            if (e) return e;
        } else if (!rangeOk) {
            return "El rango de fechas no es válido.";
        }
        const pe = passengersError(normalizePassengers(l.passengers));
        if (pe) return pe;
    }
    return null;
}

export function calcForRow(row: QuoteRow, rates: RateTable): QuoteCalcResult {
    return calculateQuote({
        lines: row.lines,
        rates,
        discount_type: row.discount_type,
        discount_value: row.discount_value,
    });
}

const FROZEN_RATES: RateTable = { single: 0, doble: 0, triple: 0, cuadruple: 0 };

/**
 * ÚNICA fuente de importes de una cotización ya creada (página pública, PDF, correo, conversión). Usa solo lo congelado en
 * la fila (cada línea guarda su tarifa): jamás tarifas vigentes. Devuelve null si la fila no permite reconstruir importes
 * coherentes (cotización histórica sin tarifas congeladas o con totales distintos a los guardados): en ese caso nada se
 * muestra ni se acepta electrónicamente con cifras que podrían diferir entre canales.
 */
export function frozenAmounts(row: QuoteRow): QuoteCalcResult | null {
    const c = calcForRow(row, FROZEN_RATES);
    if (c.has_missing_rates) return null;
    if (c.gross !== row.gross || c.discount !== row.discount || c.net !== row.net || c.iva !== row.iva || c.total !== row.total) return null;
    return c;
}

/** Invariantes aritméticos que deben cumplirse siempre (líneas = subtotal; subtotal − descuento = neto; neto + IVA = total). */
export function amountsInvariantErrors(c: { lines: { subtotal: number }[]; gross: number; discount: number; net: number; iva: number; total: number }): string[] {
    const e: string[] = [];
    if (c.lines.reduce((s, l) => s + l.subtotal, 0) !== c.gross) e.push("la suma de líneas no coincide con el subtotal");
    if (c.gross - c.discount !== c.net) e.push("subtotal − descuento no coincide con el neto");
    if (c.net + c.iva !== c.total) e.push("neto + IVA no coincide con el total");
    return e;
}

type ResolvedDiscount = { discount_type: DiscountType; discount_value: number; discount_label: string | null };
const NO_DISCOUNT: ResolvedDiscount = { discount_type: "ninguno", discount_value: 0, discount_label: null };

/** Decide y valida el descuento. Límites: porcentaje 0-100; monto fijo 0-bruto. */
async function resolveDiscount(deps: QuoteDeps, input: QuoteInput, gross: number): Promise<ResolvedDiscount> {
    const company = input.company_id ? await deps.repo.getCompanyDiscount(input.company_id) : null;
    const companyHas = !!company && normalizeDiscountType(company.discount_type) !== "ninguno" && Number(company.discount_value) > 0;
    const mode: DiscountMode = input.discount_mode ?? (companyHas ? "empresa" : "ninguno");

    if (mode === "ninguno") return NO_DISCOUNT;

    if (mode === "empresa") {
        if (!companyHas) throw new Error("La empresa elegida no tiene descuento configurado.");
        return {
            discount_type: normalizeDiscountType(company!.discount_type),
            discount_value: Number(company!.discount_value),
            discount_label: COMPANY_DISCOUNT_LABEL,
        };
    }

    if (mode === "manual") {
        const type = normalizeDiscountType(input.discount_type);
        if (type === "ninguno") throw new Error("Elige el tipo de descuento manual (porcentaje o monto fijo).");
        const value = Number(input.discount_value);
        if (!Number.isFinite(value) || value < 0) throw new Error("El valor del descuento no es válido.");
        if (type === "porcentaje" && value > 100) throw new Error("El porcentaje de descuento debe estar entre 0 y 100.");
        if (type === "monto_fijo" && value > gross) throw new Error("El descuento en monto fijo no puede superar el neto bruto de la cotización.");
        if (value === 0) return NO_DISCOUNT;
        return { discount_type: type, discount_value: value, discount_label: input.discount_reason?.trim() || MANUAL_DISCOUNT_LABEL };
    }

    throw new Error("Modo de descuento no válido.");
}

type QuoteFields = Omit<QuoteRow, "id" | "number" | "created_at" | "status" | "sent_at">;

/**
 * Valida y calcula todos los campos de una cotización. Los totales SIEMPRE se calculan en el servidor.
 * La tarifa efectiva de cada línea se guarda («congelada») en rate_override, para que un cambio
 * posterior en Tarifas no altere cotizaciones ya hechas.
 */
async function buildQuoteFields(deps: QuoteDeps, input: QuoteInput): Promise<QuoteFields> {
    const err = validateQuoteInput(input);
    if (err) throw new Error(err);

    const [rates, settings] = await Promise.all([deps.repo.getRates(), deps.repo.getSettings()]);

    // Noches por línea: las propias (`dates`) o, si faltan, las del rango entrada-salida. El servidor
    // las ordena y cuenta él mismo; cualquier «nights» que mande el navegador se ignora.
    // Tarifa: con IVA ingresada (rate_with_iva, exacta) > neta escrita a mano (rate_override) > tabla (se lee como con IVA).
    const rawLines = withTableIva(input.lines.map((l) => {
        const dates = effectiveDates({ dates: l.dates }, input.check_in, input.check_out);
        const passengers = normalizePassengers(l.passengers);
        const withIva = Math.round(Number(l.rate_with_iva));
        const dateMode = normalizeDateMode(l.date_mode); // metadato opcional: nunca afecta al cálculo
        return {
            occupancy: l.occupancy,
            rooms: Number(l.rooms),
            nights: dates.length,
            dates,
            rate_override: withIva > 0 ? null : Number(l.rate_override) > 0 ? Number(l.rate_override) : null,
            ...(withIva > 0 ? { rate_with_iva: withIva } : {}),
            ...(passengers.length ? { passengers } : {}),
            ...(dateMode ? { date_mode: dateMode } : {}),
        };
    }), rates);
    // check_in = fecha mínima; check_out = fecha máxima + 1 día (la tabla exige check_out > check_in)
    const period = periodFromDates(rawLines.flatMap((l) => l.dates))!;
    // 1) bruto sin descuento (sirve para validar el monto fijo)
    const base = calculateQuote({ lines: rawLines, rates });
    if (base.has_missing_rates) {
        throw new Error("Hay líneas con «tarifa sin cargar»: escribe la tarifa a mano o carga las tarifas.");
    }
    // 2) descuento según el modo; siempre se resuelve en el servidor
    const { discount_type, discount_value, discount_label } = await resolveDiscount(deps, input, base.gross);
    // 3) cálculo final: el descuento va sobre el neto, antes de IVA
    const calc = calculateQuote({ lines: rawLines, rates, discount_type, discount_value });
    const lines = rawLines.map((l, i) => ({ ...l, rate_override: calc.lines[i].rate })); // tarifa congelada

    const validity_days = input.validity_days && input.validity_days > 0 ? input.validity_days : settings.validity_days;
    const today = todayInChile((deps.now ?? (() => new Date()))());

    return {
        company_id: input.company_id ?? null,
        company_name: input.company_name.trim(),
        company_rut: input.company_rut?.trim() || null,
        contact_name: input.contact_name?.trim() || null,
        contact_email: input.contact_email?.trim() || null,
        check_in: period.check_in,
        check_out: period.check_out,
        lines,
        discount_type,
        discount_value,
        discount_label,
        gross: calc.gross,
        discount: calc.discount,
        net: calc.net,
        iva: calc.iva,
        total: calc.total,
        validity_days,
        valid_until: addDays(today, validity_days),
        conditions: input.conditions ?? settings.default_conditions,
        notes: input.notes?.trim() || null,
    };
}

/** Crea la cotización en borrador. */
export async function createQuote(deps: QuoteDeps, input: QuoteInput): Promise<QuoteRow> {
    const fields = await buildQuoteFields(deps, input);
    return deps.repo.insertQuote({ ...fields, status: "borrador", sent_at: null });
}

/** Edita una cotización. Solo en borrador; los totales se recalculan en el servidor. */
export async function updateQuoteDraft(deps: QuoteDeps, id: number, input: QuoteInput): Promise<QuoteRow> {
    const current = await deps.repo.getQuote(id);
    if (!current) throw new Error("Cotización no encontrada");
    if (current.status !== "borrador") throw new Error("Solo se pueden editar cotizaciones en borrador. Usa «Duplicar como nueva».");
    const fields = await buildQuoteFields(deps, input);
    const updated = await deps.repo.updateQuote(id, fields, { expectStatus: "borrador", expectUpdatedAt: current.updated_at ?? null });
    if (!updated) throw new Error("La cotización cambió mientras se editaba (¿se envió o la editó otra persona?). Recarga la página.");
    return updated;
}

/** Elimina una cotización. Solo en borrador. */
export async function deleteQuoteDraft(deps: QuoteDeps, id: number): Promise<void> {
    const current = await deps.repo.getQuote(id);
    if (!current) throw new Error("Cotización no encontrada");
    if (current.status !== "borrador") throw new Error("Solo se pueden eliminar cotizaciones en borrador.");
    await deps.repo.deleteQuote(id);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Genera el PDF y envía el correo. `toEmail` permite cambiar el destino antes de enviar.
 *
 * Contrato del estado (la máquina de estados vive en stateMachine.ts; aquí no se duplica):
 *  - Simulado o con error del proveedor: NO se escribe nada (ni estado, ni fecha de envío, ni vigencia).
 *  - Primer envío real (borrador): pasa a «enviada», registra sent_at y RENUEVA la vigencia desde la fecha de envío
 *    (antes la vigencia corría desde que se creó el borrador y podía llegar vencida al cliente).
 *  - Reenvío real de una «enviada» vigente: conserva estado y vigencia; solo actualiza sent_at.
 *  - Reenvío de una «aceptada»: copia informativa; conserva el estado.
 *  - «rechazada», «vencida» o una enviada cuya vigencia ya pasó: no se envía (se duplica como nueva).
 *  - «Enviada» = el proveedor aceptó el mensaje, no que haya sido entregado.
 */
export async function sendQuote(deps: QuoteDeps, id: number, opts: { toEmail?: string } = {}) {
    const now = deps.now ?? (() => new Date());
    let quote = await deps.repo.getQuote(id);
    if (!quote) throw new Error("Cotización no encontrada");

    // Elegibilidad ANTES de tocar nada (ni siquiera el correo de contacto).
    if (quote.status === "rechazada") throw new Error("La cotización fue rechazada. Duplícala como nueva para volver a enviarla.");
    if (effectiveStatus(quote, now()) === "vencida") throw new Error("La cotización venció. Duplícala como nueva para enviarla con vigencia renovada.");
    // Un borrador cuya vigencia ya pasó no se bloquea: el primer envío renueva la vigencia desde hoy.
    const commercialEvent: CommercialEvent | null =
        quote.status === "borrador" ? { type: "enviar" } : quote.status === "enviada" ? { type: "reenviar" } : null; // aceptada: copia informativa
    if (commercialEvent) {
        const t = transitionCommercial(quote, commercialEvent, now());
        if (!t.ok) throw new Error(t.reason);
    }

    const target = (opts.toEmail ?? quote.contact_email ?? "").trim();
    if (!target) throw new Error("La cotización no tiene correo de contacto.");
    if (!EMAIL_RE.test(target)) throw new Error("El correo de destino no es válido.");

    const first = quote.status === "borrador";
    // La vigencia se fija ANTES de generar el PDF: el PDF adjunto, la versión ligada al enlace y la cotización guardada
    // comparten exactamente la misma fecha (antes el PDF del primer envío imprimía la vigencia heredada del borrador).
    const validUntilAfter = first ? addDays(todayInChile(now()), quote.validity_days) : quote.valid_until;
    const sentView: QuoteRow = first ? { ...quote, valid_until: validUntilAfter } : quote;
    const rates = await deps.repo.getRates();
    const calc = frozenAmounts(sentView) ?? calcForRow(sentView, rates); // mismas cifras que la página pública
    const code = formatQuoteCode(quote.number);
    const pdfBuffer = await deps.renderPdf(sentView, calc);

    // RESERVA DEL ENVÍO (solo si el correo saldrá de verdad). Comparar solo el estado no basta: una edición simultánea de un
    // borrador conserva «borrador» pero cambia las condiciones. La reserva exige que la fila siga exactamente en la versión
    // leída (estado + marca de versión) y la avanza en la misma sentencia: de dos envíos simultáneos solo uno la obtiene
    // (el otro se detiene ANTES de emitir enlace o enviar nada, así no hay correos duplicados), y una edición que leyó la
    // versión anterior ya no puede escribir. Si algo cambió, no se envía nada.
    let version = quote.updated_at ?? null;
    if (deps.emailLive?.() ?? true) {
        const claimed = await deps.repo.updateQuote(id, {}, { expectStatus: quote.status, expectUpdatedAt: version });
        if (!claimed) throw new Error("La cotización cambió mientras se preparaba el envío (se editó, se envió o el cliente respondió). No se envió nada: recarga y revisa.");
        version = claimed.updated_at ?? version;
    }

    // Aceptada: copia informativa SIN enlace (no se emite ningún medio para decidir de nuevo).
    const rawLink = first || quote.status === "enviada" ? await deps.reviewLink?.(quote, { validUntil: validUntilAfter, recipient: target, expectedUpdatedAt: version }) : null;
    const link: ReviewLink | null = typeof rawLink === "string" ? { url: rawLink } : rawLink ?? null;
    const reviewUrl = link?.url;
    const linkDone = async (sent: boolean) => { if (link) await deps.onLinkResult?.({ quoteId: id, tokenId: link.tokenId, sent }); };
    const warnings: string[] = [];

    let result: SendEmailResult;
    try {
      result = await deps.sendEmail({
        toEmail: target,
        contactName: quote.contact_name,
        code,
        pdfBuffer,
        lineSummaries: describeLines(quote, calc),
        linePassengers: quote.lines.map((l) => passengersText(l.passengers)),
        stay: stayText(quote.lines, quote.check_in, quote.check_out).text,
        ...(reviewUrl ? { reviewUrl } : {}),
      });
    } catch (e) { await linkDone(false).catch(() => undefined); throw e; } // el proveedor rechazó: nada salió, el enlace nuevo se revoca

    // Modo simulado: el correo NO salió, así que la cotización NO cambia (y el enlace emitido se revoca).
    if (result.simulated) { await linkDone(false).catch(() => undefined); return { quote, simulated: true, pdfBytes: pdfBuffer.length, providerMessageId: null as string | null, recipient: target, warnings }; }

    const sentAt = now().toISOString();
    // El destinatario solo se persiste tras un envío real. Compare-and-set sobre el estado leído: si otra operación
    // (aceptar, rechazar, vencer) cambió la cotización mientras se enviaba, no se pisa su resultado.
    const patch: Partial<QuoteRow> = {
        ...(first ? { status: "enviada" as const, valid_until: validUntilAfter } : {}),
        ...(target !== quote.contact_email ? { contact_email: target } : {}),
        sent_at: sentAt,
    };
    // Desde aquí el proveedor YA aceptó el correo. Nunca se reintenta el envío por cuenta propia (duplicaría el mensaje).
    let updated: QuoteRow | null;
    try {
        updated = await deps.repo.updateQuote(id, patch, { expectStatus: quote.status, expectUpdatedAt: version });
    } catch (e: any) {
        // El correo salió y no sabemos si la base alcanzó a guardar el envío. El enlace NO se revoca (si el estado sí se guardó,
        // el cliente debe poder responder); recepción debe verificar antes de reenviar.
        throw new Error(`El proveedor aceptó el correo (id ${result.providerMessageId ?? "s/n"}), pero NO se pudo registrar el envío: ${e?.message ?? "error de base de datos"}. No lo reenvíes: revisa primero el estado de la cotización.`);
    }
    if (!updated) {
        await linkDone(false).catch(() => undefined); // el enlace del correo ya no corresponde a lo autorizado: se revoca
        throw new Error("El correo salió, pero la cotización cambió mientras se enviaba (otra persona la editó o el cliente respondió). El enlace del correo fue revocado. Revisa su estado actual antes de reenviar.");
    }
    // El correo salió y el envío quedó registrado. Los pasos de cierre no deshacen nada: si fallan, se informan.
    await linkDone(true).catch((e) => warnings.push(`No se pudieron revocar los enlaces anteriores: ${e?.message ?? "error"}`));
    // Historial (si el repositorio lo soporta): destinatario, momento e id del proveedor para seguimiento de entrega.
    await deps.repo.recordEvent?.(id, {
        type: commercialEvent ? historyEventType(commercialEvent) : "reenviada",
        actor: "recepcion",
        at: sentAt,
        detail: { to: target, provider_message_id: result.providerMessageId ?? null, delivery: "no_confirmada" },
    })?.catch?.((e: any) => warnings.push(`El envío no quedó en el historial: ${e?.message ?? "error"}`));
    return { quote: updated, simulated: false, pdfBytes: pdfBuffer.length, providerMessageId: result.providerMessageId ?? null, recipient: target, warnings };
}

/**
 * Cambio manual de estado pedido por recepción (reemplaza el PATCH libre). Solo desde «enviada» y con vigencia;
 * queda registrado como aceptación/rechazo de RECEPCIÓN (distinto de la aceptación electrónica del cliente).
 * No genera reservas: la conversión es un paso aparte (ver docs/LB-COT-02_cotizaciones_reservas.md §7).
 */
export async function changeQuoteStatusManually(deps: QuoteDeps, id: number, to: QuoteStatus): Promise<QuoteRow> {
    const now = deps.now ?? (() => new Date());
    const current = await deps.repo.getQuote(id);
    if (!current) throw new Error("Cotización no encontrada");
    const r = validateManualStatusChange(current, to, now());
    if (!r.ok) throw new Error(r.reason);
    const updated = await deps.repo.updateQuote(id, { status: r.next }, { expectStatus: current.status });
    if (!updated) throw new Error("La cotización cambió de estado mientras se procesaba. Recarga la página.");
    const type = to === "aceptada" ? "aceptada_recepcion" : to === "rechazada" ? "rechazada_recepcion" : "vencida";
    await deps.repo.recordEvent?.(id, { type, actor: "recepcion", at: now().toISOString() });
    return updated;
}

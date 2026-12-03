// LB-COT-02 — Modelo PURO del listado integrado de cotizaciones: acciones contextuales, filtros e indicadores.
// Sin React ni red, para poder probarlo. Ninguna acción cambia estados por sí sola: solo navega a pantallas ya protegidas.
import { effectiveStatus, type ConversionStatus } from "@/lib/quotes/stateMachine";
import type { QuoteRow } from "@/lib/quotes/service";

export const CONV_STYLE: Record<ConversionStatus, string> = {
    sin_reservas: "bg-slate-100 text-slate-600", pendiente_asignacion: "bg-amber-100 text-amber-800",
    conflicto_disponibilidad: "bg-red-100 text-red-700", reservas_generadas: "bg-emerald-100 text-emerald-700",
};

/** Respuesta de /api/quotes/summary (conteos calculados en la base, con su período y alcance declarados). */
export type Summary = {
    period: { days: number; since: string; basis: string };
    period_counts: { creadas: number; enviadas_vigentes: number; aceptadas: number; rechazadas: number; vencidas: number };
    attention: { pendientes_asignacion: number; conflictos: number; scope: string } | null;
};

export type RowAction = { key: string; label: string; href: string; primary?: boolean };
export type ListFlags = { conversion: boolean; acceptance: boolean };

/** ¿Aceptada con el flujo nuevo? Las aceptadas antes (accepted_via nulo) nunca generan reservas. */
export const isFlowAccepted = (q: Pick<QuoteRow, "status" | "accepted_via">) => q.status === "aceptada" && !!q.accepted_via;

/**
 * Acciones contextuales de una fila, según el estado EFECTIVO. Todas son enlaces a pantallas con sus propios permisos:
 * no abren ninguna vía nueva para modificar estados.
 */
export function quoteActions(q: QuoteRow, flags: ListFlags, now: Date = new Date()): RowAction[] {
    const st = effectiveStatus(q, now);
    const base = `/panel/cotizaciones/${q.id}`;
    const conv = (q.conversion_status ?? "sin_reservas") as ConversionStatus;
    switch (st) {
        case "borrador": return [{ key: "editar", label: "Editar", href: `/panel/cotizaciones?editar=${q.id}` }, { key: "enviar", label: "Enviar", href: `${base}#enviar`, primary: true }];
        case "enviada": return [{ key: "consultar", label: "Consultar", href: base }, { key: "reenviar", label: "Reenviar", href: `${base}#enviar` }];
        case "aceptada": {
            if (isFlowAccepted(q) && flags.conversion && conv === "pendiente_asignacion") return [{ key: "asignar", label: "Asignar habitaciones", href: `${base}/asignacion`, primary: true }, { key: "consultar", label: "Consultar", href: base }];
            if (isFlowAccepted(q) && flags.conversion && conv === "conflicto_disponibilidad") return [{ key: "resolver", label: "Resolver conflicto", href: `${base}/asignacion`, primary: true }, { key: "consultar", label: "Consultar", href: base }];
            if (isFlowAccepted(q) && conv === "reservas_generadas") return [{ key: "reservas", label: "Ver reservas", href: `${base}#reservas`, primary: true }];
            return [{ key: "consultar", label: "Consultar", href: base }];
        }
        case "rechazada":
        case "vencida": return [{ key: "consultar", label: "Consultar", href: base }, { key: "duplicar", label: "Duplicar como nueva", href: `/panel/cotizaciones?duplicar=${q.id}` }];
    }
}

export type ListFilters = { status: string; conversion: string; company: string };

/** Filtros sobre las filas YA cargadas (la tabla es una lista acotada; los indicadores NO se calculan con esto). */
export function filterQuotes(rows: QuoteRow[], f: ListFilters, now: Date = new Date()): QuoteRow[] {
    const text = f.company.trim().toLowerCase();
    return rows.filter((q) =>
        (!f.status || effectiveStatus(q, now) === f.status) &&
        (!f.conversion || (q.conversion_status ?? "sin_reservas") === f.conversion) &&
        (!text || q.company_name.toLowerCase().includes(text)));
}

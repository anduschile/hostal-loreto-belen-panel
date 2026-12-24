// LB-TAR-01 — cálculo del total de una reserva particular directa a partir de la tarifa
// pública (hostal_public_rates). Reutiliza exactamente el IVA_RATE/toNetRate de
// src/lib/quotes/calc.ts (fuente única del 19% en todo el repo): no se duplica el impuesto.

import { toNetRate } from "@/lib/quotes/calc";

/** nightly_rate_clp ya incluye IVA (convención del contrato WEB-67A): total = tarifa × noches. */
export function computeParticularTotal(nightlyRateClp: number, nights: number): number {
    if (!(nightlyRateClp > 0) || !(nights > 0)) return 0;
    return Math.round(nightlyRateClp) * Math.round(nights);
}

export type VatBreakdown = { total_clp: number; net_clp: number; iva_clp: number };

/** Desglose tributario del total (que ya incluye IVA) para mostrarlo en el formulario. */
export function breakdownWithIva(totalClp: number): VatBreakdown {
    const net = toNetRate(totalClp, "con_iva");
    return { total_clp: totalClp, net_clp: net, iva_clp: totalClp - net };
}

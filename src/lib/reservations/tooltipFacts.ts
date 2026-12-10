// PANEL-57B: datos que muestra el tooltip compacto del calendario (solo lo esencial; notas, acompañantes y facturación se quedan en el formulario).
import { formatCurrencyCLP } from "@/lib/formatters";
import { reservationStatusLabel } from "./statusLabel";

export type TooltipReservation = {
    guest_name?: string | null;
    code?: string | null;
    status?: string | null;
    company_name?: string | null;
    company_name_snapshot?: string | null;
    external_lodging_name?: string | null;
    check_in: string;
    check_out: string;
    adults?: number | null;
    children?: number | null;
    total_price?: number | null;
};

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

export function reservationTooltipFacts(r: TooltipReservation, roomLabel?: string) {
    const adults = Number(r.adults ?? 0), children = Number(r.children ?? 0);
    return {
        guest: r.guest_name?.trim() || "Sin huésped",
        code: r.code || null,
        status: reservationStatusLabel(r.status),
        company: (r.company_name || r.company_name_snapshot || "").trim() || null,
        room: roomLabel || r.external_lodging_name || null,
        checkIn: String(r.check_in).slice(0, 10),
        checkOut: String(r.check_out).slice(0, 10),
        guests: `${plural(adults, "adulto", "adultos")} · ${plural(children, "niño", "niños")}`,
        amount: formatCurrencyCLP(r.total_price),
    };
}

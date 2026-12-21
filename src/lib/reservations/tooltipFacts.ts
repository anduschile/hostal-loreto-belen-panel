// PANEL-57B / LB-CAL-03: ficha compacta; recupera los nombres de acompañantes del tooltip
// anterior a 5b93579. Documentos, contactos, notas y facturación permanecen en el formulario.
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
    companions_json?: unknown;
    total_price?: number | null;
};

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

export function reservationTooltipFacts(r: TooltipReservation, roomLabel?: string) {
    const adults = Number(r.adults ?? 0), children = Number(r.children ?? 0);
    const companions: unknown[] = Array.isArray(r.companions_json) ? r.companions_json : [];
    // Mismos formatos de nombre admitidos por el voucher: string, name o full_name.
    // No convertir IDs/objetos a texto ni deducir identidades por cantidad de ocupantes.
    const companionNames = companions.flatMap((companion) => {
        const entry = companion && typeof companion === "object" ? companion as Record<string, unknown> : null;
        const name = (typeof companion === "string" ? companion : null)
            ?? (typeof entry?.name === "string" && entry.name.trim() ? entry.name : null)
            ?? (typeof entry?.full_name === "string" ? entry.full_name : "");
        return name.trim() ? [name.trim()] : [];
    });
    return {
        guest: r.guest_name?.trim() || "Sin huésped",
        code: r.code || null,
        status: reservationStatusLabel(r.status),
        company: (r.company_name || r.company_name_snapshot || "").trim() || null,
        room: roomLabel || r.external_lodging_name || null,
        checkIn: String(r.check_in).slice(0, 10),
        checkOut: String(r.check_out).slice(0, 10),
        guests: `${plural(adults, "adulto", "adultos")} · ${plural(children, "niño", "niños")}`,
        companionNames,
        unnamedCompanions: companions.length - companionNames.length,
        amount: formatCurrencyCLP(r.total_price),
    };
}

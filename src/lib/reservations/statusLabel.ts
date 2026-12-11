// PANEL-57: etiquetas visibles (español) de los estados de reserva.
// Solo cambia lo que se MUESTRA: los valores internos (pending, confirmed, rechazada…) no se tocan.

const LABELS: Record<string, string> = {
    pending: "Pendiente de confirmación",
    confirmed: "Confirmada",
    checked_in: "Check-in realizado",
    checked_out: "Check-out realizado",
    salida: "Salida",
    rechazada: "Rechazada",
    cancelled: "Cancelada",
    canceled: "Cancelada",
    blocked: "Bloqueada",
    no_show: "No se presentó",
    expired: "Vencida",
};

/** Etiqueta en español del estado; un estado desconocido se muestra tal cual (nunca se oculta). */
export function reservationStatusLabel(status: string | null | undefined): string {
    const s = String(status ?? "").trim();
    if (!s) return "Sin estado";
    return LABELS[s] ?? LABELS[s.toLowerCase()] ?? s;
}

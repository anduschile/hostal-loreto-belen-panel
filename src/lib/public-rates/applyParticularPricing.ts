// LB-TAR-01 — fijación de precio en SERVIDOR para reservas particulares directas creadas
// desde el panel (POST /api/reservations). Se aplica solo cuando:
//   - fulfillment_type === "INTERNAL" (no es una derivación externa/OTA)
//   - company_id es null (no es una reserva con convenio de empresa: esas tienen sus
//     propias reglas de descuento, no la tarifa pública)
//   - status !== "blocked" (un bloqueo técnico de calendario no es una venta)
//   - source NO es un canal OTA (el formulario del panel permite registrar a mano una
//     reserva de Booking/Airbnb/Expedia con source="booking"/"airbnb"/"expedia": esas
//     tienen su propia tarifa pactada con el canal, nunca la tarifa pública)
//   - tiene room_id (de dónde se obtiene el tipo físico de habitación)
// Las reservas importadas automáticamente por iCal nunca llegan por esta ruta: isReservedSource
// ya las bloquea antes de llegar aquí (ver POST /api/reservations). Las solicitudes web
// tampoco: llegan por /api/public/reservation-requests, una ruta y una función SQL distintas.
//
// El precio del cliente SOLO se respeta si: (a) hay una excepción autorizada (superadmin,
// con motivo) o (b) no existe tarifa pública configurada para ese tipo (no se fuerza un 0).
// En cualquier otro caso se sobrescribe con el total calculado por el servidor: nunca se
// confía en un total_price enviado por el cliente como fuente de verdad del precio.

import { createClient } from "@/lib/supabase/server";
import { nightsBetweenISO } from "@/lib/reservations/move";
import { ROOM_TYPES } from "@/lib/public-api/schema";
import { getPublicRate } from "./repository";
import { computeParticularTotal } from "./pricing";

export type ParticularPricingInfo =
    | { applied: true; room_type: string; nightly_rate_clp: number; nights: number; canonical_total_clp: number; overridden: boolean }
    | { applied: false; reason: "no_aplica" | "sin_tarifa_configurada" };

const OTA_SOURCES = new Set(["booking", "airbnb", "expedia"]);

export async function applyParticularPricing(params: {
    roomId: number | null | undefined;
    fulfillmentType: string | null | undefined;
    companyId: number | null | undefined;
    status: string | null | undefined;
    source: string | null | undefined;
    checkIn: string;
    checkOut: string;
    clientTotalPrice: number | null | undefined;
    overrideAuthorized: boolean;
    overrideReason?: string | null;
}): Promise<{ total_price: number | null; info: ParticularPricingInfo }> {
    const { roomId, fulfillmentType, companyId, status, source, checkIn, checkOut, clientTotalPrice, overrideAuthorized, overrideReason } = params;

    const isParticularDirect =
        fulfillmentType === "INTERNAL" &&
        companyId == null &&
        status !== "blocked" &&
        !OTA_SOURCES.has(String(source ?? "").toLowerCase()) &&
        !!roomId;
    const fallback = clientTotalPrice === undefined ? null : clientTotalPrice;
    if (!isParticularDirect) {
        return { total_price: fallback, info: { applied: false, reason: "no_aplica" } };
    }

    const { data: room, error } = await createClient()
        .from("hostal_rooms")
        .select("room_type")
        .eq("id", roomId)
        .maybeSingle();
    const roomType = typeof room?.room_type === "string" ? room.room_type.toLowerCase() : null;
    if (error || !room || !roomType || !ROOM_TYPES.includes(roomType as any)) {
        // La habitación no se pudo resolver, o su tipo no es uno de los cuatro confirmados: no
        // es responsabilidad de este módulo bloquear la creación (guardOverlap/la FK ya validan
        // la habitación por su cuenta); simplemente no hay tarifa pública que aplicar.
        return { total_price: fallback, info: { applied: false, reason: "no_aplica" } };
    }

    const nightlyRate = await getPublicRate(roomType);
    if (nightlyRate === null) {
        // Sin tarifa pública configurada para este tipo: se respeta el ingreso manual, nunca
        // se fuerza un 0 como si fuera el precio real.
        return { total_price: fallback, info: { applied: false, reason: "sin_tarifa_configurada" } };
    }

    const nights = nightsBetweenISO(checkIn, checkOut);
    const canonicalTotal = computeParticularTotal(nightlyRate, nights);

    const hasReason = typeof overrideReason === "string" && overrideReason.trim() !== "";
    const clientDiffers = clientTotalPrice != null && Math.round(Number(clientTotalPrice)) !== canonicalTotal;
    const overridden = overrideAuthorized && hasReason && clientDiffers;

    return {
        total_price: overridden ? Math.round(Number(clientTotalPrice)) : canonicalTotal,
        info: { applied: true, room_type: roomType, nightly_rate_clp: nightlyRate, nights, canonical_total_clp: canonicalTotal, overridden },
    };
}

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
// El precio del cliente SOLO se respeta si no existe tarifa pública configurada para ese tipo
// (no se fuerza un 0) o si la reserva no es particular directa (no_aplica). Para una reserva
// particular directa CON tarifa pública, el total_price que mande el cliente se IGNORA por
// completo: nunca se confía en él como fuente de verdad del precio, ni siquiera para detectar
// una excepción. Una excepción tarifaria solo puede expresarse como una tarifa POR NOCHE
// alternativa (overrideNightlyRateClp), nunca como un total de estadía directamente — ver
// LB-TAR-01 Fase 3B: ingresar una excepción como total llevó a una ambigüedad real en testing
// (reserva #373: $90.000 se tecleó queriendo decir "por noche" y el sistema lo tomó como total
// de 2 noches).

import { createClient } from "@/lib/supabase/server";
import { nightsBetweenISO } from "@/lib/reservations/move";
import { ROOM_TYPES } from "@/lib/public-api/schema";
import { getPublicRate } from "./repository";
import { computeParticularTotal } from "./pricing";

export type ParticularPricingInfo =
    | {
          applied: true;
          room_type: string;
          nightly_rate_clp: number;
          nights: number;
          canonical_total_clp: number;
          overridden: boolean;
          effective_nightly_rate_clp: number;
          effective_total_clp: number;
      }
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
    /** Excepción tarifaria expresada como tarifa POR NOCHE (nunca como total de estadía). */
    overrideNightlyRateClp?: number | null;
}): Promise<{ total_price: number | null; info: ParticularPricingInfo }> {
    const { roomId, fulfillmentType, companyId, status, source, checkIn, checkOut, clientTotalPrice, overrideAuthorized, overrideReason, overrideNightlyRateClp } = params;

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

    // La excepción se valida siempre como tarifa POR NOCHE, nunca como un total de estadía
    // directamente: un total que "casualmente" coincide con lo que mandó el cliente no basta
    // (y el total_price del cliente ya no se usa para nada en esta rama, ni para detectar la
    // excepción ni como valor a respetar — ver nota al inicio del archivo).
    const hasReason = typeof overrideReason === "string" && overrideReason.trim() !== "";
    const nightlyOverrideValid =
        overrideNightlyRateClp != null &&
        Number.isFinite(Number(overrideNightlyRateClp)) &&
        Number(overrideNightlyRateClp) > 0;
    const nightlyDiffers = nightlyOverrideValid && Math.round(Number(overrideNightlyRateClp)) !== nightlyRate;
    const overridden = overrideAuthorized && hasReason && nightlyDiffers;

    const effectiveNightlyRate = overridden ? Math.round(Number(overrideNightlyRateClp)) : nightlyRate;
    const effectiveTotal = overridden ? computeParticularTotal(effectiveNightlyRate, nights) : canonicalTotal;

    return {
        total_price: effectiveTotal,
        info: {
            applied: true,
            room_type: roomType,
            nightly_rate_clp: nightlyRate,
            nights,
            canonical_total_clp: canonicalTotal,
            overridden,
            effective_nightly_rate_clp: effectiveNightlyRate,
            effective_total_clp: effectiveTotal,
        },
    };
}

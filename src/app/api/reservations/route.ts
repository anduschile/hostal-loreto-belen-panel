import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import {
    getReservations,
    createReservation,
    updateReservation,
    deleteReservation,
} from "@/lib/data/reservations";

import {
    ReservationSchema,
    ReservationUpdateSchema,
} from "@/lib/validators/reservations";
import { guardOverlap, fetchStoredReservation, overlapRejection, originRejection } from "@/lib/reservations/overlapGuard";
import { appendNote, isReservedSource, resolveManualSource } from "@/lib/reservations/overlap";
import { buildDatesEditNote, nightsBetweenISO } from "@/lib/reservations/move";
import { guardCheckout, guardCreateAsCheckedOut, recordHistoricalCreate } from "@/lib/docs/checkoutGuard";
import { actorRef } from "@/lib/docs/actor";
import { VERSION_CONFLICT_CODE, VERSION_CONFLICT_MESSAGE, VERSION_REQUIRED_CODE, isVersionConflict, parseExpectedVersion, sameVersion } from "@/lib/reservations/version";
import { applyParticularPricing } from "@/lib/public-rates/applyParticularPricing";
import { decideEditPrice } from "@/lib/reservations/priceLock";
import { companySnapshots, fetchStoredPrice, officialNightlyRate, recordPriceException } from "@/lib/reservations/priceState";

/** PANEL-55 C: 409 con código identificable; no se escribió nada. */
function versionConflictResponse() {
    return NextResponse.json({ ok: false, error: "reserva_modificada", code: VERSION_CONFLICT_CODE, message: VERSION_CONFLICT_MESSAGE }, { status: 409 });
}

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
    const auth = await requirePermission("reservations:read");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const from = searchParams.get("from") || undefined;
        const to = searchParams.get("to") || undefined;
        const status = searchParams.get("status") || undefined;
        const roomIdParam = searchParams.get("room_id");
        const companyIdParam = searchParams.get("company_id");

        const roomId = roomIdParam ? Number(roomIdParam) : undefined;
        const companyId = companyIdParam ? Number(companyIdParam) : undefined;

        const data = await getReservations({
            fromDate: from,
            toDate: to,
            status,
            roomId,
            companyId,
        });

        return NextResponse.json({ ok: true, data });
    } catch (e: any) {
        return NextResponse.json(
            { ok: false, error: e.message },
            { status: 500 }
        );
    }
}

import { upsertExternalReservationPayments } from "@/lib/data/payments";

// ... imports remain the same

export async function POST(req: Request) {
    const auth = await requirePermission("reservations:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();

        // NORMALIZACIÓN DE PAYLOAD
        // Si es INTERNAL, limpiamos los campos externos para evitar errores de validación
        if (body.fulfillment_type === 'INTERNAL') {
            body.external_sale_total = undefined;
            body.external_supplier_cost_total = undefined;
            body.external_lodging_name = undefined;
            body.external_notes = undefined;
        }

        const parsed = ReservationSchema.parse(body);

        // LB-37B: el origen de canal (ical:/channel:) lo establece solo la importación iCal, nunca una alta manual.
        if (isReservedSource(parsed.source)) {
            return NextResponse.json({ ok: false, error: "origen_reservado" }, { status: 403 });
        }

        // Si es external, asegurar que room_id no rompa FK if using 0 or null?
        // En data layer `mapToDb` lo pasamos. Si la DB admite null, bien.
        // Si no, la DB fallará. Asumimos que la migración corrió y room_id es nullable.

        // Validación de solapamiento en el servidor (409 habitacion_ocupada si hay conflicto).
        const guard = await guardOverlap({
            prev: null,
            next: parsed,
            excludeId: null,
            allowOverlap: body.allow_overlap === true,
        });
        if ("response" in guard) return guard.response;
        if (guard.notesLine) parsed.notes = appendNote(parsed.notes, guard.notesLine);

        // LB-EMP: una reserva NO puede nacer directamente en «checked_out» saltándose la comprobación documental; la estadía histórica legítima
        // se ingresa con un motivo explícito (queda con usuario y fecha en el historial). No bloquea la salida ni mantiene habitaciones ocupadas.
        const direct = guardCreateAsCheckedOut({ status: parsed.status, historicalEntry: body.historical_entry, checkOut: parsed.check_out });
        if ("body" in direct) return NextResponse.json(direct.body, { status: direct.status });

        // LB-TAR-01: para una reserva particular directa (INTERNAL, sin empresa, sin bloqueo
        // técnico), el total se recalcula y valida en servidor a partir de la tarifa pública
        // vigente (nunca se confía en el total_price que mandó el cliente). Una excepción
        // tarifaria solo la puede autorizar superadmin, y solo con motivo explícito.
        const pricing = await applyParticularPricing({
            roomId: parsed.room_id,
            fulfillmentType: parsed.fulfillment_type,
            companyId: parsed.company_id,
            status: parsed.status,
            source: parsed.source,
            checkIn: parsed.check_in,
            checkOut: parsed.check_out,
            clientTotalPrice: parsed.total_price,
            overrideAuthorized: auth.role === "superadmin",
            overrideReason: typeof body.price_override_reason === "string" ? body.price_override_reason : null,
            // LB-TAR-01 Fase 3B: la excepción se expresa como tarifa POR NOCHE, nunca como total
            // de estadía (evita la ambigüedad observada en testing, reserva #373).
            overrideNightlyRateClp:
                typeof body.price_override_nightly_rate_clp === "number"
                    ? body.price_override_nightly_rate_clp
                    : typeof body.price_override_nightly_rate_clp === "string" && body.price_override_nightly_rate_clp.trim() !== ""
                      ? Number(body.price_override_nightly_rate_clp)
                      : null,
        });
        parsed.total_price = pricing.total_price ?? parsed.total_price;
        // LB-COORD-32: un bloqueo no lleva precio (evita fijarlo y después convertirlo en reserva).
        if (auth.role !== "superadmin" && parsed.status === "blocked") parsed.total_price = 0;
        // LB-COORD-32: las condiciones del convenio salen de la base, no del navegador.
        Object.assign(parsed, await companySnapshots(parsed.company_id));
        if (pricing.info.applied && pricing.info.overridden) {
            parsed.notes = appendNote(
                parsed.notes,
                `Excepción tarifaria autorizada por ${await actorRef(auth.user)}: ${body.price_override_reason} ` +
                    `(tarifa oficial ${pricing.info.room_type}: $${pricing.info.nightly_rate_clp}/noche × ${pricing.info.nights} noche(s) = $${pricing.info.canonical_total_clp}; ` +
                    `tarifa excepcional: $${pricing.info.effective_nightly_rate_clp}/noche × ${pricing.info.nights} noche(s) = $${pricing.info.effective_total_clp}).`
            );
        }

        const created = await createReservation(parsed, { overlapActor: "actor" in guard ? guard.actor : null });
        if (pricing.info.applied && pricing.info.overridden) {
            // La nota de la reserva ya quedó escrita con ella; este registro aparte no debe deshacer un alta hecha.
            try {
                await recordPriceException({ reservation_id: created.id, actor: await actorRef(auth.user), old_total: pricing.info.canonical_total_clp, new_total: pricing.info.effective_total_clp, reason: String(body.price_override_reason) });
            } catch (e) {
                console.error((e as Error).message);
            }
        }
        const histVerification = "reason" in direct && direct.reason ? await recordHistoricalCreate(created.id, direct.reason as string, () => actorRef(auth.user)) : null;

        // --- TRIGGER PAGOS EXTERNOS ---
        if (parsed.fulfillment_type === 'EXTERNAL') {
            await upsertExternalReservationPayments(
                created.id,
                parsed.external_lodging_name || "Desconocido",
                parsed.external_sale_total || 0,
                parsed.external_supplier_cost_total || 0,
                parsed.check_in
            );
        }

        return NextResponse.json({ ok: true, data: created, ...(histVerification && histVerification !== "registrado" ? { doc_verification: histVerification } : {}), ...(pricing.info.applied ? { public_rate_applied: pricing.info } : {}) });
    } catch (e: any) {
        // LB-37A: la base rechazó el cruce al escribir (otra operación ocupó la habitación después de la validación previa).
        const busy = overlapRejection(e) ?? originRejection(e);
        if (busy) return busy;
        return NextResponse.json(
            { ok: false, error: e.message },
            { status: 400 }
        );
    }
}

export async function PUT(req: Request) {
    const auth = await requirePermission("reservations:write");
    if ("response" in auth) return auth.response;

    try {
        const body = await req.json();

        // NORMALIZACIÓN DE PAYLOAD (Igual que POST)
        if (body.fulfillment_type === 'INTERNAL') {
            body.external_sale_total = undefined;
            body.external_supplier_cost_total = undefined;
            body.external_lodging_name = undefined;
            body.external_notes = undefined;
        }

        const parsed = ReservationUpdateSchema.parse(body);

        // PANEL-55 C: la edición exige la versión (updated_at) de la reserva que el operador cargó. Sin ella no se escribe (falla cerrado): un cliente antiguo o una
        // petición manual no puede sobrescribir en silencio. La comprobación definitiva es atómica en la escritura (abajo); esta es solo la salida temprana sin efectos.
        const expectedVersion = parseExpectedVersion(body.expected_updated_at);
        if (!expectedVersion) {
            return NextResponse.json({ ok: false, error: "version_requerida", code: VERSION_REQUIRED_CODE, message: "Falta la versión de la reserva: recargue la página y vuelva a abrir el formulario." }, { status: 428 });
        }

        // Solo se valida si cambió habitación/fechas/estado hacia uno que bloquea.
        const prev = await fetchStoredReservation(parsed.id);
        if (!prev) return NextResponse.json({ ok: false, error: "reserva_inexistente" }, { status: 404 });
        if (!sameVersion(prev.updated_at, expectedVersion)) return versionConflictResponse();

        // LB-37B: el origen de canal no se escribe a mano ni se pierde: una reserva importada conserva su origen y una manual no puede adoptar uno de canal.
        const src = resolveManualSource(prev?.source, parsed.source);
        if ("error" in src) return NextResponse.json({ ok: false, error: src.error }, { status: 403 });
        parsed.source = src.source;

        // LB-COORD-32: candado tarifario. El importe acordado se conserva; ver lib/reservations/priceLock.
        const stored = await fetchStoredPrice(parsed.id);
        if (!stored) return NextResponse.json({ ok: false, error: "reserva_inexistente" }, { status: 404 });
        const nightsOf = (ci: unknown, co: unknown) => nightsBetweenISO(String(ci).slice(0, 10), String(co).slice(0, 10));
        const nextPrice = { fulfillment_type: parsed.fulfillment_type, company_id: parsed.company_id ?? null, status: parsed.status, source: parsed.source, room_id: parsed.room_id, nights: nightsOf(parsed.check_in, parsed.check_out) };
        const requested = body.total_price === undefined ? undefined : parsed.total_price;
        const price = decideEditPrice({
            isSuperadmin: auth.role === "superadmin",
            stored: {
                total_price: stored.total_price === null || stored.total_price === undefined ? null : Number(stored.total_price),
                nights: stored.nights ?? (prev.check_in && prev.check_out ? nightsOf(prev.check_in, prev.check_out) : 0),
                fulfillment_type: prev.fulfillment_type, company_id: prev.company_id, status: prev.status, source: prev.source, room_id: prev.room_id,
            },
            next: nextPrice,
            requested,
            officialNightly: requested === undefined || requested === Number(stored.total_price ?? 0) ? null : await officialNightlyRate(parsed.room_id),
            reason: typeof body.price_override_reason === "string" ? body.price_override_reason : null,
        });
        if (price.ok === false) {
            return NextResponse.json({ ok: false, error: price.message, code: price.code, allowed_totals: price.allowed }, { status: price.status });
        }
        (parsed as { total_price: number | null }).total_price = price.total;
        const sameCompany = (stored.company_id ?? null) === (parsed.company_id ?? null);
        Object.assign(parsed, sameCompany
            ? { company_name_snapshot: stored.company_name_snapshot, discount_type_snapshot: stored.discount_type_snapshot, discount_value_snapshot: stored.discount_value_snapshot, credit_days_snapshot: stored.credit_days_snapshot }
            : await companySnapshots(parsed.company_id));

        // LB-EMP-02A: el formulario también puede poner «checked_out»: misma comprobación documental, validada en el servidor.
        const gate = await guardCheckout({
            reservationId: parsed.id, prevStatus: prev?.status, nextStatus: parsed.status,
            prevCompanyId: prev?.company_id, nextCompanyId: parsed.company_id,
            prevPassengers: prev ? { guest_id: prev.guest_id, companions_json: prev.companions_json, adults: prev.adults, children: prev.children } : null,
            nextPassengers: { guest_id: parsed.guest_id, companions_json: parsed.companions_json, adults: parsed.adults, children: parsed.children },
            review: body.doc_review, actor: () => actorRef(auth.user),
        });
        if ("body" in gate) return NextResponse.json(gate.body, { status: gate.status });
        const guard = await guardOverlap({
            prev,
            next: parsed,
            excludeId: parsed.id,
            allowOverlap: body.allow_overlap === true,
        });
        if ("response" in guard) return guard.response;
        if (guard.notesLine) parsed.notes = appendNote(parsed.notes, guard.notesLine);

        // PANEL-54: un cambio de fechas queda en el historial (actor, valores anteriores y nuevos). El importe NO se recalcula.
        let durationChanged = false;
        if (prev && parsed.check_in && parsed.check_out) {
            const pIn = String(prev.check_in).slice(0, 10), pOut = String(prev.check_out).slice(0, 10);
            const nIn = String(parsed.check_in).slice(0, 10), nOut = String(parsed.check_out).slice(0, 10);
            if (pIn !== nIn || pOut !== nOut) {
                durationChanged = nightsBetweenISO(pIn, pOut) !== nightsBetweenISO(nIn, nOut);
                parsed.notes = appendNote(parsed.notes, buildDatesEditNote({ check_in: pIn, check_out: pOut }, { check_in: nIn, check_out: nOut }, await actorRef(auth.user)));
            }
        }

        if (price.exception) {
            // Falla cerrado: sin registro de la autorización no se escribe el precio.
            const actor = await actorRef(auth.user);
            const reason = String(body.price_override_reason).trim();
            await recordPriceException({ reservation_id: parsed.id, actor, old_total: stored.total_price, new_total: price.total, reason });
            parsed.notes = appendNote(parsed.notes, `Cambio de precio autorizado por ${actor}: ${reason} ($${stored.total_price ?? 0} → $${price.total}).`);
        }

        const updated = await updateReservation(parsed.id, parsed, { overlapActor: "actor" in guard ? guard.actor : null, expectedUpdatedAt: expectedVersion });

        // --- TRIGGER PAGOS EXTERNOS (Actualización) ---
        if (parsed.fulfillment_type === 'EXTERNAL') {
            await upsertExternalReservationPayments(
                parsed.id,
                parsed.external_lodging_name || "Desconocido",
                parsed.external_sale_total || 0,
                parsed.external_supplier_cost_total || 0,
                parsed.check_in
            );
        }

        return NextResponse.json({ ok: true, data: updated, ...(durationChanged ? { warning: "duration_changed" } : {}), ...(gate.verification ? { doc_verification: gate.verification } : {}) });
    } catch (e: any) {
        // LB-37A: la base rechazó el cruce al escribir (otra operación ocupó la habitación después de la validación previa).
        if (isVersionConflict(e)) return versionConflictResponse();
        if (e?.code === "NOT_FOUND") return NextResponse.json({ ok: false, error: "reserva_inexistente" }, { status: 404 });
        const busy = overlapRejection(e) ?? originRejection(e);
        if (busy) return busy;
        return NextResponse.json(
            { ok: false, error: e.message },
            { status: 400 }
        );
    }
}

export async function DELETE(req: Request) {
    const auth = await requirePermission("reservations:delete");
    if ("response" in auth) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const id = Number(searchParams.get("id"));

        if (!id || Number.isNaN(id)) {
            return NextResponse.json(
                { ok: false, error: "ID inválido para eliminar" },
                { status: 400 }
            );
        }

        await deleteReservation(id);

        return NextResponse.json({ ok: true });
    } catch (e: any) {
        return NextResponse.json(
            { ok: false, error: e.message },
            { status: 500 }
        );
    }
}

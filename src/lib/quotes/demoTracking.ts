// LB-COT-02 — Datos FICTICIOS de seguimiento generados EJECUTANDO los flujos reales (crear, enviar, aceptar por enlace, convertir)
// sobre repositorios en memoria con reloj fijo. Nada toca Supabase ni envía correos.
import { createQuote, sendQuote, changeQuoteStatusManually, type QuoteDeps, type QuoteRow } from "./service";
import { makeLinkProvider } from "./acceptance";
import { createMemoryStore } from "./memoryStore";
import { processPublicDecision } from "./publicQuote";
import { convertQuote, type GuestInfo, type RoomInfo } from "./conversionService";
import { createMemoryGateway } from "./conversionMemory";
import { buildTrackedQuote, type TrackedQuote, type TrackedReservation } from "./trackingModel";
import type { QuoteEvent } from "./stateMachine";
import type { RateTable } from "./calc";

const PEPPER = "demo-pepper-no-secreto";
const RATES: RateTable = { single: 40000, doble: 60000, triple: 75000, cuadruple: 90000 };
export const DEMO_ROOMS: RoomInfo[] = [
    { id: 1, code: "101", name: "Hab 101", room_type: "doble", capacity_adults: 2, capacity_children: 1, status: "disponible" },
    { id: 2, code: "102", name: "Hab 102", room_type: "doble", capacity_adults: 2, capacity_children: 1, status: "disponible" },
    { id: 3, code: "103", name: "Hab 103", room_type: "doble", capacity_adults: 2, capacity_children: 1, status: "mantenimiento" },
    { id: 4, code: "201", name: "Hab 201", room_type: "triple", capacity_adults: 3, capacity_children: 1, status: "disponible" },
    { id: 5, code: "301", name: "Hab 301", room_type: "cuadruple", capacity_adults: 4, capacity_children: 1, status: "disponible" },
    { id: 6, code: "401", name: "Hab 401", room_type: "matrimonial", capacity_adults: 2, capacity_children: 1, status: "disponible" },
];
export const DEMO_GUESTS: GuestInfo[] = [
    { id: 10, full_name: "Huésped Ficticio Uno", document_number: "FICT-001", is_active: true },
    { id: 11, full_name: "Huésped Ficticio Dos", document_number: "FICT-002", is_active: true },
    { id: 12, full_name: "Huésped Ficticio Tres", document_number: "FICT-003", is_active: true },
];

type Clock = { now: Date };

/** Construye el escenario completo y devuelve las filas de seguimiento + el gateway para la pantalla de asignación. */
export async function buildDemoTracking(): Promise<{ tracked: TrackedQuote[]; quoteForAssignment: QuoteRow; gateway: ReturnType<typeof createMemoryGateway> }> {
    const clock: Clock = { now: new Date("2026-12-01T13:00:00Z") };
    const quotes = new Map<number, QuoteRow>();
    const events = new Map<number, QuoteEvent[]>();
    const store = createMemoryStore(quotes, () => clock.now);
    let n = 0;
    const deps: QuoteDeps = {
        now: () => clock.now,
        repo: {
            getRates: async () => RATES,
            getSettings: async () => ({ validity_days: 14, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno.\nIncluye estacionamiento." }),
            getCompanyDiscount: async () => null,
            insertQuote: async (r) => { const q = { ...r, id: ++n, number: 20 + n, conversion_status: "sin_reservas" } as QuoteRow; quotes.set(q.id, q); return q; },
            getQuote: async (id) => quotes.get(id) ?? null,
            updateQuote: async (id, p, o) => { const cur = quotes.get(id)!; if (o?.expectStatus && cur.status !== o.expectStatus) return null; const q = { ...cur, ...p }; quotes.set(id, q); return q; },
            deleteQuote: async () => {},
            recordEvent: async (id, e) => { events.set(id, [...(events.get(id) ?? []), e]); },
        },
        renderPdf: async () => Buffer.from("%PDF"),
        sendEmail: async () => ({ simulated: false, providerMessageId: `re_demo_${n}` }),
        ...makeLinkProvider({ repo: store, baseUrl: "https://demo.invalid", pepper: PEPPER }),
    };
    const draft = (company: string, email: string, lines: any[], first: string, last: string) =>
        createQuote(deps, { company_name: company, contact_email: email, check_in: first, check_out: last, lines });
    const L2 = (d: string[]) => [{ occupancy: "doble" as const, rooms: 2, dates: d }];
    const nights = ["2026-12-14", "2026-12-15", "2026-12-16"];

    // 1) enviada y sin respuesta
    const q1 = await draft("Constructora Ficticia Austral SpA", "compras@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 2) aceptada por el cliente por enlace → pendiente de asignación
    clock.now = new Date("2026-12-02T10:00:00Z");
    const q2 = await draft("Minera Ejemplo Patagonia Ltda.", "contacto@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 3) aceptada por el cliente → conflicto de disponibilidad
    const q3 = await draft("Servicios Ficticios del Sur SA", "admin@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 4) aceptada por el cliente → reservas generadas
    const q4 = await draft("Transportes Ejemplo Ltda.", "rrhh@ejemplo.invalid", [{ occupancy: "doble" as const, rooms: 1, dates: nights }], nights[0], "2026-12-17");
    // 5) rechazada con motivo
    const q5 = await draft("Agroexportadora Ficticia SpA", "gerencia@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 6) aceptada por recepción (teléfono): sin flujo electrónico del cliente
    const q6 = await draft("Consultora Ejemplo Ltda.", "oficina@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 7) vencida (no se responde)
    const q7 = await draft("Comercial Ficticia del Norte SpA", "ventas@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");
    // 8) borrador
    await draft("Nueva Empresa Ficticia SpA", "info@ejemplo.invalid", L2(nights), nights[0], "2026-12-17");

    // El correo ficticio captura el enlace para poder responder "como el cliente"
    const captured: Record<number, string> = {};
    deps.sendEmail = async (p) => { captured[currentId] = p.reviewUrl ?? ""; return { simulated: false, providerMessageId: `re_demo_${currentId}` }; };
    let currentId = 0;
    const send = async (id: number, at: string) => { clock.now = new Date(at); currentId = id; await sendQuote(deps, id); };
    const reply = async (id: number, decision: "aceptar" | "rechazar", at: string, reason?: string) => {
        clock.now = new Date(at);
        const token = captured[id].split("/cotizacion/")[1];
        await processPublicDecision({ store, pepper: PEPPER, now: () => clock.now }, { token, decision, reason, origin: { ip_hash: "demo", ua_hash: "demo" } });
        // el almacén en memoria no escribe el historial en `events` (lo hace el trigger SQL): se refleja aquí
        events.set(id, [...(events.get(id) ?? []), { type: decision === "aceptar" ? "aceptada_cliente" : "rechazada_cliente", actor: "cliente", at, detail: { via: "enlace_correo", firma_electronica_certificada: false, ...(reason ? { has_reason: true } : {}) } }]);
    };
    await send(q1.id, "2026-12-01T13:00:00Z");
    await send(q2.id, "2026-12-02T10:00:00Z"); await reply(q2.id, "aceptar", "2026-12-03T16:20:00Z");
    await send(q3.id, "2026-12-02T10:30:00Z"); await reply(q3.id, "aceptar", "2026-12-02T18:00:00Z");
    await send(q4.id, "2026-12-02T11:00:00Z"); await reply(q4.id, "aceptar", "2026-12-03T09:00:00Z");
    await send(q5.id, "2026-12-02T11:30:00Z"); await reply(q5.id, "rechazar", "2026-12-03T08:00:00Z", "Las fechas cambiaron");
    await send(q6.id, "2026-12-02T12:00:00Z");
    clock.now = new Date("2026-12-03T17:00:00Z"); await changeQuoteStatusManually(deps, q6.id, "aceptada");
    quotes.set(q6.id, { ...quotes.get(q6.id)!, accepted_via: "recepcion", conversion_status: "pendiente_asignacion", responded_at: clock.now.toISOString() });
    await send(q7.id, "2026-12-02T12:30:00Z");
    // reenvío de la 1 (muestra «reenviada» y el reemplazo de enlaces)
    await send(q1.id, "2026-12-03T09:00:00Z");

    // Conversión: q4 se convierte; q3 queda en conflicto (la 101 ya está ocupada por la reserva de q4 en esas noches)
    const gateway = createMemoryGateway({ quotes: [...quotes.values()], rooms: DEMO_ROOMS, guests: DEMO_GUESTS }, () => new Date("2026-12-03T18:00:00Z"));
    const now = new Date("2026-12-03T18:00:00Z");
    await convertQuote(gateway, { quoteId: q4.id, assignments: { "L0-R0": { guest_id: 10, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] } } }, { now });
    await convertQuote(gateway, { quoteId: q3.id, assignments: { "L0-R0": { guest_id: 11, room_id: 1, companions: [{ name: "Acompañante Ficticio" }] }, "L0-R1": { guest_id: 12, room_id: 2, companions: [{ name: "Acompañante Ficticio" }] } } }, { now });
    for (const [id, gq] of gateway.quotes) quotes.set(id, { ...quotes.get(id)!, conversion_status: gq.conversion_status });
    for (const e of gateway.events) events.set(e.quote_id, [...(events.get(e.quote_id) ?? []), { type: e.type as any, actor: "recepcion", at: "2026-12-03T18:00:00.000Z", detail: e.detail as any }]);

    const roomOf = (id: number) => DEMO_ROOMS.find((r) => r.id === id)?.code ?? String(id);
    const resOf = (qid: number): TrackedReservation[] => gateway.reservations.filter((r) => r.quote_id === qid).map((r) => ({ id: r.id, code: r.code, room: roomOf(r.room_id as number), check_in: r.check_in, check_out: r.check_out, status: String(r.status), total_price: r.total_price ?? 0 }));
    // q7 vence por el paso del tiempo (vencimiento perezoso: la fila sigue «enviada»)
    const view = new Date("2027-01-20T12:00:00Z");
    const tracked = [...quotes.values()].sort((a, b) => b.number - a.number).map((q) => buildTrackedQuote(q, events.get(q.id) ?? [], resOf(q.id), q.id === q7.id ? view : new Date("2026-12-04T12:00:00Z")));
    return { tracked, quoteForAssignment: quotes.get(q2.id)!, gateway: createMemoryGateway({ quotes: [quotes.get(q2.id)!], rooms: DEMO_ROOMS, guests: DEMO_GUESTS, reservations: gateway.reservations }, () => new Date("2026-12-04T12:00:00Z")) };
}

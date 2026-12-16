// LB-TAR-01 — tarifa pública centralizada: cálculo puro y fijación de precio en servidor para
// reservas particulares directas. Pruebas de la CAPA DE APLICACIÓN con la base simulada (sin
// red, datos ficticios). La corrección de la migración SQL en sí no pudo probarse contra un
// Postgres local real en este entorno (no hay binario `postgres`/`initdb` disponible, solo
// clientes `psql`); se revisó manualmente (ver informe de entrega, sección G/H).
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

test("computeParticularTotal: tarifa × noches, sin duplicar IVA (la tarifa ya lo incluye)", async () => {
    const { computeParticularTotal } = await import(new URL("../src/lib/public-rates/pricing.ts", import.meta.url).href);
    assert.equal(computeParticularTotal(108000, 1), 108000);
    assert.equal(computeParticularTotal(108000, 3), 324000);
    assert.equal(computeParticularTotal(0, 3), 0); // sin tarifa (0 no es un valor real, pero la función no debe fallar)
    assert.equal(computeParticularTotal(108000, 0), 0); // sin noches
});

test("breakdownWithIva: el desglose no inventa un IVA adicional sobre un total que ya lo incluye", async () => {
    const { breakdownWithIva } = await import(new URL("../src/lib/public-rates/pricing.ts", import.meta.url).href);
    const { withIva } = await import(new URL("../src/lib/quotes/calc.ts", import.meta.url).href);
    const b = breakdownWithIva(108000);
    assert.equal(b.total_clp, 108000);
    assert.equal(withIva(b.net_clp), b.total_clp); // el neto derivado, vuelto a aplicar IVA, da el mismo total
    assert.equal(b.net_clp + b.iva_clp, b.total_clp);
});

// ---------- applyParticularPricing (fijación de precio en servidor) ----------

type RoomRow = { id: number; room_type: string };
let rooms: Record<number, RoomRow> = {};
let rates: Record<string, number | null> = {};

function builder(table: string): any {
    const b: any = {};
    let filterId: number | null = null;
    b.select = () => b;
    b.eq = (_col: string, val: number) => { filterId = val; return b; };
    b.maybeSingle = async () => {
        if (table !== "hostal_rooms") return { data: null, error: { message: "tabla inesperada" } };
        const room = filterId != null ? rooms[filterId] : null;
        return { data: room ?? null, error: null };
    };
    return b;
}
const fakeClient = {
    from: (t: string) => builder(t),
    rpc: async (fn: string, args: any) => {
        if (fn === "hostal_public_rate_clp") {
            const v = rates[String(args.p_room_type).toLowerCase()];
            return { data: v === undefined ? null : v, error: null };
        }
        return { data: null, error: { message: `rpc inesperada: ${fn}` } };
    },
};

before(() => {
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeClient } });
});
beforeEach(() => {
    rooms = { 1: { id: 1, room_type: "doble" }, 2: { id: 2, room_type: "matrimonial" } };
    rates = { doble: 108000, matrimonial: null as any }; // "matrimonial" se deja sin tarifa configurada en estas pruebas
});

const baseParams = {
    roomId: 1,
    fulfillmentType: "INTERNAL" as const,
    companyId: null,
    status: "confirmed",
    source: "manual",
    checkIn: "2027-03-10",
    checkOut: "2027-03-13", // 3 noches
    clientTotalPrice: 1, // intento de manipulación: el cliente manda $1
    overrideAuthorized: false,
    overrideReason: null as string | null,
    overrideNightlyRateClp: null as number | null,
};

test("reserva particular directa: el servidor IGNORA el total manipulado por el cliente y cobra tarifa pública × noches", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing(baseParams);
    assert.equal(r.total_price, 324000); // 108000 × 3, NO el $1 que mandó el cliente
    assert.ok(r.info.applied);
    assert.equal((r.info as any).overridden, false);
    assert.equal((r.info as any).effective_nightly_rate_clp, 108000);
    assert.equal((r.info as any).effective_total_clp, 324000);
});

test("sin tarifa configurada para el tipo: se respeta el ingreso manual (nunca se fuerza un 0)", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, roomId: 2, clientTotalPrice: 55000 });
    assert.equal(r.total_price, 55000);
    assert.equal(r.info.applied, false);
    assert.equal((r.info as any).reason, "sin_tarifa_configurada");
});

test("excepción NO autorizada (recepción, sin ser superadmin): se ignora el motivo y la tarifa por noche enviada, y se cobra la tarifa pública", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, overrideAuthorized: false, overrideReason: "cortesía", overrideNightlyRateClp: 50000 });
    assert.equal(r.total_price, 324000);
    assert.equal((r.info as any).overridden, false);
});

test("excepción autorizada (superadmin) CON motivo, expresada como tarifa POR NOCHE: se respeta esa tarifa y el total se calcula en servidor (nunca se confía en un total enviado por el cliente)", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    // Caso real de la Fase 3B (reserva #373, triple 2 noches): la excepción es $90.000 POR NOCHE,
    // no $90.000 de total. Aquí con 3 noches (baseParams), el total debe ser 90.000 × 3 = 270.000.
    const r = await applyParticularPricing({
        ...baseParams,
        clientTotalPrice: 999999, // cualquier total que mande el cliente se ignora por completo
        overrideAuthorized: true,
        overrideReason: "cortesía autorizada por gerencia",
        overrideNightlyRateClp: 90000,
    });
    assert.equal(r.total_price, 270000); // 90.000 × 3 noches, NO el total que mandó el cliente
    assert.ok(r.info.applied);
    assert.equal((r.info as any).overridden, true);
    assert.equal((r.info as any).nightly_rate_clp, 108000); // oficial, sin tocar
    assert.equal((r.info as any).canonical_total_clp, 324000); // oficial, sin tocar
    assert.equal((r.info as any).effective_nightly_rate_clp, 90000);
    assert.equal((r.info as any).effective_total_clp, 270000);
});

test("excepción autorizada pero SIN motivo: no cuenta como override (se exige motivo explícito)", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, overrideAuthorized: true, overrideReason: "", overrideNightlyRateClp: 90000 });
    assert.equal(r.total_price, 324000);
    assert.equal((r.info as any).overridden, false);
});

test("excepción autorizada CON motivo pero con tarifa por noche igual a la oficial: no cuenta como override (no hay diferencia real)", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, overrideAuthorized: true, overrideReason: "motivo cualquiera", overrideNightlyRateClp: 108000 });
    assert.equal(r.total_price, 324000);
    assert.equal((r.info as any).overridden, false);
});

test("excepción autorizada CON motivo pero con tarifa por noche inválida (cero, negativa o no numérica): se ignora, no cuenta como override", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    for (const bad of [0, -1, NaN, null]) {
        const r = await applyParticularPricing({ ...baseParams, overrideAuthorized: true, overrideReason: "motivo", overrideNightlyRateClp: bad as any });
        assert.equal(r.total_price, 324000, `overrideNightlyRateClp=${bad}`);
        assert.equal((r.info as any).overridden, false, `overrideNightlyRateClp=${bad}`);
    }
});

test("no aplica: reserva con convenio de empresa (company_id) no toca la tarifa pública", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, companyId: 7, clientTotalPrice: 12345 });
    assert.equal(r.total_price, 12345);
    assert.equal(r.info.applied, false);
    assert.equal((r.info as any).reason, "no_aplica");
});

test("no aplica: fulfillment_type EXTERNAL (derivación a otro alojamiento) no toca la tarifa pública", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, fulfillmentType: "EXTERNAL", clientTotalPrice: 999 });
    assert.equal(r.total_price, 999);
    assert.equal(r.info.applied, false);
});

test("no aplica: bloqueo técnico de calendario (status=blocked) no toca la tarifa pública", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    const r = await applyParticularPricing({ ...baseParams, status: "blocked", clientTotalPrice: 0 });
    assert.equal(r.total_price, 0);
    assert.equal(r.info.applied, false);
});

test("no aplica: reserva registrada a mano como canal OTA (source=booking/airbnb/expedia) no toca la tarifa pública", async () => {
    const { applyParticularPricing } = await import(new URL("../src/lib/public-rates/applyParticularPricing.ts", import.meta.url).href);
    for (const source of ["booking", "airbnb", "expedia"]) {
        const r = await applyParticularPricing({ ...baseParams, source, clientTotalPrice: 70000 });
        assert.equal(r.total_price, 70000, `source=${source}`);
        assert.equal(r.info.applied, false, `source=${source}`);
    }
});

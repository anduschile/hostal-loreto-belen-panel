// LB-COT-02: consistencia financiera. Una sola fuente de importes (calculateQuote → frozenAmounts) para panel, PDF, página
// pública, correo y conversión. Regresión del desfase de $1 (líneas $504.202 + $201.681 ≠ subtotal $705.882).
import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateQuote, rangeDates } from "../src/lib/quotes/calc";
import { amountsInvariantErrors, frozenAmounts, type QuoteRow } from "../src/lib/quotes/service";
import { buildPublicQuoteView } from "../src/lib/quotes/publicQuote";
import { demoPublicView } from "../src/lib/quotes/demoFixtures";
import { convertQuote, type RoomInfo, type GuestInfo } from "../src/lib/quotes/conversionService";
import { createMemoryGateway } from "../src/lib/quotes/conversionMemory";

const ZERO = { single: 0, doble: 0, triple: 0, cuadruple: 0 };
// Generador pseudoaleatorio determinista (mulberry32): la prueba es repetible.
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function rowFrom(lines: any[], dtype: string, dval: number): QuoteRow {
    const c = calculateQuote({ lines, rates: ZERO, discount_type: dtype as any, discount_value: dval });
    return {
        id: 1, number: 1, company_id: null, company_name: "Empresa Ficticia", company_rut: null, contact_name: null, contact_email: null, check_in: "2027-03-01", check_out: "2027-04-01",
        lines, discount_type: dtype as any, discount_value: dval, discount_label: null, gross: c.gross, discount: c.discount, net: c.net, iva: c.iva, total: c.total,
        validity_days: 7, valid_until: "2027-02-20", conditions: null, notes: null, status: "aceptada", sent_at: "2027-02-10T12:00:00Z", conversion_status: "pendiente_asignacion", accepted_via: "cliente",
    } as QuoteRow;
}

test("el caso COT-0021: líneas + subtotal + descuento + neto + IVA + total cuadran exactamente", () => {
    const v = demoPublicView("demo-vigente");
    assert.deepEqual(v.lines.map((l) => l.subtotal), [504202, 201680]); // reparto por mayor resto, no redondeo independiente
    assert.equal(v.lines.reduce((s, l) => s + l.subtotal, 0), v.gross);
    assert.equal(v.gross, 705882);
    assert.equal(v.gross - (v.discount?.amount ?? 0), v.net);
    assert.equal(v.net + v.iva, v.total);
    assert.equal(v.total, 756000);
});

test("invariantes sobre 2.000 cotizaciones aleatorias (con y sin IVA ingresado, con descuento % y fijo)", () => {
    const r = rng(20261203);
    for (let n = 0; n < 2000; n++) {
        const lines = Array.from({ length: 1 + Math.floor(r() * 4) }, () => {
            const nights = 1 + Math.floor(r() * 9);
            const withIva = r() < 0.7;
            return { occupancy: (["single", "doble", "triple", "cuadruple"] as const)[Math.floor(r() * 4)], rooms: 1 + Math.floor(r() * 5), nights, dates: rangeDates("2027-03-01", `2027-03-${String(1 + nights).padStart(2, "0")}`),
                ...(withIva ? { rate_with_iva: 10000 + Math.floor(r() * 90000) } : { rate_override: 10000 + Math.floor(r() * 80000) }) };
        });
        const dtype = ["ninguno", "porcentaje", "monto_fijo"][Math.floor(r() * 3)];
        const dval = dtype === "porcentaje" ? Math.floor(r() * 30) : dtype === "monto_fijo" ? Math.floor(r() * 50000) : 0;
        const row = rowFrom(lines, dtype, dval);
        const c = frozenAmounts(row);
        assert.ok(c, "importes reconstruibles desde lo congelado");
        assert.deepEqual(amountsInvariantErrors(c!), [], JSON.stringify({ lines, dtype, dval }));
        const view = buildPublicQuoteView({ ...row, status: "enviada" }, c!.lines.map((l) => l.subtotal), new Date("2027-02-15T12:00:00Z"));
        // la página pública muestra exactamente las mismas cifras que el cálculo que alimenta el PDF
        assert.deepEqual([view.gross, view.net, view.iva, view.total], [c!.gross, c!.net, c!.iva, c!.total]);
        assert.deepEqual(view.lines.map((l) => l.subtotal), c!.lines.map((l) => l.subtotal));
    }
});

test("frozenAmounts rechaza filas cuyos totales guardados no coinciden o sin tarifas congeladas (no se muestran cifras dudosas)", () => {
    const row = rowFrom([{ occupancy: "doble", rooms: 1, nights: 2, dates: ["2027-03-01", "2027-03-02"], rate_with_iva: 60000 }], "ninguno", 0);
    assert.ok(frozenAmounts(row));
    assert.equal(frozenAmounts({ ...row, total: row.total + 1 }), null);
    assert.equal(frozenAmounts({ ...row, lines: [{ occupancy: "doble", rooms: 1, nights: 2, dates: ["2027-03-01", "2027-03-02"] } as any] }), null); // histórica: usaba la tabla vigente
});

test("Σ de reservas generadas = total con IVA aceptado (semántica provisional de total_price: bruto) en 300 conversiones aleatorias", async () => {
    const r = rng(77);
    const rooms: RoomInfo[] = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, code: String(100 + i), name: "H" + i, room_type: "doble", capacity_adults: 2, capacity_children: 1, status: "disponible" }));
    const guests: GuestInfo[] = [{ id: 10, full_name: "Huésped Ficticio", document_number: "FICT-1", is_active: true }];
    for (let n = 0; n < 300; n++) {
        const nr = 1 + Math.floor(r() * 4), nights = 1 + Math.floor(r() * 6);
        const lines = [{ occupancy: "doble" as const, rooms: nr, nights, dates: rangeDates("2027-03-01", `2027-03-${String(1 + nights).padStart(2, "0")}`), rate_with_iva: 20000 + Math.floor(r() * 80000) }];
        const dtype = r() < 0.5 ? "porcentaje" : "ninguno";
        const row = rowFrom(lines, dtype, dtype === "porcentaje" ? 1 + Math.floor(r() * 25) : 0);
        const g = createMemoryGateway({ quotes: [row], rooms, guests }, () => new Date("2027-02-15T12:00:00Z"));
        const assignments = Object.fromEntries(Array.from({ length: nr }, (_, i) => [`L0-R${i}`, { guest_id: 10, room_id: i + 1, companions: [{ name: "Acompañante Ficticio" }] }]));
        const out = await convertQuote(g, { quoteId: 1, assignments }, { now: new Date("2027-02-15T12:00:00Z") });
        assert.equal(out.result, "generadas", JSON.stringify(out));
        assert.equal(g.reservations.reduce((s, x) => s + (x.total_price ?? 0), 0), row.total, `n=${n}`);
    }
});

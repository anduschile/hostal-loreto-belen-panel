// Modalidad «Fechas libres» (LB-COT-01): selección, bloques, persistencia de dates[] y date_mode, compatibilidad.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_FREE_DATES, addBlock, blockDates, removeBlock, toggleFreeDate, normalizeFreeDates, shiftMonth,
} from "../src/lib/quotes/dateShortcuts";
import {
    calculateQuote, describeDates, describeLine, effectiveDates, inferDateMode, normalizeDateMode, rangeDates, recurringDates, stayText,
    validateDates, MAX_NIGHTS_PER_LINE, type RateTable,
} from "../src/lib/quotes/calc";
import { createQuote, sendQuote, updateQuoteDraft, type QuoteDeps, type QuoteRow } from "../src/lib/quotes/service";
import { buildQuoteEmail } from "../src/lib/email/sendQuoteEmail";

const rates: RateTable = { single: 35000, doble: 55000, triple: 70000, cuadruple: 85000 };
const JUAN = ["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-18", "2026-12-19"];

// Repositorio en memoria: nada toca Supabase ni envía correos.
function memoryDeps() {
    const store = new Map<number, QuoteRow>();
    let seq = 0;
    const deps: QuoteDeps = {
        now: () => new Date("2026-11-20T12:00:00Z"), // reloj fijo: las fixtures usan fechas de diciembre 2026
        repo: {
            getRates: async () => rates,
            getSettings: async () => ({ validity_days: 7, validity_provisional: true, mode: "revision", default_conditions: "Incluye desayuno." }),
            getCompanyDiscount: async () => null,
            // JSON.parse(JSON.stringify()) imita el paso por la columna jsonb: lo que no sobrevive al JSON se pierde.
            insertQuote: async (row) => { const q = { ...JSON.parse(JSON.stringify(row)), id: ++seq, number: seq } as QuoteRow; store.set(q.id, q); return q; },
            getQuote: async (id) => store.get(id) ?? null,
            updateQuote: async (id, patch) => { const q = { ...store.get(id)!, ...JSON.parse(JSON.stringify(patch)) }; store.set(id, q); return q; },
            deleteQuote: async (id) => { store.delete(id); },
        },
        renderPdf: async () => Buffer.from("%PDF-fake"),
        sendEmail: async () => ({ simulated: true }),
    };
    return { deps, store };
}
const base = { company_id: null as number | null, company_name: "Empresa Test", contact_email: "ana@example.com", check_in: "2026-12-01", check_out: "2026-12-02" };

// ---------- selección ----------
test("selección y deselección individual: ordena y no duplica", () => {
    let d: string[] = [];
    d = toggleFreeDate(d, "2026-12-10");
    d = toggleFreeDate(d, "2026-12-07");
    assert.deepEqual(d, ["2026-12-07", "2026-12-10"]);
    d = toggleFreeDate(d, "2026-12-07");
    assert.deepEqual(d, ["2026-12-10"]);
    assert.deepEqual(toggleFreeDate(["2026-12-10"], "2026-12-10"), []);
    assert.deepEqual(normalizeFreeDates(["2026-12-10", "2026-12-07", "2026-12-10"]), ["2026-12-07", "2026-12-10"]);
    assert.deepEqual(toggleFreeDate(["2026-12-10"], "no-es-fecha"), ["2026-12-10"]);
});

test("bloques consecutivos: inclusivos, en cualquier orden, con cambio de mes y de año", () => {
    assert.deepEqual(blockDates("2026-12-07", "2026-12-08"), ["2026-12-07", "2026-12-08"]);
    assert.deepEqual(blockDates("2026-12-08", "2026-12-07"), ["2026-12-07", "2026-12-08"]);
    assert.deepEqual(blockDates("2026-12-30", "2027-01-02"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    assert.deepEqual(blockDates("2028-02-28", "2028-03-01"), ["2028-02-28", "2028-02-29", "2028-03-01"]);
    assert.deepEqual(blockDates("2026-12-05", "2026-12-05"), ["2026-12-05"]);
    assert.deepEqual(blockDates("2026-02-31", "2026-03-02"), []);
});

test("bloques superpuestos: sin fechas duplicadas", () => {
    let d = addBlock([], "2026-12-07", "2026-12-10")!;
    d = addBlock(d, "2026-12-09", "2026-12-12")!;
    assert.deepEqual(d, rangeDates("2026-12-07", "2026-12-13"));
    assert.equal(new Set(d).size, d.length);
    assert.equal(validateDates(d), null);
    assert.deepEqual(addBlock(["2026-12-08"], "2026-12-07", "2026-12-09"), ["2026-12-07", "2026-12-08", "2026-12-09"]);
});

test("quitar un bloque deja el resto de la selección", () => {
    const d = removeBlock(rangeDates("2026-12-01", "2026-12-11"), "2026-12-04", "2026-12-06")!;
    assert.deepEqual(d, ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    assert.equal(removeBlock(d, "x", "y"), null);
});

test("fechas de distintos meses y años en una misma línea", () => {
    const d = ["2026-11-30", "2026-12-02", "2027-01-05", "2027-01-06"];
    assert.equal(validateDates(d), null);
    assert.equal(describeDates(d), "Noches del 30 de noviembre de 2026, 2 de diciembre de 2026 y 5 y 6 de enero de 2027: 4 noches");
});

test("límite máximo de fechas: 366", () => {
    assert.equal(MAX_FREE_DATES, MAX_NIGHTS_PER_LINE);
    const full = rangeDates("2026-01-01", "2027-01-02"); // 366 noches
    assert.equal(full.length, 366);
    assert.equal(validateDates(full), null);
    assert.deepEqual(toggleFreeDate(full, "2027-06-01"), full);        // no agrega la 367
    assert.equal(addBlock(full, "2027-06-01", "2027-06-03"), null);    // bloque que no cabe
    assert.equal(blockDates("2026-01-01", "2027-06-01").length, 0);    // bloque mayor al máximo
    assert.notEqual(validateDates([...full, "2027-06-01"]), null);
    assert.equal(toggleFreeDate(full, full[0]).length, 365);           // quitar sí se puede
});

test("cambiar de mes o de año no toca la selección (la vista es independiente de las fechas)", () => {
    const sel = [...JUAN];
    assert.deepEqual(shiftMonth(2026, 12, 1), { y: 2027, m: 1 });
    assert.deepEqual(shiftMonth(2026, 12, -12), { y: 2025, m: 12 });
    assert.deepEqual(shiftMonth(2026, 1, -1), { y: 2025, m: 12 });
    assert.deepEqual(sel, JUAN);
    assert.deepEqual(toggleFreeDate(sel, "2027-01-03"), [...JUAN, "2027-01-03"]); // seleccionar en otro mes conserva lo anterior
});

// ---------- caso Juan Pérez ----------
test("Juan Pérez: 7, 8, 10, 18 y 19 de diciembre = 5 noches y $175.000 a $35.000 la noche", async () => {
    const r = calculateQuote({ lines: [{ occupancy: "single", rooms: 1, nights: 0, dates: JUAN, rate_override: 35000 }], rates });
    assert.equal(r.lines[0].nights, 5);
    assert.equal(r.gross, 175000);
    const { deps } = memoryDeps();
    const q = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: JUAN, rate_override: 35000, date_mode: "libre" }] });
    assert.equal(q.lines[0].nights, 5);
    assert.equal(q.gross, 175000);
    assert.equal(q.check_in, "2026-12-07");
    assert.equal(q.check_out, "2026-12-20");
    assert.equal(q.lines.length, 1); // una sola línea para el pasajero
});

test("equivalencia con una línea continua de 5 noches: mismos totales con y sin descuento, neto y con IVA", () => {
    const cont = rangeDates("2026-12-07", "2026-12-12");
    for (const extra of [{}, { discount_type: "porcentaje", discount_value: 10 }, { discount_type: "monto_fijo", discount_value: 5000 }]) {
        for (const rate of [{ rate_override: 35000 }, { rate_with_iva: 41650 }, {}]) {
            const a = calculateQuote({ lines: [{ occupancy: "single", rooms: 2, nights: 0, dates: JUAN, ...rate }], rates, ...extra });
            const b = calculateQuote({ lines: [{ occupancy: "single", rooms: 2, nights: 0, dates: cont, ...rate }], rates, ...extra });
            assert.deepEqual(a, b);
        }
    }
});

test("redacción de Juan Pérez en formulario/detalle, PDF, correo y estadía", async () => {
    const txt = "Noches del 7, 8, 10, 18 y 19 de diciembre: 5 noches";
    assert.equal(describeDates(JUAN), txt);
    assert.equal(describeLine({ dates: JUAN }, "2026-12-07", "2026-12-20", "–"), txt);
    assert.equal(stayText([{ dates: JUAN }]).shared, false);
    assert.equal(stayText([{ dates: JUAN }]).text, "Primera noche: 7 de diciembre · Última noche: 19 de diciembre (salida 20 de diciembre)");
    const { deps } = memoryDeps();
    let summaries: string[] | undefined, stay: string | undefined;
    deps.sendEmail = async (p) => { summaries = p.lineSummaries; stay = p.stay; return { simulated: true }; };
    const q = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: JUAN, rate_override: 35000, date_mode: "libre" }] });
    await sendQuote(deps, q.id); // envío simulado: no sale ningún correo
    assert.match(summaries![0], /1 × Single — Noches del 7, 8, 10, 18 y 19 de diciembre: 5 noches — \$175\.000 neto/);
    assert.match(stay!, /Primera noche: 7 de diciembre/);
    const e = buildQuoteEmail({ toEmail: "a@b.cl", code: "COT-0001", pdfBuffer: Buffer.from("x"), lineSummaries: summaries, stay });
    assert.match(e.html, /Noches del 7, 8, 10, 18 y 19 de diciembre/);
});

test("muchas fechas en varios meses se redactan agrupadas por mes", () => {
    const many = [...rangeDates("2026-12-01", "2026-12-04"), "2026-12-20", ...rangeDates("2027-02-03", "2027-02-06")].filter((d) => d !== "2026-12-02");
    const t = describeDates(many);
    assert.match(t, /de diciembre de 2026/);
    assert.match(t, /de febrero de 2027/);
    assert.match(t, new RegExp(`: ${many.length} noches$`));
});

// ---------- persistencia de dates[] y date_mode ----------
test("persistencia: dates[] y date_mode se guardan, se recuperan y se editan sin pérdida", async () => {
    const { deps, store } = memoryDeps();
    const q = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: [...JUAN].reverse(), rate_override: 35000, date_mode: "libre" }] });
    const saved = store.get(q.id)!;
    assert.deepEqual(saved.lines[0].dates, JUAN); // ordenadas por el servidor
    assert.equal(saved.lines[0].date_mode, "libre");
    // «editar sin tocar»: se reenvía exactamente lo guardado
    const same = await updateQuoteDraft(deps, q.id, { ...base, lines: saved.lines.map((l) => ({ occupancy: l.occupancy, rooms: l.rooms, dates: l.dates, date_mode: l.date_mode, rate_override: l.rate_override })) });
    assert.deepEqual(same.lines[0].dates, JUAN);
    assert.equal(same.lines[0].date_mode, "libre");
    assert.equal(same.gross, 175000);
    // agregar y quitar fechas
    const more = toggleFreeDate(toggleFreeDate(JUAN, "2027-01-04"), "2026-12-10");
    const ed = await updateQuoteDraft(deps, q.id, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: more, date_mode: "libre", rate_override: 35000 }] });
    assert.deepEqual(ed.lines[0].dates, more);
    assert.equal(ed.lines[0].nights, 5);
    assert.equal(ed.check_out, "2027-01-05");
});

test("date_mode inválido o ausente se descarta sin error y no afecta al cálculo", async () => {
    const { deps } = memoryDeps();
    const a = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: JUAN, rate_override: 35000, date_mode: "cualquiera" }] });
    const b = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: JUAN, rate_override: 35000 }] });
    const c = await createQuote(deps, { ...base, lines: [{ occupancy: "single", rooms: 1, dates: JUAN, rate_override: 35000, date_mode: "libre" }] });
    assert.equal("date_mode" in a.lines[0], false);
    assert.equal("date_mode" in b.lines[0], false);
    assert.equal(c.lines[0].date_mode, "libre");
    assert.equal(a.total, c.total);
    assert.equal(normalizeDateMode("rango"), "rango");
    assert.equal(normalizeDateMode(5), undefined);
});

test("rango y recurrente conservan su date_mode y sus fechas", async () => {
    const { deps } = memoryDeps();
    const rec = recurringDates("2026-12-01", "2026-12-31", [0, 1]);
    const q = await createQuote(deps, { ...base, lines: [
        { occupancy: "doble", rooms: 1, dates: rangeDates("2026-12-01", "2026-12-04"), date_mode: "rango" },
        { occupancy: "doble", rooms: 8, dates: rec, date_mode: "recurrente" },
    ] });
    assert.deepEqual(q.lines.map((l) => l.date_mode), ["rango", "recurrente"]);
    assert.equal(q.lines[1].nights, 8);
    assert.equal(q.net, 55000 * 3 + 55000 * 8 * 8);
});

// ---------- cómo se abre una cotización guardada (QuoteForm.lineFromRow usa inferDateMode) ----------
test("inferDateMode: respeta el modo guardado cuando es compatible y no inventa uno incompatible", () => {
    assert.equal(inferDateMode(JUAN, "libre"), "libre");
    assert.equal(inferDateMode(rangeDates("2026-12-01", "2026-12-04"), "libre"), "libre"); // elegido libre: se respeta
    assert.equal(inferDateMode(rangeDates("2026-12-01", "2026-12-04"), "rango"), "rango");
    assert.equal(inferDateMode(recurringDates("2026-12-01", "2026-12-31", [0, 1]), "recurrente"), "recurrente");
    assert.equal(inferDateMode(JUAN, "rango"), "libre");        // «rango» guardado pero fechas no consecutivas -> libre
    assert.equal(inferDateMode(JUAN, "recurrente"), "libre");   // el patrón no reproduce las fechas -> libre
    // consecutivas con «recurrente» guardado: la recurrencia (sus días de semana) las reproduce exactamente, así que es compatible
    assert.equal(inferDateMode(rangeDates("2026-12-01", "2026-12-04"), "recurrente"), "recurrente");
});

test("inferDateMode sin date_mode (cotizaciones antiguas): consecutivas = rango, recurrencia exacta = recurrente, resto = libre", () => {
    assert.equal(inferDateMode(rangeDates("2026-12-01", "2026-12-04")), "rango");
    assert.equal(inferDateMode(["2026-12-20"]), "rango");
    assert.equal(inferDateMode(recurringDates("2026-12-01", "2026-12-31", [1, 5])), "recurrente");
    assert.equal(inferDateMode(JUAN), "libre");
    const full = recurringDates("2026-12-01", "2026-12-31", [1, 5]);
    const holey = full.filter((_, i) => i !== 3); // recurrencia a la que le falta una fecha intermedia
    assert.equal(inferDateMode(holey), "libre");
    assert.equal(inferDateMode([]), "rango");
});

test("compatibilidad: cotización antigua sin dates ni date_mode sigue usando el rango y se calcula igual", () => {
    const oldLine = { occupancy: "doble" as const, rooms: 2, nights: 3, rate_override: 55000 };
    const dates = effectiveDates(oldLine as any, "2026-12-01", "2026-12-04");
    assert.deepEqual(dates, ["2026-12-01", "2026-12-02", "2026-12-03"]);
    assert.equal(inferDateMode(dates, (oldLine as any).date_mode), "rango");
    assert.equal(calculateQuote({ lines: [oldLine], rates }).gross, 55000 * 2 * 3);
    assert.equal(describeLine(oldLine as any, "2026-12-01", "2026-12-04"), "del 1 al 3 de diciembre: 3 noches");
});

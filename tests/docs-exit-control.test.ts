// LB-EMP-02A — Clasificación de salidas (módulo puro): zona horaria, hora de salida, umbrales 48 h / 24 h, retirados y orden.
// Datos ficticios; sin red ni base. La base decide QUÉ falta (tests/db/51); aquí se prueba CUÁNDO es urgente.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_CHECKOUT_TIME, DOC_THRESHOLDS, HOSTAL_TZ, checkoutTime, docControlEnabled } from "../src/lib/docs/config";
import { addDays, classify, horizonDay, localDay, summarize, zonedInstant, type ControlRow } from "../src/lib/docs/exitControl";
import { describeGroups, describeMissing, categoryOf, defaultOrigin, DOC_KINDS, REQUIRABLE_KINDS } from "../src/lib/docs/kinds";

const row = (id: number, check_out: string, status = "checked_in", over: Partial<ControlRow> = {}): ControlRow => ({
    reservation_id: id, code: `R${id}`, status, check_in: addDays(check_out, -2), check_out, room_code: "101", company_id: 1, company_name: "Empresa Ficticia",
    guest_name: "Huésped Ficticio", commercial_missing: [["oc"]], ceco_missing: false, company_review: false, tax_pending: true, invoice_status: "pending", ceco_mode: "reserva", ceco_missing_guests: [], ceco_unidentified: 0, terms_origin: "alta", adjusted: false, ...over,
});
const NOON = "11:00"; // hora de salida del PDF de cotización (COT-0022): «Check-out: hasta las 11:00 hrs»
const SCL = "America/Santiago";

test("configuración: todo apagado por omisión; hora de salida válida o 11:00; zona de Magallanes", () => {
    assert.equal(docControlEnabled({}), false);
    assert.equal(docControlEnabled({ LB_EMP_DOC_CONTROL: "0" }), false);
    assert.equal(docControlEnabled({ LB_EMP_DOC_CONTROL: "true" }), false);
    assert.equal(docControlEnabled({ LB_EMP_DOC_CONTROL: "1" }), true);
    assert.equal(checkoutTime({}), "11:00");
    assert.equal(DEFAULT_CHECKOUT_TIME, "11:00");
    assert.equal(checkoutTime({ HOSTAL_CHECKOUT_TIME: "12:00" }), "12:00", "sigue siendo configurable");
    assert.equal(checkoutTime({ HOSTAL_CHECKOUT_TIME: "11:30" }), "11:30");
    for (const bad of ["25:00", "12", "12:60", "mediodía", "", "12:00; drop"]) assert.equal(checkoutTime({ HOSTAL_CHECKOUT_TIME: bad }), "11:00", bad);
    assert.equal(HOSTAL_TZ, "America/Punta_Arenas");
    assert.deepEqual({ ...DOC_THRESHOLDS }, { preventiveHours: 48, priorityHours: 24 });
});

test("zona horaria de Magallanes: UTC-3 todo el año, sin los cambios de horario de Santiago", () => {
    for (const d of ["2026-07-15", "2026-12-10", "2026-09-05", "2026-09-06", "2026-04-04", "2026-04-05"]) {
        assert.equal(zonedInstant(d, NOON).toISOString(), `${d}T14:00:00.000Z`, `11:00 en Punta Arenas el ${d}`);
    }
    assert.equal(zonedInstant("2026-12-10", "09:30").toISOString(), "2026-12-10T12:30:00.000Z");
});

test("diferencia estacional: en invierno Santiago está una hora detrás de Magallanes; en verano coinciden", () => {
    // invierno austral (Santiago UTC-4): 11:00 allá = 15:00Z; en Punta Arenas = 14:00Z
    assert.equal(zonedInstant("2026-07-15", NOON, SCL).toISOString(), "2026-07-15T15:00:00.000Z");
    assert.equal(zonedInstant("2026-07-15", NOON).toISOString(), "2026-07-15T14:00:00.000Z");
    // verano (Santiago UTC-3): idénticas
    assert.equal(zonedInstant("2026-12-10", NOON, SCL).toISOString(), zonedInstant("2026-12-10", NOON).toISOString());
    // el día local también difiere en invierno de madrugada: 00:30 del 15 en Magallanes = 23:30 del 14 en Santiago
    const night = new Date("2026-07-15T03:30:00Z");
    assert.equal(localDay(night), "2026-07-15");
    assert.equal(localDay(night, SCL), "2026-07-14");
    assert.equal(localDay(night, "America/Punta_Arenas"), "2026-07-15");
    // la clasificación respeta la zona del módulo: a 47,5 h de la salida (Magallanes) es preventivo; con la zona de Santiago serían 48,5 h
    const now = new Date("2026-07-13T14:30:00Z");
    assert.equal(classify(row(1, "2026-07-15"), now, NOON)?.bucket, "preventivo");
    assert.equal(classify(row(1, "2026-07-15"), now, NOON, SCL), null);
    // en verano ambas zonas dan el mismo resultado
    const dec = new Date("2026-12-01T14:30:00Z");
    assert.equal(classify(row(1, "2026-12-03"), dec, NOON)?.bucket, classify(row(1, "2026-12-03"), dec, NOON, SCL)?.bucket);
});

test("límites exactos de 48 h, 24 h y salida del día (hora de salida 11:00, Magallanes)", () => {
    const exit5 = Date.parse("2026-12-05T14:00:00Z"); // 11:00 del 5 en Magallanes
    const at = (ms: number, out: string) => classify(row(1, out), new Date(ms), NOON)?.bucket ?? null;
    assert.equal(at(exit5 - 48 * 3600e3 - 1000, "2026-12-05"), null, "48 h + 1 s: todavía no");
    assert.equal(at(exit5 - 48 * 3600e3, "2026-12-05"), "preventivo", "justo 48 h");
    assert.equal(at(exit5 - 24 * 3600e3 - 1000, "2026-12-05"), "preventivo", "24 h + 1 s");
    assert.equal(at(exit5 - 24 * 3600e3, "2026-12-05"), "prioritario", "justo 24 h");
    // el mismo día: antes de las 11:00 «hoy»; desde las 11:00 «atrasada»
    assert.equal(at(exit5 - 1000, "2026-12-05"), "hoy");
    assert.equal(at(exit5, "2026-12-05"), "atrasada");
    // medianoche local: a las 00:00 del día de salida ya es «hoy»; un segundo antes seguía siendo «prioritario»
    const midnight = Date.parse("2026-12-05T03:00:00Z"); // 00:00 del 5 en Magallanes
    assert.equal(at(midnight - 1000, "2026-12-05"), "prioritario");
    assert.equal(at(midnight, "2026-12-05"), "hoy");
    // los mismos límites con otra hora de salida configurada
    assert.equal(classify(row(1, "2026-12-05"), new Date(Date.parse("2026-12-05T15:00:00Z") - 24 * 3600e3), "12:00")?.bucket, "prioritario");
});

test("umbrales: >48 h no avisa; ≤48 h preventivo; ≤24 h prioritario; salida del día urgente; hora vencida = atrasada", () => {
    const now = new Date("2026-12-03T13:00:00Z"); // 10:00 en Magallanes
    const b = (out: string, st = "checked_in") => classify(row(1, out, st), now, NOON)?.bucket ?? null;
    assert.equal(b("2026-12-06"), null);          // ~74 h
    assert.equal(b("2026-12-05"), null);          // 49 h: aún no
    assert.equal(b("2026-12-04"), "preventivo");  // 26 h
    assert.equal(b("2026-12-03"), "hoy");         // sale hoy a las 11:00 (en 1 h)
    assert.equal(b("2026-12-02"), "atrasada");    // debió salir ayer
    assert.equal(b("2026-12-02", "confirmed"), "atrasada");
    assert.equal(b("2026-12-03", "checked_out"), "retirado");
    assert.equal(b("2026-12-20", "checked_out"), "retirado"); // salió antes de lo previsto: sigue pendiente
    // 13:00 locales: la salida de mañana está a 23 h => prioritario; pasado mañana a 47 h => preventivo; en 3 días ya no
    const later = new Date("2026-12-03T16:00:00Z");
    const c = (out: string) => classify(row(1, out), later, NOON)?.bucket ?? null;
    assert.equal(c("2026-12-04"), "prioritario");
    assert.equal(c("2026-12-05"), "preventivo");
    assert.equal(c("2026-12-06"), null);
    // pasada la hora de salida del mismo día sin check-out: atrasada (no «hoy»)
    assert.equal(classify(row(1, "2026-12-03"), later, NOON)?.bucket, "atrasada");
    assert.equal(classify(row(1, "2026-12-03"), new Date("2026-12-03T13:59:59Z"), NOON)?.bucket, "hoy");
    assert.equal(classify(row(1, "2026-12-03"), new Date("2026-12-03T14:00:00Z"), NOON)?.bucket, "atrasada");
});

test("cambiar la hora de salida del hostal cambia la clasificación (no hay hora fija en el código)", () => {
  const now = new Date("2026-12-03T17:00:00Z"); // 14:00 Magallanes
  assert.equal(classify(row(1, "2026-12-03"), now, "12:00")?.bucket, "atrasada");
  assert.equal(classify(row(1, "2026-12-03"), now, "18:00")?.bucket, "hoy");
});

test("la fecha de salida real de cada reserva manda: cambiarla mueve la alerta; check-out la deja como «retirado»", () => {
    const now = new Date("2026-12-03T13:00:00Z");
    assert.equal(classify(row(1, "2026-12-08"), now, NOON), null);
    assert.equal(classify(row(1, "2026-12-04"), now, NOON)?.bucket, "preventivo"); // se adelantó la salida
    assert.equal(classify(row(1, "2026-12-04", "checked_out"), now, NOON)?.bucket, "retirado"); // hizo check-out: NO desaparece
});

test("resumen: cantidades exactas por grupo, orden por salida y sin mezclar los retirados", () => {
    const now = new Date("2026-12-03T13:00:00Z");
    const rows = [
        row(1, "2026-12-03"), row(2, "2026-12-02"), row(3, "2026-12-04"), row(4, "2026-12-05"), row(5, "2026-12-09"),
        row(6, "2026-11-20", "checked_out"), row(7, "2026-12-01", "checked_out"), row(8, "2026-12-03", "checked_in", { guest_name: null }),
    ];
    const s = summarize(rows, now, NOON);
    assert.equal(s.today, "2026-12-03");
    assert.deepEqual({ u: s.counts.urgentes, p: s.counts.proximas, r: s.counts.retiradas, t: s.counts.total }, { u: 3, p: 1, r: 2, t: 6 });
    assert.deepEqual(s.counts.atrasada + s.counts.hoy, s.urgentes.length);
    assert.deepEqual(s.urgentes.map((x) => x.reservation_id), [2, 1, 8]); // atrasadas primero, luego las de hoy
    assert.deepEqual(s.proximas.map((x) => x.reservation_id), [3]);
    assert.deepEqual(s.retiradas.map((x) => x.reservation_id), [6, 7]);
    assert.equal(s.urgentes.find((x) => x.reservation_id === 8)?.guest_name, null); // un titular pendiente no inventa nombre
    // Sin pendientes: bloque en verde, no desaparece
    const empty = summarize([], now, NOON);
    assert.deepEqual(empty.counts.total, 0);
});

test("tipos documentales: el CECO no es autorización; lo tributario es aparte; la cotización no existe como tipo", () => {
    assert.equal(categoryOf("ceco"), "centro_costo");
    for (const k of ["oc", "hes", "confirmacion_empresa", "otro_respaldo"] as const) assert.equal(categoryOf(k), "autorizacion_comercial");
    for (const k of ["factura", "boleta", "guia_despacho_externa"] as const) { assert.equal(categoryOf(k), "tributario"); assert.equal(defaultOrigin(k), "tributario_externo"); }
    assert.equal(categoryOf("constancia_alojamiento"), "respaldo_administrativo");
    assert.equal(defaultOrigin("constancia_alojamiento"), "hostal");
    assert.equal(defaultOrigin("oc"), "empresa");
    assert.equal((DOC_KINDS as readonly string[]).includes("cotizacion"), false);
    assert.equal((REQUIRABLE_KINDS as readonly string[]).includes("ceco"), false);
    for (const t of ["factura", "boleta", "guia_despacho_externa"]) assert.equal((REQUIRABLE_KINDS as readonly string[]).includes(t), false, `${t} no es requisito comercial`);
    assert.equal(describeGroups([["oc", "hes"]]), "OC o HES");
    assert.equal(describeGroups([["hes", "oc"]]), "OC o HES", "orden canónico aunque la base devuelva «hes, oc»");
    assert.equal(describeGroups([["oc"], ["hes"]]), "OC y HES");
    assert.equal(describeGroups([]), "Sin documentos comerciales requeridos");
    assert.equal(describeMissing([["oc", "hes"]], true), "OC o HES · CECO");
});

test("verificación pendiente: cuenta aparte, nunca cuenta como «sin pendientes» ni se pierde al recargar", () => {
    const now = new Date("2026-12-03T13:00:00Z");
    const pv = (id: number, since: string) => ({ reservation_id: id, code: `R${id}`, status: "checked_out", check_in: "2026-12-01", check_out: "2026-12-03", room_code: "101", company_id: 1, company_name: "Empresa Ficticia", guest_name: "Huésped Ficticio", pending_since: since, context: "fallo técnico" });
    const s = summarize([], now, NOON, undefined, [pv(9, "2026-12-03T12:00:00Z"), pv(8, "2026-12-02T12:00:00Z")]);
    assert.equal(s.counts.verificacion, 2);
    assert.equal(s.counts.total, 2, "con solo verificaciones pendientes el bloque NO queda «en verde»");
    assert.deepEqual(s.verificaciones.map((v) => v.reservation_id), [8, 9], "la más antigua primero");
    // recalcular (recarga) con las mismas entradas da lo mismo: el estado no depende de la sesión
    assert.deepEqual(summarize([], new Date(now.getTime() + 3600e3), NOON, undefined, [pv(9, "2026-12-03T12:00:00Z"), pv(8, "2026-12-02T12:00:00Z")]).counts, s.counts);
    assert.equal(summarize([], now, NOON).counts.verificacion, 0);
});

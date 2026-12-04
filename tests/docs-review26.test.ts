// LB-EMP — Prompt 26: hallazgos de la revisión independiente (módulos puros y repositorio con base simulada). Datos ficticios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addDays, hasDocIssue, isBillingPending, summarize, zonedInstant, localDay, type ControlRow, type PendingVerification } from "../src/lib/docs/exitControl";
import { describeMissing } from "../src/lib/docs/kinds";
import { companyChangesWithCheckout, guardCheckout } from "../src/lib/docs/checkoutGuard";
import { getDocControl, getPendingVerifications, loadControl, MAX_ROWS, PAGE_SIZE, type Db } from "../src/lib/docs/repository";
import { REFRESH_MS, shouldSkipRefresh } from "../src/components/docs/DocControlLive";

const NOW = zonedInstant("2026-12-03", "09:00");
const TODAY = localDay(NOW);
const row = (id: number, check_out: string, over: Partial<ControlRow> = {}): ControlRow => ({
    reservation_id: id, code: `R${id}`, status: "checked_in", check_in: addDays(check_out, -2), check_out, room_code: "101", company_id: 1, company_name: "Empresa Ficticia",
    guest_name: "Huésped Ficticio", commercial_missing: [], ceco_missing: false, company_review: false, tax_pending: true, invoice_status: "pending", ceco_mode: "reserva",
    ceco_missing_guests: [], ceco_unidentified: 0, terms_origin: "alta", adjusted: false, ...over,
});
const pv = (id: number): PendingVerification => ({ reservation_id: id, code: `R${id}`, status: "checked_out", check_in: "2026-11-30", check_out: "2026-12-02", room_code: "101", company_id: 1, company_name: "E", guest_name: "G", pending_since: "2026-12-02T15:00:00Z", context: "fallo" });

test("clases separadas: respaldo comercial, CECO, facturación y verificación técnica no se confunden", () => {
    assert.equal(hasDocIssue(row(1, TODAY)), false, "solo facturación: no es un pendiente documental");
    assert.equal(hasDocIssue(row(1, TODAY, { commercial_missing: [["oc"]] })), true);
    assert.equal(hasDocIssue(row(1, TODAY, { ceco_missing: true })), true);
    assert.equal(hasDocIssue(row(1, TODAY, { company_review: true })), true, "un cambio de empresa sin resolver es un pendiente documental");
    assert.equal(isBillingPending(row(1, TODAY, { status: "checked_out" })), true);
    assert.equal(isBillingPending(row(1, TODAY, { status: "checked_out", tax_pending: false })), false);
    assert.equal(isBillingPending(row(1, TODAY, { status: "checked_in" })), false, "una estadía que no terminó no se marca por facturación");
});

test("una reserva con varias clases de pendiente se cuenta UNA sola vez en el total; las clases no se suman", () => {
    const rows = [
        row(1, addDays(TODAY, -3), { status: "checked_out", commercial_missing: [["oc"]], ceco_missing: true }),   // comercial + CECO + facturación
        row(2, addDays(TODAY, -3), { status: "checked_out" }),                                                      // solo facturación
        row(3, TODAY, { commercial_missing: [["oc", "hes"]] }),                                                     // urgente: solo comercial
        row(4, addDays(TODAY, 1), { company_review: true }),                                                         // cambio de empresa por revisar (próxima)
    ];
    const s = summarize(rows, NOW, "11:00", undefined, [pv(1), pv(5)]);   // la 1 también tiene verificación pendiente
    assert.equal(s.counts.total, 5, "reservas distintas: 1, 2, 3, 4 y 5");
    assert.equal(s.counts.comercial, 2); assert.equal(s.counts.ceco, 1); assert.equal(s.counts.revision_empresa, 1);
    assert.equal(s.counts.facturacion, 2); assert.equal(s.counts.verificacion, 2);
    assert.equal(s.counts.retiradas, 1, "retiradas sin regularizar = solo las que tienen pendiente documental");
    assert.deepEqual(s.facturacion.map((r) => r.reservation_id), [1, 2]);
    assert.ok(!s.retiradas.some((r) => r.reservation_id === 2), "la fila solo-facturación no es una «retirada sin regularizar» documental");
    assert.equal(s.counts.urgentes, 1); assert.equal(s.counts.proximas, 1);
});

test("facturación solo informa: una estadía finalizada sin facturar aparece aparte aunque los documentos estén completos", () => {
    const s = summarize([row(9, addDays(TODAY, -5), { status: "checked_out", invoice_status: "partial" })], NOW, "11:00");
    assert.equal(s.counts.total, 1); assert.equal(s.counts.facturacion, 1);
    assert.equal(s.counts.urgentes + s.counts.proximas + s.counts.retiradas, 0);
    const clean = summarize([row(9, addDays(TODAY, -5), { status: "checked_out", tax_pending: false })], NOW, "11:00");
    assert.equal(clean.counts.total, 0);
});

test("describeMissing: cambio de empresa, CECO por pasajero y sin identificar", () => {
    assert.equal(describeMissing([["oc", "hes"]], true), "OC o HES · CECO");
    assert.equal(describeMissing([], true, { cecoGuests: 2, cecoUnidentified: 1 }), "CECO (2 pasajeros, 1 sin identificar)");
    assert.equal(describeMissing([], true, { cecoGuests: 1 }), "CECO (1 pasajero)");
    assert.equal(describeMissing([["oc"]], false, { companyReview: true }), "Cambio de empresa: revisión pendiente · OC");
});

// ---- paginación: PostgREST/Supabase puede limitar en silencio las filas por respuesta ----
function pagedDb(total: number, cap: number, fnName: string): { db: Db; offsets: number[] } {
    const offsets: number[] = [];
    const db: Db = {
        rpc: async (fn, args = {}) => {
            if (fn !== fnName) return { data: [], error: null };
            const off = Number(args.p_offset), lim = Math.min(Number(args.p_limit), cap);   // el servidor aplica su propio tope máximo
            offsets.push(off);
            const rows = Array.from({ length: Math.max(0, Math.min(lim, total - off)) }, (_, i) => ({ ...row(off + i + 1, TODAY, { commercial_missing: [["oc"]] }) }));
            return { data: rows, error: null };
        },
        from: () => { throw new Error("no se usa"); },
    };
    return { db, offsets };
}
test("paginación: un tope del servidor MENOR que el pedido no trunca el resultado (se avanza por lo recibido)", async () => {
    const { db, offsets } = pagedDb(2500, 300, "hostal_emp_doc_control");
    const rows = await getDocControl(TODAY, db);
    assert.equal(rows.length, 2500);
    assert.equal(new Set(rows.map((r) => r.reservation_id)).size, 2500);
    assert.deepEqual(offsets.slice(0, 3), [0, 300, 600]);
    assert.equal(PAGE_SIZE, 1000);
});
test("paginación: sin tope intermedio también completa; exactamente PAGE_SIZE filas hace una página extra vacía; vacío = vacío", async () => {
    assert.equal((await getDocControl(TODAY, pagedDb(2500, 5000, "hostal_emp_doc_control").db)).length, 2500);
    assert.equal((await getDocControl(TODAY, pagedDb(1000, 5000, "hostal_emp_doc_control").db)).length, 1000);
    assert.equal((await getDocControl(TODAY, pagedDb(0, 5000, "hostal_emp_doc_control").db)).length, 0);
    assert.equal((await getPendingVerifications(pagedDb(1200, 1000, "hostal_emp_pending_verifications").db)).length, 1200);
});
test("paginación: una base que ignora el desplazamiento no entra en bucle ni devuelve un conteo incompleto: falla", async () => {
    let calls = 0;
    const db: Db = { rpc: async () => { calls++; return { data: Array.from({ length: 1000 }, (_, i) => ({ reservation_id: i + 1 })), error: null }; }, from: () => { throw new Error("x"); } };
    await assert.rejects(() => getDocControl(TODAY, db), /demasiadas filas/i);
    assert.ok(calls <= MAX_ROWS / 1000 + 2);
});
test("un fallo en CUALQUIERA de las consultas del dashboard lanza (nunca devuelve ceros); también a mitad de la paginación", async () => {
    const err = { message: "statement timeout" };
    const orig = console.error; console.error = () => {};
    try {
        const half: Db = { rpc: async (fn, a = {}) => (fn === "hostal_emp_doc_control" && a.p_offset ? { data: null, error: err } : { data: fn === "hostal_emp_doc_control" ? [{ ...row(1, TODAY) }] : [], error: null }), from: () => { throw new Error("x"); } };
        await assert.rejects(() => loadControl(TODAY, half));
        const pendingFails: Db = { rpc: async (fn) => (fn === "hostal_emp_pending_verifications" ? { data: null, error: err } : { data: [], error: null }), from: () => { throw new Error("x"); } };
        await assert.rejects(() => loadControl(TODAY, pendingFails));
    } finally { console.error = orig; }
});

// ---- cambio de empresa simultáneo con check-out ----
test("companyChangesWithCheckout: solo cuando la empresa se envía y es distinta de la guardada", () => {
    assert.equal(companyChangesWithCheckout(5, 5), false);
    assert.equal(companyChangesWithCheckout(5, undefined), false, "no enviada = no cambia");
    assert.equal(companyChangesWithCheckout(5, 9), true);
    assert.equal(companyChangesWithCheckout(5, null), true);
    assert.equal(companyChangesWithCheckout(null, 9), true);
    assert.equal(companyChangesWithCheckout(null, null), false);
    assert.equal(companyChangesWithCheckout(undefined, null), false);
});
test("guardCheckout: empresa distinta en el mismo check-out => 409 sin consultar la base; sin cambio o sin check-out => no se bloquea", async () => {
    let called = 0;
    const db: Db = { rpc: async () => { called++; return { data: { result: "completo", missing: {} }, error: null }; }, from: () => { throw new Error("x"); } };
    const base = { reservationId: 7, actor: "x", db, enabled: true };
    const blocked = await guardCheckout({ ...base, prevStatus: "checked_in", nextStatus: "checked_out", review: undefined, prevCompanyId: 5, nextCompanyId: 9 });
    assert.ok("body" in blocked && blocked.status === 409 && (blocked.body as any).code === "empresa_y_salida_simultaneas");
    assert.equal(called, 0);
    assert.deepEqual(await guardCheckout({ ...base, prevStatus: "checked_in", nextStatus: "checked_out", review: undefined, prevCompanyId: 5, nextCompanyId: 5 }), { proceed: true, reviewed: false });
    assert.equal((await guardCheckout({ ...base, prevStatus: "checked_in", nextStatus: "checked_in", review: undefined, prevCompanyId: 5, nextCompanyId: 9 })).proceed, true);
    assert.equal((await guardCheckout({ ...base, enabled: false, prevStatus: "checked_in", nextStatus: "checked_out", review: undefined, prevCompanyId: 5, nextCompanyId: 9 })).proceed, true);
});

// ---- actualización periódica ----
test("actualización periódica: 60 s; no interrumpe formularios, diálogos ni pestañas ocultas", () => {
    assert.equal(REFRESH_MS, 60_000);
    const doc = (o: { hidden?: boolean; tag?: string; editable?: boolean; dialog?: boolean }) => ({
        hidden: !!o.hidden, activeElement: o.tag ? ({ tagName: o.tag, isContentEditable: !!o.editable } as unknown as Element) : null,
        querySelector: () => (o.dialog ? ({} as Element) : null),
    });
    assert.equal(shouldSkipRefresh(doc({})), false);
    assert.equal(shouldSkipRefresh(doc({ tag: "BUTTON" })), false);
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) assert.equal(shouldSkipRefresh(doc({ tag })), true, tag);
    assert.equal(shouldSkipRefresh(doc({ tag: "DIV", editable: true })), true);
    assert.equal(shouldSkipRefresh(doc({ hidden: true })), true);
    assert.equal(shouldSkipRefresh(doc({ dialog: true })), true);
});
test("actualización periódica: una sola consulta en vuelo, conserva lo último ante un fallo y muestra la última comprobación", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/components/docs/DocControlLive.tsx", import.meta.url)), "utf8");
    assert.match(src, /if \(inflight\.current\) return/);
    assert.match(src, /catch \{ setFailed\(true\)/);
    assert.doesNotMatch(src, /catch \{[^}]*setSummary\(/, "un fallo nunca reemplaza el resumen");
    const view = readFileSync(fileURLToPath(new URL("../src/components/docs/DocExitControlView.tsx", import.meta.url)), "utf8");
    assert.match(view, /Última comprobación satisfactoria/);
    assert.match(view, /No se pudo actualizar; se muestran los datos de la última comprobación/);
});

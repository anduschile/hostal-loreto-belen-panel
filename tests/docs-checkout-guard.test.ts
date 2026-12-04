// LB-EMP-02A — Comprobación documental del check-out EN EL SERVIDOR (guardCheckout). Base simulada; datos ficticios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { guardCheckout, isNewCheckout, type DocPendingBody } from "../src/lib/docs/checkoutGuard";
import type { Db } from "../src/lib/docs/repository";

const MISSING = { tracked: true, commercial_missing: [["oc", "hes"]], ceco_missing: true, tax_pending: true };
const OK = { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true };
type Opts = { review?: (args: any) => any; refs?: any[]; fail?: boolean };
function fakeDb(o: Opts = {}) {
    const calls: { fn: string; args: any }[] = [];
    const db: Db = {
        rpc: async (fn, args) => {
            calls.push({ fn, args });
            if (o.fail) return { data: null, error: { message: "relation \"hostal_reservation_doc_terms\" does not exist" } };
            return { data: o.review!(args), error: null };
        },
        from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: o.refs ?? [], error: null }) }) }) }),
    };
    return { db, calls };
}
const base = { reservationId: 7, prevStatus: "checked_in", nextStatus: "checked_out", actor: "Recepción Ficticia [abc12345]", enabled: true };

test("solo un check-out NUEVO se comprueba", () => {
    assert.equal(isNewCheckout("checked_in", "checked_out"), true);
    assert.equal(isNewCheckout("confirmed", "checked_out"), true);
    assert.equal(isNewCheckout("checked_out", "checked_out"), false); // repetir no vuelve a pedir revisión
    for (const next of ["checked_in", "confirmed", "cancelled", "pending", "rechazada", "blocked", null, undefined]) assert.equal(isNewCheckout("checked_in", next as string), false, String(next));
});

test("apagado, o transición distinta: no consulta la base", async () => {
    const f = fakeDb({ review: () => ({ result: "requiere_revision", missing: MISSING }) });
    assert.deepEqual(await guardCheckout({ ...base, review: undefined, db: f.db, enabled: false }), { proceed: true, reviewed: false, skipped: "apagado" });
    assert.deepEqual(await guardCheckout({ ...base, nextStatus: "checked_in", review: undefined, db: f.db }), { proceed: true, reviewed: false, skipped: "no_aplica" });
    assert.deepEqual(await guardCheckout({ ...base, prevStatus: "checked_out", review: undefined, db: f.db }), { proceed: true, reviewed: false, skipped: "no_aplica" });
    assert.equal(f.calls.length, 0);
});

test("documentación completa: el check-out continúa sin observación", async () => {
    const f = fakeDb({ review: () => ({ result: "completo", missing: OK }) });
    const r = await guardCheckout({ ...base, review: undefined, db: f.db });
    assert.deepEqual(r, { proceed: true, reviewed: false });
    assert.equal(f.calls[0].fn, "hostal_emp_checkout_review");
});

test("faltan documentos y no hay revisión: 409 con lo que falta, lo registrado (solo vigentes) y lo tributario aparte", async () => {
    const refs = [{ id: 1, kind: "ceco", reference: "CC-1", status: "vigente" }, { id: 2, kind: "oc", reference: "OC-VIEJA", status: "invalidado" }];
    const f = fakeDb({ review: () => ({ result: "requiere_revision", missing: MISSING }), refs });
    const r = await guardCheckout({ ...base, review: undefined, db: f.db });
    assert.ok("body" in r);
    if (!("body" in r)) return;
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "documentacion_pendiente");
    assert.deepEqual((r.body as DocPendingBody).missing.commercial_missing, [["oc", "hes"]]);
    assert.equal((r.body as DocPendingBody).missing.ceco_missing, true);
    assert.equal((r.body as DocPendingBody).missing.tax_pending, true);
    assert.deepEqual((r.body as DocPendingBody).registered.map((d) => d.id), [1], "los invalidados no se muestran como registrados");
    // se pidió a la base sin revisión
    assert.deepEqual({ ack: f.calls[0].args.p_acknowledged, just: f.calls[0].args.p_justification }, { ack: false, just: "" });
});

test("con revisión y observación el check-out continúa; el servidor registra usuario y justificación", async () => {
    const f = fakeDb({ review: () => ({ result: "revisado", missing: MISSING }) });
    const r = await guardCheckout({ ...base, review: { acknowledged: true, justification: "La empresa enviará la OC mañana" }, db: f.db });
    assert.deepEqual(r, { proceed: true, reviewed: true });
    assert.deepEqual(f.calls[0].args, { p_reservation_id: 7, p_acknowledged: true, p_justification: "La empresa enviará la OC mañana", p_actor: base.actor });
});

test("entradas manipuladas NO saltan la comprobación: se tratan como «sin revisión» (la base decide)", async () => {
    for (const review of [{ acknowledged: true, justification: "x".repeat(301) }, { acknowledged: "true", justification: "suficiente texto" }, { acknowledged: true }, { acknowledged: true, justification: "suficiente texto", skip: true }, "si", 42, [], { ok: true }]) {
        const f = fakeDb({ review: (a) => ({ result: a.p_acknowledged === true && a.p_justification.length >= 10 ? "revisado" : "requiere_revision", missing: MISSING }) });
        const r = await guardCheckout({ ...base, review, db: f.db });
        assert.ok("body" in r, JSON.stringify(review));
        assert.deepEqual({ ack: f.calls[0].args.p_acknowledged, just: f.calls[0].args.p_justification }, { ack: false, just: "" }, "lo inválido nunca llega como revisión");
    }
});

test("el actor se resuelve solo cuando hace falta (sin lecturas extra en operaciones normales)", async () => {
    let resolved = 0;
    const actor = async () => { resolved++; return "Usuario [1]"; };
    const f = fakeDb({ review: () => ({ result: "completo", missing: OK }) });
    await guardCheckout({ ...base, nextStatus: "confirmed", review: undefined, actor, db: f.db });
    await guardCheckout({ ...base, review: undefined, actor, db: f.db, enabled: false });
    assert.equal(resolved, 0);
    await guardCheckout({ ...base, review: undefined, actor, db: f.db });
    assert.equal(resolved, 1);
    assert.equal(f.calls[0].args.p_actor, "Usuario [1]");
});

test("falla técnica: NO se impide la salida, pero NO cuenta como «completo»: queda verificación pendiente persistida", async () => {
    const calls: { fn: string; args: any }[] = [];
    const db: Db = {
        rpc: async (fn, args) => {
            calls.push({ fn, args });
            if (fn === "hostal_emp_checkout_review") return { data: null, error: { message: "canceling statement due to statement timeout" } };
            return { data: { result: "registrada" }, error: null };
        },
        from: () => ({}),
    };
    const errors: unknown[][] = [];
    const orig = console.error; console.error = (...a: unknown[]) => { errors.push(a); };
    try {
        const r = await guardCheckout({ ...base, review: undefined, db });
        assert.deepEqual(r, { proceed: true, reviewed: false, skipped: "fallo_tecnico", verification: "pendiente" });
        assert.ok(!("body" in r));
    } finally { console.error = orig; }
    assert.ok(errors.length >= 1, "se deja constancia del fallo");
    assert.deepEqual(calls.map((c) => c.fn), ["hostal_emp_checkout_review", "hostal_emp_mark_verification_pending"]);
    assert.equal(calls[1].args.p_reservation_id, 7);
    assert.equal(calls[1].args.p_actor, base.actor);
});

test("si ni siquiera se puede persistir la verificación pendiente, la respuesta lo dice (no se oculta)", async () => {
    const f = fakeDb({ fail: true }); // toda RPC falla, también la que registra la verificación pendiente
    const orig = console.error; console.error = () => {};
    try {
        const r = await guardCheckout({ ...base, review: undefined, db: f.db });
        assert.deepEqual(r, { proceed: true, reviewed: false, skipped: "fallo_tecnico", verification: "no_registrada" });
    } finally { console.error = orig; }
    assert.deepEqual(f.calls.map((c) => c.fn), ["hostal_emp_checkout_review", "hostal_emp_mark_verification_pending"]);
});

test("falla al resolver el actor: también queda como verificación pendiente, no como completo", async () => {
    const f = fakeDb({ review: () => ({ result: "completo", missing: OK }) });
    const orig = console.error; console.error = () => {};
    try {
        const r = await guardCheckout({ ...base, review: undefined, actor: async () => { throw new Error("sin perfil"); }, db: f.db });
        assert.equal((r as any).skipped, "fallo_tecnico");
        assert.equal((r as any).verification, "pendiente");
    } finally { console.error = orig; }
    assert.equal(f.calls[0].fn, "hostal_emp_mark_verification_pending");
    assert.equal(f.calls[0].args.p_actor, "sistema");
});

// LB-35 — Guarda de frescura: la web no afirma ni acepta disponibilidad incierta. Fronteras simuladas, datos ficticios.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFreshness, isUncertain, maxStaleMinutes } from "../src/lib/ical/guard";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const ON = { LB_ICAL_SYNC: "1" };

function fakeDb(cals: unknown[] | { error: true }, rooms: unknown[] | { error: true } = []) {
    const q = (res: unknown[] | { error: true }) => { const b: any = {}; for (const m of ["select", "eq", "not", "in"]) b[m] = () => b; b.then = (ok: any, ko: any) => Promise.resolve(Array.isArray(res) ? { data: res, error: null } : { data: null, error: { message: "x" } }).then(ok, ko); return b; };
    return { from: (t: string) => q(t === "hostal_ical_calendars" ? cals : rooms) };
}

test("bandera apagada: no se exige nada ni se consulta la base", async () => {
    const f = await checkFreshness({ from: () => { throw new Error("no debe consultar"); } }, { env: {}, now: NOW });
    assert.equal(f.enforced, false);
    assert.equal(isUncertain(f, "doble"), false);
});

test("calendario sincronizado hace poco: disponibilidad verificable", async () => {
    const f = await checkFreshness(fakeDb([{ room_id: 1, last_success_at: ago(20) }]), { env: ON, now: NOW });
    assert.equal(isUncertain(f, "doble"), false);
});

test("calendario sin éxito nunca o más viejo que el umbral: su tipo es incierto, los demás no", async () => {
    const db = (last: string | null) => fakeDb([{ room_id: 1, last_success_at: last }, { room_id: 2, last_success_at: ago(5) }], [{ id: 1, room_type: "Doble" }]);
    for (const last of [null, ago(121), ago(5000)]) {
        const f = await checkFreshness(db(last), { env: ON, now: NOW });
        assert.equal(isUncertain(f, "doble"), true, String(last));
        assert.equal(isUncertain(f, "triple"), false);
    }
    assert.equal(isUncertain(await checkFreshness(db(ago(119)), { env: ON, now: NOW }), "doble"), false);
});

test("fecha ilegible cuenta como desactualizada", async () => {
    const f = await checkFreshness(fakeDb([{ room_id: 1, last_success_at: "basura" }], [{ id: 1, room_type: "doble" }]), { env: ON, now: NOW });
    assert.equal(isUncertain(f, "doble"), true);
});

test("error de lectura o excepción: falla cerrado para TODOS los tipos", async () => {
    for (const db of [fakeDb({ error: true }), fakeDb([{ room_id: 1, last_success_at: null }], { error: true }), { from: () => { throw new Error("caída"); } }]) {
        const f = await checkFreshness(db as any, { env: ON, now: NOW });
        for (const t of ["matrimonial", "doble", "triple", "cuadruple"]) assert.equal(isUncertain(f, t), true);
    }
});

test("sin calendarios activos con URL: nada es incierto", async () => {
    assert.equal(isUncertain(await checkFreshness(fakeDb([]), { env: ON, now: NOW }), "doble"), false);
});

test("umbral configurable con mínimo de 30 minutos", () => {
    assert.equal(maxStaleMinutes({}), 120);
    assert.equal(maxStaleMinutes({ ICAL_MAX_STALE_MINUTES: "240" }), 240);
    assert.equal(maxStaleMinutes({ ICAL_MAX_STALE_MINUTES: "5" }), 120);
    assert.equal(maxStaleMinutes({ ICAL_MAX_STALE_MINUTES: "abc" }), 120);
});

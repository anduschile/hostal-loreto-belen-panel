// PANEL-61: createReservation real (data layer) con el cliente de Supabase simulado: sin red, sin correo.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";

const href = (p: string) => new URL("../src/" + p, import.meta.url).href;
const uniq = (code: string) => ({ code: "23505", message: 'duplicate key value violates unique constraint "hostal_reservations_code_key"', details: `Key (code)=(${code}) already exists.` });

const db = { codes: new Set<string>(["R20261211130636"]), rows: [] as any[], rpcCalls: 0, failNext: [] as any[] };
function write(row: any) {
    const f = db.failNext.shift(); if (f) return { data: null, error: f(row.code) };
    if (db.codes.has(row.code)) return { data: null, error: uniq(row.code) };
    db.codes.add(row.code); const r = { id: db.rows.length + 1, ...row }; db.rows.push(r); return { data: r, error: null };
}
const client = {
    from: () => ({ insert: (row: any) => ({ select: () => ({ single: async () => write(row) }) }) }),
    rpc: async (_fn: string, args: any) => { db.rpcCalls++; return write(args.p_row); },
};
mock.module(href("lib/supabase/server.ts"), { namedExports: { createClient: () => client } });
let createReservation: (p: any, o?: any) => Promise<any>;
before(async () => { ({ createReservation } = await import("../src/lib/data/reservations")); });
const base = { guest_id: 1, room_id: 1, check_in: "2027-10-01", check_out: "2027-10-03", status: "pending", total_price: 1, adults: 1, children: 0, fulfillment_type: "INTERNAL" };
const origErr = console.error; const quiet = () => { console.error = () => {}; return () => { console.error = origErr; }; };

test("createReservation: 12 altas concurrentes válidas → 12 filas con códigos R+14+3 distintos", async () => {
    db.rows.length = 0;
    const res = await Promise.all(Array.from({ length: 12 }, (_, i) => createReservation({ ...base, room_id: i + 1 })));
    assert.equal(res.length, 12); assert.equal(db.rows.length, 12);
    assert.equal(new Set(db.rows.map((r) => r.code)).size, 12);
    assert.ok(db.rows.every((r) => /^R\d{17}$/.test(r.code)));
});

test("createReservation: colisión inducida del código → se reintenta y queda una sola fila", async () => {
    db.rows.length = 0; db.failNext = [(c: string) => uniq(c), (c: string) => uniq(c)];
    const r = await createReservation(base);
    assert.equal(db.rows.length, 1); assert.equal(r.id, 1);
});

test("createReservation: otros errores (habitación ocupada, idempotencia) no se reintentan y se propagan con su SQLSTATE", async () => {
    const restore = quiet();
    try {
        for (const e of [{ code: "23P01", message: "habitacion_ocupada", details: "[]" }, { code: "23505", message: 'violates unique constraint "x_idem_key"', details: "Key (source_idempotency_key)=(a) already exists." }]) {
            db.rows.length = 0; let calls = 0; db.failNext = [() => { calls++; return e; }];
            await assert.rejects(() => createReservation(base), (err: any) => err.code === e.code);
            assert.equal(calls, 1); assert.equal(db.rows.length, 0);
        }
    } finally { restore(); }
});

test("createReservation: agotamiento de reintentos → lanza el error de unicidad, 0 filas", async () => {
    const restore = quiet();
    try {
        db.rows.length = 0; db.failNext = Array.from({ length: 10 }, () => (c: string) => uniq(c));
        await assert.rejects(() => createReservation(base), (err: any) => err.code === "23505" && /code/.test(err.details));
        assert.equal(db.rows.length, 0); assert.equal(db.failNext.length, 5, "solo 5 intentos");
    } finally { restore(); db.failNext = []; }
});

test("createReservation: un código propio del payload se respeta y su colisión NO se reintenta", async () => {
    const restore = quiet();
    try {
        db.rows.length = 0;
        const ok = await createReservation({ ...base, code: "PRB-NUEVO-1" }); assert.equal(ok.code, "PRB-NUEVO-1");
        await assert.rejects(() => createReservation({ ...base, code: "R20261211130636" }), (e: any) => e.code === "23505");
        assert.equal(db.rows.length, 1);
    } finally { restore(); }
});

test("createReservation: con solapamiento autorizado usa la RPC y también reintenta, con el mismo actor", async () => {
    db.rows.length = 0; db.rpcCalls = 0; db.failNext = [(c: string) => uniq(c)];
    const r = await createReservation(base, { overlapActor: "actor-1" });
    assert.equal(db.rpcCalls, 2); assert.equal(db.rows.length, 1); assert.match(r.code, /^R\d{17}$/);
});

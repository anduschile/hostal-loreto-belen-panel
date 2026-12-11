// PANEL-61: códigos de reserva únicos. Sin red ni base real: la «base» es un doble con el mismo índice UNIQUE sobre code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateReservationCode, nextReservationCode, isCodeCollision, writeWithUniqueCode, CODE_MAX_ATTEMPTS } from "../src/lib/reservations/codes";
import { escapeLike } from "../src/lib/reservations/codeSearch";

const uniqueErr = (code: string, constraint = "hostal_reservations_code_key", col = "code") => ({
    code: "23505", message: `duplicate key value violates unique constraint "${constraint}"`, details: `Key (${col})=(${code}) already exists.`,
});

// «Base» con UNIQUE(code) y UNIQUE(source_idempotency_key) y contador de escrituras reales.
function fakeDb(seed: string[] = []) {
    const codes = new Set(seed); const rows: any[] = [];
    return {
        rows,
        insert: async (row: { code: string; idem?: string }) => {
            if (codes.has(row.code)) return { data: null, error: uniqueErr(row.code) };
            codes.add(row.code); rows.push(row); return { data: row, error: null };
        },
    };
}

// El generador ANTERIOR (réplica exacta): solo el sello en segundos.
const oldGen = (d: Date) => `R${d.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;

test("1. reproducción controlada del defecto: con el generador anterior, 2 altas del mismo segundo chocan (400)", async () => {
    const t = new Date("2026-12-11T13:06:36.100Z"), t2 = new Date("2026-12-11T13:06:36.900Z");
    const db = fakeDb();
    assert.equal(oldGen(t), oldGen(t2));
    assert.equal((await db.insert({ code: oldGen(t) })).error, null);
    const second = await db.insert({ code: oldGen(t2) });
    assert.equal(second.error?.code, "23505");
    assert.ok(isCodeCollision(second.error));
});

test("formato: conserva el prefijo R y el sello de 14 dígitos, + 3 dígitos; legible y buscable", () => {
    const c = generateReservationCode(new Date("2026-12-11T13:06:36Z"), () => 7);
    assert.equal(c, "R20261211130636007");
    assert.match(c, /^R\d{14}\d{3}$/);
    assert.ok(c.startsWith(oldGen(new Date("2026-12-11T13:06:36Z"))), "los códigos nuevos extienden el formato histórico");
});

test("2. 200 generaciones dentro del mismo segundo: ningún duplicado", () => {
    const t = new Date("2030-01-01T00:00:05.000Z");
    const set = new Set(Array.from({ length: 200 }, () => nextReservationCode(t)));
    assert.equal(set.size, 200);
    const mil = new Set(Array.from({ length: 1000 }, () => nextReservationCode(new Date("2030-01-01T00:00:06.000Z"))));
    assert.equal(mil.size, 1000, "agotado el segundo, usa el siguiente sin repetir");
});

test("3. 25 altas concurrentes con el generador real: todas escritas, 0 fallos, códigos distintos", async () => {
    const db = fakeDb();
    const out = await Promise.all(Array.from({ length: 25 }, (_, i) => writeWithUniqueCode((code) => db.insert({ code, idem: String(i) }))));
    assert.ok(out.every((r) => !r.error && r.attempts === 1));
    assert.equal(new Set(db.rows.map((r) => r.code)).size, 25);
});

test("4. colisión inducida: el reintento recupera con otro código y escribe UNA sola fila", async () => {
    const db = fakeDb(["R20261211130636007"]);
    const seq = ["R20261211130636007", "R20261211130636008"]; let i = 0;
    const r = await writeWithUniqueCode((code) => db.insert({ code }), { generate: () => seq[i++] });
    assert.equal(r.error, null); assert.equal(r.attempts, 2);
    assert.equal(db.rows.length, 1); assert.equal(db.rows[0].code, "R20261211130636008");
});

test("5. agotamiento controlado: tras el máximo de intentos devuelve el error de unicidad sin escrituras", async () => {
    const db = fakeDb(["R1"]); let calls = 0;
    const r = await writeWithUniqueCode((code) => { calls++; return db.insert({ code }); }, { generate: () => "R1" });
    assert.equal(calls, CODE_MAX_ATTEMPTS); assert.equal(r.attempts, CODE_MAX_ATTEMPTS);
    assert.ok(isCodeCollision(r.error)); assert.equal(db.rows.length, 0);
    const uno = await writeWithUniqueCode((c) => db.insert({ code: c }), { generate: () => "R1", maxAttempts: 1 });
    assert.equal(uno.attempts, 1);
});

test("el reintento solo ocurre por colisión del código: otros errores no se reintentan ni se confunden", async () => {
    const otros = [
        { code: "23P01", message: "habitacion_ocupada", details: "[]" },
        { code: "23505", message: 'duplicate key value violates unique constraint "hostal_reservations_idem_key"', details: "Key (source_idempotency_key)=(x) already exists." },
        { code: "42501", message: "origen_reservado" },
        { code: "23503", message: "foreign key" },
    ];
    for (const e of otros) {
        assert.equal(isCodeCollision(e), false);
        let calls = 0;
        const r = await writeWithUniqueCode(async () => { calls++; return { data: null, error: e as any }; });
        assert.equal(calls, 1); assert.equal(r.error?.code, e.code);
    }
    assert.equal(isCodeCollision(null), false); assert.equal(isCodeCollision(undefined), false); assert.equal(isCodeCollision(new Error("x")), false);
    assert.ok(isCodeCollision(uniqueErr("R1")));
    assert.ok(isCodeCollision({ code: "23505", message: "duplicate key", details: "Key (code)=(R1) already exists." }));
});

test("6/8. la restricción UNIQUE sigue siendo la garantía y los códigos históricos no se tocan", async () => {
    const historicos = ["R20261125101010", "PRB-007", "W20261201120000123"];
    const db = fakeDb(historicos);
    for (const h of historicos) assert.ok(isCodeCollision((await db.insert({ code: h })).error), "un código histórico sigue siendo único");
    const r = await writeWithUniqueCode((c) => db.insert({ code: c }));
    assert.ok(!historicos.includes(r.data!.code));
    assert.equal(db.rows.length, 1, "no se reescribió ningún código histórico");
});

test("7. búsqueda por código completo y parcial: el sello común permite buscar por prefijo y el texto se escapa", () => {
    const c = generateReservationCode(new Date("2026-12-11T13:06:36Z"), () => 42);
    assert.ok(c.toLowerCase().includes("r20261211130636"));
    assert.ok(c.includes("2026121113"));
    assert.equal(escapeLike("R_1%"), "R\\_1\\%");
});

test("11. sin efectos externos: el módulo de códigos no importa red, correo ni pagos", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../src/lib/reservations/codes.ts", import.meta.url), "utf8");
    assert.ok(!/resend|fetch\(|supabase|stripe|ical/i.test(src));
});

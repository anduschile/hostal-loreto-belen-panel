// LB-COT-02 (3.ª intervención): la autorización de solape nace SOLO en el servidor (superadmin comprobado), no la aporta el
// navegador, el flujo de cotizaciones no puede usarla y su ausencia (migración 03 sin aplicar) no rompe las escrituras.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMissingAuthColumn, makeOverlapAuthorization, withOverlapAuth, writeWithOverlapAuth } from "../src/lib/reservations/overlapAuth";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const walk = (d: string, out: string[] = []) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };

test("la autorización lleva quién y cuándo; withOverlapAuth no muta ni agrega nada sin autorización", () => {
    const a = makeOverlapAuthorization("super@example.invalid", new Date("2026-12-03T12:00:00Z"));
    assert.deepEqual(a, { by: "super@example.invalid", at: "2026-12-03T12:00:00.000Z" });
    const base = { room_id: 1 };
    assert.deepEqual(withOverlapAuth(base, a), { room_id: 1, overlap_authorized_by: "super@example.invalid", overlap_authorized_at: "2026-12-03T12:00:00.000Z" });
    assert.deepEqual(base, { room_id: 1 });
    assert.equal(withOverlapAuth(base, null), base);
    assert.equal(withOverlapAuth(base, undefined), base);
});

test("columna inexistente: se reintenta sin autorización; otros errores no se reintentan; sin autorización hay una sola escritura", async () => {
    const auth = makeOverlapAuthorization("super@example.invalid");
    const missing = { message: "Could not find the 'overlap_authorized_by' column of 'hostal_reservations' in the schema cache" };
    assert.equal(isMissingAuthColumn(missing), true);
    assert.equal(isMissingAuthColumn({ message: 'column "overlap_authorized_at" of relation "hostal_reservations" does not exist' }), true);
    assert.equal(isMissingAuthColumn({ message: "HABITACION_OCUPADA: la habitación 3 ya está ocupada" }), false);
    assert.equal(isMissingAuthColumn(null), false);

    const calls: (typeof auth | null)[] = [];
    const r1 = await writeWithOverlapAuth(auth, async (x) => { calls.push(x); return x ? { data: null, error: missing } : { data: { id: 1 }, error: null }; });
    assert.deepEqual(calls, [auth, null]); assert.equal(r1.error, null);

    const calls2: unknown[] = [];
    const r2 = await writeWithOverlapAuth(auth, async (x) => { calls2.push(x); return { data: null, error: { message: "HABITACION_OCUPADA" } }; });
    assert.equal(calls2.length, 1); assert.equal(r2.error?.message, "HABITACION_OCUPADA");

    const calls3: unknown[] = [];
    await writeWithOverlapAuth(null, async (x) => { calls3.push(x); return { data: null, error: missing }; });
    assert.equal(calls3.length, 1, "sin autorización no hay reintento");
});

test("el navegador no puede aportarla: ninguna ruta ni validador lee overlap_authorized_* del cuerpo, y mapToDb no la copia", () => {
    const files = walk(join(root, "src")).filter((f) => /\.(ts|tsx)$/.test(f));
    for (const f of files) {
        const rel = f.replaceAll("\\", "/").split("/src/")[1];
        const src = readFileSync(f, "utf8");
        if (!/overlap_authorized/.test(src)) continue;
        assert.ok(["lib/reservations/overlapAuth.ts"].includes(rel) || /^lib\/data\/reservations\.ts$/.test(rel) === false, `uso inesperado de overlap_authorized en ${rel}`);
        assert.doesNotMatch(src, /(body|input|parsed|payload|validation\.data)\??\.overlap_authorized/, `${rel} lee la autorización de datos del cliente`);
    }
    const data = read("src/lib/data/reservations.ts");
    const mapToDb = data.slice(data.indexOf("function mapToDb"), data.indexOf("export async function createReservation"));
    assert.doesNotMatch(mapToDb, /overlap_authorized/);
    for (const schema of ["reservations", "reservation-status"]) assert.doesNotMatch(read(`src/lib/validators/${schema}.ts`), /overlap_authorized/);
});

test("la autorización la entrega el guardia del servidor tras leer el rol superadmin; las rutas solo la reenvían", () => {
    const guard = read("src/lib/reservations/overlapGuard.ts");
    assert.match(guard, /auth\.role === "superadmin"[\s\S]{0,400}authorization: makeOverlapAuthorization\(/);
    assert.match(guard, /allowOverlap === true/);
    assert.match(read("src/app/api/reservations/route.ts"), /createReservation\(parsed, guard\.authorization\)/);
    assert.match(read("src/app/api/reservations/route.ts"), /updateReservation\(parsed\.id, parsed, guard\.authorization\)/);
    assert.match(read("src/app/api/reservations/[id]/status/route.tsx"), /writeWithOverlapAuth\(guard\.authorization/);
});

test("el flujo de cotizaciones no puede forzar solapamientos: jamás escribe overlap_authorized_* y su SQL lo descarta", () => {
    for (const f of walk(join(root, "src/lib/quotes")).concat(walk(join(root, "src/app/api/quotes")), walk(join(root, "src/app/api/public")))) {
        const src = readFileSync(f, "utf8");
        assert.doesNotMatch(src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, ""), /overlap_authorized/, `${f} no debe tocar la autorización de solape`);
    }
    const sql = read("docs/lb-cot-02/migraciones/03_conversion_y_concurrencia.sql");
    assert.match(sql, /hostal\.in_conversion/);
    assert.match(sql, /new\.overlap_authorized_by := null/);
    const rpc = sql.slice(sql.indexOf("create or replace function public.hostal_quote_generate_reservations"));
    assert.doesNotMatch(rpc.slice(0, rpc.indexOf("end $$;")).replace(/--.*$/gm, ""), /overlap_authorized_by\s*[,=]|overlap_authorized_at\s*[,=]/, "la RPC no inserta la autorización");
});

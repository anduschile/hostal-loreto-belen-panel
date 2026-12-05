// SEG-04 / H-04 — Ronda 32C: (1) correo del huésped en el formulario de reservas, (2) descuentos concurrentes en
// /api/companies/[id], (3) verificación de fila afectada en PATCH/DELETE. Datos ficticios; la base es una simulación
// con ESTADO que SÍ aplica los filtros del UPDATE (.eq/.is) y permite intercalar solicitudes.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Row = Record<string, any>;
let rows: Row[] = [];
let dbError: { message: string } | null = null;
let hook: (() => Promise<void> | void) | null = null; // se ejecuta tras la lectura de la validación, antes del UPDATE
const state = { role: "recepcion" as string | null };

function builder(table: string): any {
    const filters: Array<(r: Row) => boolean> = [];
    let upd: Row | null = null;
    const b: any = {};
    b.select = () => b;
    b.eq = (c: string, v: any) => { filters.push((r) => r[c] === v); return b; };
    b.is = (c: string, v: any) => { filters.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)); return b; };
    b.update = (p: Row) => { upd = p; return b; };
    const match = () => rows.filter((r) => filters.every((f) => f(r)));
    const run = async () => {
        if (table === "hostal_users") return { data: state.role ? { role: state.role, full_name: "P", is_active: true } : null, error: null };
        if (dbError) return { data: null, error: dbError };
        if (upd) { const m = match(); m.forEach((r) => Object.assign(r, upd)); return { data: m.map((r) => ({ id: r.id })), error: null }; }
        return { data: match().map((r) => ({ ...r })), error: null };
    };
    b.maybeSingle = async () => {
        if (table === "hostal_users") return run();
        const r: any = await run();
        const out = r.error ? r : { data: r.data[0] ?? null, error: null };
        if (hook) { const h = hook; hook = null; await h(); }
        return out;
    };
    b.single = b.maybeSingle;
    b.then = (res: any, rej: any) => run().then(res, rej);
    return b;
}
const client = { from: (t: string) => builder(t) };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.role ? { id: "11111111-aaaa-bbbb-cccc-222222222222" } : null }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => client } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: client } });
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const patch = (body: unknown) => new Request("http://x/api/companies/5", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const co = (over: Row = {}): Row => ({ id: 5, name: "Empresa Ficticia", discount_type: "monto_fijo", discount_value: 50, is_active: true, ...over });
const invalid = (r: Row) => r.discount_type === "porcentaje" && Number(r.discount_value) > 100;

// ───────────────────────── 2. CONCURRENCIA DE DESCUENTOS ─────────────────────────
test("concurrencia: tipo→porcentaje y valor→150 simultáneos (cada uno válido por separado) nunca dejan porcentaje >100", async () => {
    const { PATCH } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co()]; // monto 50: "porcentaje" (con 50) es válido; valor 150 (con monto) es válido
    // A lee (monto, 50) y valida; antes de su UPDATE, B completa su cambio de valor a 150.
    hook = async () => { const rb = await PATCH(patch({ discount_value: 150 }), ctx("5")); assert.equal(rb.status, 200, "B se aplica primero"); };
    const ra = await PATCH(patch({ discount_type: "porcentaje" }), ctx("5"));
    assert.equal(ra.status, 409, "A debe detectar que lo validado ya no está vigente");
    assert.match((await ra.json()).error, /modificada por otra solicitud/);
    assert.equal(rows.some(invalid), false, "estado final inválido");
    assert.deepEqual([rows[0].discount_type, rows[0].discount_value], ["monto_fijo", 150], "el cambio de B no fue sobrescrito");
    // Tras recargar, A reintenta: ahora se valida contra 150 y se rechaza con 400 (no escribe)
    const retry = await PATCH(patch({ discount_type: "porcentaje" }), ctx("5"));
    assert.equal(retry.status, 400);
    assert.equal(rows.some(invalid), false);
});

test("concurrencia: orden inverso (B lee, A escribe en medio) también termina en 409 sin estado inválido", async () => {
    const { PATCH } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co()];
    hook = async () => { const ra = await PATCH(patch({ discount_type: "porcentaje" }), ctx("5")); assert.equal(ra.status, 200); };
    const rb = await PATCH(patch({ discount_value: 150 }), ctx("5"));
    assert.equal(rb.status, 409);
    assert.equal(rows.some(invalid), false);
    assert.deepEqual([rows[0].discount_type, rows[0].discount_value], ["porcentaje", 50]);
});

test("concurrencia: valores nulos usan .is(); una modificación concurrente desde null también se detecta", async () => {
    const { PATCH } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co({ discount_type: null, discount_value: null })];
    // sin concurrencia: null → se aplica (el filtro .is(null) coincide)
    let r = await PATCH(patch({ discount_value: 20 }), ctx("5"));
    assert.equal(r.status, 200);
    assert.equal(rows[0].discount_value, 20);
    // con concurrencia: el valor deja de ser null antes del UPDATE
    rows = [co({ discount_type: null, discount_value: null })];
    hook = () => { rows[0].discount_value = 999; };
    r = await PATCH(patch({ discount_type: "porcentaje" }), ctx("5"));
    assert.equal(r.status, 409);
    assert.equal(rows[0].discount_value, 999, "no se sobrescribió");
    assert.equal(rows[0].discount_type, null);
});

test("sin concurrencia: descuento parcial válido se aplica con el formato de respuesta vigente; completo no depende de lo guardado", async () => {
    const { PATCH } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co({ discount_type: "porcentaje", discount_value: 10 })];
    let r = await PATCH(patch({ discount_value: 30 }), ctx("5"));
    assert.deepEqual([r.status, await r.json()], [200, { success: true }]);
    assert.equal(rows[0].discount_value, 30);
    r = await PATCH(patch({ discount_type: "monto_fijo", discount_value: 500 }), ctx("5"));
    assert.equal(r.status, 200);
    assert.deepEqual([rows[0].discount_type, rows[0].discount_value], ["monto_fijo", 500]);
});

// ───────────────────────── 3. FILA AFECTADA / ERRORES ─────────────────────────
test("PATCH/DELETE: id inexistente → 404 (parcial, no parcial y DELETE); error de base → 500, no 404", async () => {
    const { PATCH, DELETE } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co()];
    for (const body of [{ is_active: false }, { name: "X" }, { discount_value: 5 }, { discount_type: "ninguno" }]) {
        const r = await PATCH(patch(body), ctx("99"));
        assert.equal(r.status, 404, JSON.stringify(body));
    }
    assert.equal((await DELETE(new Request("http://x", { method: "DELETE" }), ctx("99"))).status, 404);
    assert.equal(rows[0].is_active, true, "no tocó otras filas");
    dbError = { message: "connection reset" };
    for (const body of [{ is_active: false }, { discount_value: 5 }]) {
        const r = await PATCH(patch(body), ctx("5"));
        assert.equal(r.status, 500, "error de base ≠ 404");
        assert.match((await r.json()).error, /connection reset/);
    }
    assert.equal((await DELETE(new Request("http://x", { method: "DELETE" }), ctx("5"))).status, 500);
    dbError = null;
});

test("PATCH/DELETE exitosos conservan { success: true } y escriben solo la fila pedida", async () => {
    const { PATCH, DELETE } = await import(new URL("../src/app/api/companies/[id]/route.ts", import.meta.url).href);
    rows = [co(), co({ id: 6 })];
    let r = await PATCH(patch({ name: "Nuevo" }), ctx("5"));
    assert.deepEqual([r.status, await r.json()], [200, { success: true }]);
    r = await DELETE(new Request("http://x", { method: "DELETE" }), ctx("6"));
    assert.deepEqual([r.status, await r.json()], [200, { success: true }]);
    assert.deepEqual([rows[0].name, rows[0].is_active, rows[1].is_active], ["Nuevo", true, false]);
});

// ───────────────────────── 1. CORREO DEL HUÉSPED (formulario de reservas) ─────────────────────────
type Call = { url: string; init: any };
const fakeFetch = (resp: { status?: number; json?: any; throws?: boolean; badJson?: boolean }, log: Call[]) =>
    (async (url: any, init: any) => {
        log.push({ url, init });
        if (resp.throws) throw new Error("network");
        return { ok: (resp.status ?? 200) < 400, status: resp.status ?? 200, json: async () => { if (resp.badJson) throw new Error("x"); return resp.json; } } as any;
    }) as unknown as typeof fetch;

test("correo huésped: válido y distinto → PUT {id,email} y ok; sin cambios → sin llamada; sin correo → sin llamada", async () => {
    const { updateGuestEmailIfChanged: u } = await import(new URL("../src/lib/guests/email-update.ts", import.meta.url).href);
    let log: Call[] = [];
    let r = await u(3, "  Nuevo@Ejemplo.test ", "viejo@ejemplo.test", true, fakeFetch({ json: { ok: true } }, log));
    assert.deepEqual(r, { ok: true, changed: true });
    assert.equal(log.length, 1);
    assert.deepEqual(JSON.parse(log[0].init.body), { id: 3, email: "Nuevo@Ejemplo.test" });
    log = [];
    assert.deepEqual(await u(3, "A@B.test", " a@b.TEST", true, fakeFetch({ json: { ok: true } }, log)), { ok: true, changed: false });
    assert.deepEqual(await u(3, "", "viejo@e.test", true, fakeFetch({ json: { ok: true } }, log)), { ok: true, changed: false });
    assert.deepEqual(await u(3, "   ", null, true, fakeFetch({ json: { ok: true } }, log)), { ok: true, changed: false }, "reserva sin correo sigue permitida");
    assert.equal(log.length, 0);
    // huésped desconocido para la lista local: se intenta actualizar igualmente (no se asume que coincide)
    assert.equal((await u(3, "a@b.test", undefined, false, fakeFetch({ json: { ok: true } }, log))).ok, true);
    assert.equal(log.length, 1);
});

test("correo huésped: inválido → error sin llamar al servidor; rechazo del servidor/red/respuesta rara → error (no continúa)", async () => {
    const { updateGuestEmailIfChanged: u } = await import(new URL("../src/lib/guests/email-update.ts", import.meta.url).href);
    const log: Call[] = [];
    for (const bad of ["sin-arroba", "a@", "@b.test", "a b@c.test", "x".repeat(201) + "@b.test"]) {
        const r = await u(3, bad, "viejo@e.test", true, fakeFetch({ json: { ok: true } }, log));
        assert.equal(r.ok, false, bad);
    }
    assert.equal(log.length, 0, "ningún inválido llega al servidor");
    for (const resp of [{ status: 400, json: { ok: false, error: "Email inválido" } }, { status: 500, json: { ok: false, error: "boom" } }, { status: 403, json: { error: "Forbidden" } }, { status: 200, json: { ok: false } }, { status: 200, json: null }, { status: 200, badJson: true }, { throws: true }]) {
        const r = await u(3, "nuevo@e.test", "viejo@e.test", true, fakeFetch(resp as any, log));
        assert.equal(r.ok, false, JSON.stringify(resp));
        assert.match((r as any).error, /La reserva no se guardó/);
    }
});

test("correo huésped: el cliente rechazado por el backend real (PUT /api/guests) coincide con el criterio del cliente", async () => {
    const { PUT } = await import(new URL("../src/app/api/guests/route.ts", import.meta.url).href);
    const { updateGuestEmailIfChanged: u } = await import(new URL("../src/lib/guests/email-update.ts", import.meta.url).href);
    rows = [{ id: 3, full_name: "H", email: "viejo@e.test", is_active: true }];
    for (const e of ["ok@e.test", "mal", "a@", "uno@dos@tres.test"]) {
        const viaClient = await u(3, e, "viejo@e.test", true, (async () => {
            const r = await PUT(new Request("http://x/api/guests", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: 3, email: e }) }));
            return r;
        }) as any);
        const direct = await PUT(new Request("http://x/api/guests", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: 3, email: e }) }));
        assert.equal(viaClient.ok, direct.status === 200, `criterio distinto para ${e}`);
    }
});

test("formulario de reservas: un fallo del correo detiene el guardado y el voucher; se conservan los bloqueos existentes", () => {
    const src = readFileSync(new URL("../src/components/reservations/ReservationFormModal.tsx", import.meta.url), "utf8");
    // El resultado del correo se evalúa y corta handleSaveInternal ANTES de guardar la reserva
    const step1 = src.indexOf("updateGuestEmailIfChanged(");
    const failReturn = src.indexOf(`if ("error" in emailRes) return { ok: false, error: emailRes.error };`);
    const step2 = src.indexOf("// STEP 2: Save Reservation");
    assert.ok(step1 > 0 && failReturn > step1 && step2 > failReturn, "orden: correo → corte → guardado");
    assert.equal(/fetch\("\/api\/guests",\s*\{\s*method: "PUT"/.test(src), false, "ya no hay PUT de correo sin comprobar");
    // El voucher solo se envía si handleSaveInternal devolvió ok (que ahora incluye el correo)
    const sv = src.slice(src.indexOf("const handleSaveAndSendVoucher"));
    assert.ok(sv.indexOf("if (!result.ok)") > 0 && sv.indexOf("if (!result.ok)") < sv.indexOf("/send-voucher"));
    // Bloqueos previos intactos
    assert.match(src, /submitLockRef\.current/);
    assert.match(src, /overlapBlocked/);
    assert.match(src, /documentacion_pendiente/);
    assert.match(src, /Para enviar el voucher, debe ingresar un correo electrónico/);
});

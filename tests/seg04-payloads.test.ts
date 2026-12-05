// SEG-04 / H-04 — Validación de payloads en /api/guests (PUT), /api/companies/[id] (PATCH) y /api/meal-consumption/[id] (PUT).
// Rutas reales con las FRONTERAS simuladas (cookies, Supabase Auth, base). Datos ficticios; no toca ninguna base.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Prof = { role: string | null; full_name: string; is_active: boolean } | null;
const state: { user: { id: string } | null; profile: Prof } = { user: null, profile: null };
const as = (role: string | null) => { state.user = role ? { id: "11111111-aaaa-bbbb-cccc-222222222222" } : null; state.profile = role ? { role, full_name: "Persona Ficticia", is_active: true } : null; };

type Call = { kind: "update" | "insert" | "delete"; name: string; args?: any };
let calls: Call[] = [];
let tables: Record<string, any> = {};
const reset = () => { calls = []; tables = {}; };
const writes = () => calls.filter((c) => c.name !== "hostal_users");
const updates = (name: string) => calls.filter((c) => c.kind === "update" && c.name === name);

function builder(table: string): any {
    const b: any = {};
    let isUpdate = false;
    for (const m of ["select", "eq", "neq", "lt", "lte", "gt", "in", "is", "not", "order", "limit", "range", "or"]) b[m] = () => b;
    b.update = (payload: any) => { isUpdate = true; calls.push({ kind: "update", name: table, args: payload }); return b; };
    b.insert = (payload: any) => { calls.push({ kind: "insert", name: table, args: payload }); return b; };
    b.delete = () => { calls.push({ kind: "delete", name: table }); return b; };
    const one = async () => {
        const v = table === "hostal_users" ? state.profile : tables[table];
        return v ? { data: v, error: null } : { data: null, error: { code: "PGRST116", message: "no rows" } };
    };
    b.single = one;
    b.maybeSingle = async () => { const r: any = await one(); return r.error ? { data: null, error: null } : r; }; // como supabase-js: sin fila ⇒ data null, sin error
    b.then = (res: any, rej: any) => Promise.resolve({ data: isUpdate ? [{ id: 1 }] : [], error: null }).then(res, rej);
    return b;
}
const fakeClient = { from: (t: string) => builder(t) };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeClient } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: fakeClient } });
});

const ctx = (id = "7") => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown, raw?: string) => new Request("http://x/api/test", { method, headers: { "Content-Type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
const load = async (path: string) => {
    const ts = new URL(`../src/app/api/${path}/route.ts`, import.meta.url);
    return import(existsSync(fileURLToPath(ts)) ? ts.href : new URL(`../src/app/api/${path}/route.tsx`, import.meta.url).href);
};

const GUEST = { id: 3, full_name: "Huésped Ficticio", email: null, is_active: true };
const CONSUMPTION = { id: 9, meal_service_id: 4, guest_id: 3, company_id: 5, eleccion: "A", estado_whatsapp: "pendiente", precio_snapshot: 8000, menu_servido_id: 21 };
const SERVICE = { id: 4, menu_a_id: 21, menu_b_id: 22, tipo_precio: "preferencial", tipo_servicio: "almuerzo", fecha: "2026-12-05" };

// ───────────────────────── HUÉSPEDES ─────────────────────────
test("huéspedes PUT: actualización parcial válida (solo email, como ReservationFormModal) y edición completa (como HuespedesClient)", async () => {
    const { PUT } = await load("guests");
    reset(); as("recepcion"); tables = { hostal_guests: GUEST };
    let res = await PUT(req("PUT", { id: 3, email: "nuevo@ejemplo.test" }));
    assert.equal(res.status, 200);
    assert.deepEqual(updates("hostal_guests")[0].args, { email: "nuevo@ejemplo.test" }, "solo viaja lo enviado: sin exigir campos de creación");
    reset(); as("superadmin"); tables = { hostal_guests: GUEST };
    const full = { full_name: "Huésped Ficticio", document_id: "1-9", email: "", phone: "+56 9 0000", country: "Chile", notes: null, is_active: true };
    res = await PUT(req("PUT", { id: 3, ...full }));
    assert.equal(res.status, 200);
    assert.deepEqual(updates("hostal_guests")[0].args, full);
    assert.equal((await res.json()).ok, true);
});

test("huéspedes PUT: id inválido, campos desconocidos/internos, tipos y rangos → 400 y NINGUNA escritura", async () => {
    const { PUT } = await load("guests");
    const bad: unknown[] = [
        {}, { email: "a@b.test" }, { id: null, email: "a@b.test" }, { id: "3", email: "a@b.test" }, { id: 0, email: "a@b.test" }, { id: -1, email: "a@b.test" },
        { id: 1.5, email: "a@b.test" }, { id: [3], email: "a@b.test" }, { id: 3 }, // sin campos
        { id: 3, created_at: "2020-01-01" }, { id: 3, updated_at: "2020-01-01" }, { id: 3, role: "superadmin" }, { id: 3, columna_nueva: 1 },
        { id: 3, full_name: "" }, { id: 3, full_name: "   " }, { id: 3, full_name: null }, { id: 3, full_name: 5 },
        { id: 3, email: "no-es-email" }, { id: 3, email: 5 }, { id: 3, is_active: "false" }, { id: 3, is_active: null },
        { id: 3, notes: "x".repeat(2001) }, { id: 3, phone: { a: 1 } }, { id: 3, full_name: "x".repeat(201) },
        [], "texto", null, 7,
    ];
    for (const b of bad) {
        reset(); as("recepcion"); tables = { hostal_guests: GUEST };
        const res = await PUT(req("PUT", b));
        assert.equal(res.status, 400, `debía rechazar ${JSON.stringify(b)}`);
        assert.equal((await res.json()).ok, false);
        assert.equal(writes().length, 0, `escribió con ${JSON.stringify(b)}`);
    }
    reset(); as("recepcion");
    const res = await PUT(req("PUT", undefined, "{no es json"));
    assert.equal(res.status, 400);
    assert.equal(writes().length, 0);
});

test("huéspedes PUT: valores nulos legítimos se conservan (limpiar teléfono/notas)", async () => {
    const { PUT } = await load("guests");
    reset(); as("recepcion"); tables = { hostal_guests: GUEST };
    const res = await PUT(req("PUT", { id: 3, phone: null, notes: null, document_id: null, country: null, email: null }));
    assert.equal(res.status, 200);
    assert.deepEqual(updates("hostal_guests")[0].args, { phone: null, notes: null, document_id: null, country: null, email: null });
});

test("huéspedes: la capa de datos descarta columnas ajenas aunque otro consumidor las envíe", async () => {
    const data = await import(new URL("../src/lib/data/guests.ts", import.meta.url).href);
    reset(); tables = { hostal_guests: GUEST };
    await data.updateGuest(3, { full_name: "N", created_at: "2000-01-01", id: 99, role: "x" } as any);
    assert.deepEqual(updates("hostal_guests")[0].args, { full_name: "N" });
    await assert.rejects(() => data.updateGuest(3, { created_at: "x" } as any), /No hay campos/);
    await assert.rejects(() => data.updateGuest(0, { full_name: "N" }), /ID inválido/);
    reset(); tables = { hostal_guests: GUEST };
    await data.createGuest({ full_name: "N", id: 5, created_at: "x" } as any);
    assert.deepEqual(calls.find((c) => c.kind === "insert")!.args, { full_name: "N" });
});

test("huéspedes: POST (creación) mantiene su validación y formato", async () => {
    const { POST } = await load("guests");
    reset(); as("recepcion"); tables = { hostal_guests: GUEST };
    assert.equal((await POST(req("POST", { full_name: "Nuevo Ficticio", email: "x@y.test", is_active: true }))).status, 200);
    reset(); as("recepcion");
    assert.equal((await POST(req("POST", { email: "x@y.test" }))).status, 400);
    assert.equal(writes().length, 0);
});

// ───────────────────────── EMPRESAS ─────────────────────────
test("empresas PATCH: activar/desactivar y edición completa del formulario (precios, descuentos, condiciones)", async () => {
    const { PATCH } = await load("companies/[id]");
    reset(); as("recepcion");
    let res = await PATCH(req("PATCH", { is_active: false }), ctx("5"));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { success: true }, "formato de respuesta intacto");
    let u = updates("hostal_companies")[0].args;
    assert.equal(u.is_active, false);
    assert.ok(typeof u.updated_at === "string", "updated_at lo fija el servidor");
    reset(); as("superadmin");
    const form = { name: "  Empresa Ficticia ", rut: "76.000.000-0", contact_name: "Contacto", contact_email: "c@e.test", contact_phone: "123", notes: null, discount_type: "porcentaje", discount_value: 10, credit_days: 30, precio_preferencial: 8000, precio_normal: 12000, is_active: true };
    res = await PATCH(req("PATCH", form), ctx("5"));
    assert.equal(res.status, 200);
    u = updates("hostal_companies")[0].args;
    assert.equal(u.name, "Empresa Ficticia");
    for (const k of ["rut", "contact_name", "contact_email", "contact_phone", "notes", "discount_type", "discount_value", "credit_days", "precio_preferencial", "precio_normal", "is_active"]) assert.deepEqual(u[k], (form as any)[k === "name" ? "name" : k], k);
});

test("empresas PATCH: id inválido, campos internos/desconocidos, tipos y rangos → 400 y NINGUNA escritura", async () => {
    const { PATCH } = await load("companies/[id]");
    for (const id of ["abc", "0", "-1", "1.5", "7abc", "1e3", "", " 7", "99999999999999999999"]) {
        reset(); as("recepcion");
        const res = await PATCH(req("PATCH", { is_active: true }), ctx(id));
        assert.equal(res.status, 400, `id ${JSON.stringify(id)}`);
        assert.equal(writes().length, 0);
    }
    const bad: unknown[] = [
        {}, { id: 9 }, { created_at: "2020-01-01" }, { updated_at: "2020-01-01" }, { is_active: true, id: 1 }, { doc_tracking: true }, { internal_quote: true }, { columna_nueva: 1 },
        { name: "" }, { name: "  " }, { name: null }, { name: 5 }, { is_active: "true" }, { is_active: null }, { discount_type: "otro" }, { discount_type: null },
        { discount_value: -1 }, { discount_value: "10" }, { discount_value: Infinity }, { discount_type: "porcentaje", discount_value: 150 },
        { credit_days: -1 }, { credit_days: 1.5 }, { credit_days: 99999 }, { credit_days: "30" }, { precio_preferencial: -5 }, { precio_normal: "abc" }, { precio_normal: 1e12 },
        { notes: "x".repeat(2001) }, { rut: {} }, [], "texto", null,
    ];
    for (const b of bad) {
        reset(); as("recepcion");
        const res = await PATCH(req("PATCH", b), ctx("5"));
        assert.equal(res.status, 400, `debía rechazar ${JSON.stringify(b)}`);
        assert.ok(typeof (await res.json()).error === "string");
        assert.equal(writes().length, 0, `escribió con ${JSON.stringify(b)}`);
    }
    reset(); as("recepcion");
    assert.equal((await PATCH(req("PATCH", undefined, "{roto"), ctx("5"))).status, 400);
    assert.equal(writes().length, 0);
});

test("empresas DELETE (desactivar): valida id y conserva su comportamiento", async () => {
    const { DELETE } = await load("companies/[id]");
    reset(); as("recepcion");
    assert.equal((await DELETE(req("DELETE"), ctx("abc"))).status, 400);
    assert.equal(writes().length, 0);
    reset(); as("recepcion");
    assert.equal((await DELETE(req("DELETE"), ctx("5"))).status, 200);
    assert.deepEqual(updates("hostal_companies")[0].args, { is_active: false });
});

// ───────────────────────── CONSUMO DE COMIDAS ─────────────────────────
const mealTables = () => ({ hostal_meal_consumption: CONSUMPTION, hostal_meal_services: SERVICE, hostal_companies: { precio_preferencial: 9500, precio_normal: 13000 } });

test("consumo PUT: elección A/B resuelve precio y plato en el SERVIDOR (tarifa de la empresa; snapshot histórico preservado)", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    reset(); as("recepcion"); tables = mealTables();
    let res = await PUT(req("PUT", { eleccion: "B" }), ctx("9"));
    assert.equal(res.status, 200);
    let u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.eleccion, "B");
    assert.equal(u.precio_snapshot, 9500, "tarifa preferencial de la empresa");
    assert.equal(u.menu_servido_id, 22, "plato B del servicio");
    reset(); as("recepcion"); tables = { ...mealTables(), hostal_meal_services: { ...SERVICE, tipo_precio: "normal" } };
    await PUT(req("PUT", { eleccion: "A" }), ctx("9"));
    u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.precio_snapshot, 13000);
    assert.equal(u.menu_servido_id, 21);
});

test("consumo PUT: manipulación de precio/plato desde el navegador → 400 y sin escritura (con y sin elección A/B)", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    const bodies: unknown[] = [
        { precio_snapshot: 1 }, { menu_servido_id: 999 }, { eleccion: "A", precio_snapshot: 1 }, { eleccion: "B", menu_servido_id: 999 },
        { eleccion: null, precio_snapshot: 0 }, { estado_whatsapp: "enviado", menu_servido_id: 1 }, { precio_snapshot: null },
        { meal_service_id: 99 }, { guest_id: 99 }, { company_id: 99 }, { reservation_id: 99 }, { id: 1 }, { created_at: "2020-01-01" }, { updated_at: "2020-01-01" },
    ];
    for (const b of bodies) {
        reset(); as("recepcion"); tables = mealTables();
        const res = await PUT(req("PUT", b), ctx("9"));
        assert.equal(res.status, 400, `debía rechazar ${JSON.stringify(b)}`);
        assert.equal(writes().length, 0, `escribió con ${JSON.stringify(b)}`);
    }
});

test("consumo PUT: valores inválidos (elección, estado, fecha, tipos, id) → 400 sin escritura", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    const bodies: unknown[] = [
        {}, { eleccion: "C" }, { eleccion: "a" }, { eleccion: 1 }, { eleccion: "" }, { estado_whatsapp: "otro" }, { estado_whatsapp: null }, { estado_whatsapp: 1 },
        { whatsapp_enviado_at: "ayer" }, { whatsapp_enviado_at: 5 }, { notas: 5 }, { notas: "x".repeat(1001) }, [], "texto", null,
    ];
    for (const b of bodies) {
        reset(); as("recepcion"); tables = mealTables();
        const res = await PUT(req("PUT", b), ctx("9"));
        assert.equal(res.status, 400, `debía rechazar ${JSON.stringify(b)}`);
        assert.equal(writes().length, 0);
    }
    for (const id of ["abc", "0", "-3", "9x", "1.5"]) {
        reset(); as("recepcion"); tables = mealTables();
        assert.equal((await PUT(req("PUT", { estado_whatsapp: "enviado" }), ctx(id))).status, 400, id);
        assert.equal(writes().length, 0);
    }
    reset(); as("recepcion"); tables = mealTables();
    assert.equal((await PUT(req("PUT", undefined, "{roto"), ctx("9"))).status, 400);
    assert.equal(writes().length, 0);
});

test("consumo PUT: flujos legítimos sin elección conservan campos históricos (WhatsApp, quitar elección, notas)", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    reset(); as("recepcion"); tables = mealTables();
    let res = await PUT(req("PUT", { estado_whatsapp: "enviado", whatsapp_enviado_at: new Date().toISOString() }), ctx("9"));
    assert.equal(res.status, 200);
    let u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.estado_whatsapp, "enviado");
    assert.equal("precio_snapshot" in u, false, "el estado de WhatsApp no toca el snapshot histórico");
    assert.equal("menu_servido_id" in u, false);
    reset(); as("recepcion"); tables = mealTables();
    res = await PUT(req("PUT", { eleccion: null }), ctx("9"));
    assert.equal(res.status, 200);
    u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.eleccion, null, "null es válido: deshace la elección (comportamiento existente)");
    assert.equal("precio_snapshot" in u, false);
    reset(); as("recepcion"); tables = mealTables();
    assert.equal((await PUT(req("PUT", { notas: null, estado_whatsapp: "respondido" }), ctx("9"))).status, 200);
});

test("consumo PUT: registro inexistente → 404 sin escritura", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    reset(); as("recepcion"); tables = {};
    assert.equal((await PUT(req("PUT", { eleccion: "A" }), ctx("9"))).status, 404);
    assert.equal(writes().length, 0);
});

// ───────────────────────── ROLES (H-03) ─────────────────────────
test("roles: sin sesión y housekeeping no llegan a la base en las tres rutas; recepción y superadmin operan", async () => {
    const cases: [string, string, unknown, string][] = [
        ["guests", "PUT", { id: 3, email: "a@b.test" }, ""], ["companies/[id]", "PATCH", { is_active: true }, "5"], ["meal-consumption/[id]", "PUT", { estado_whatsapp: "enviado" }, "9"],
    ];
    for (const [path, method, body, id] of cases) {
        const mod = await load(path);
        for (const role of ["housekeeping", null, "administrador"]) {
            reset(); as(role); tables = { ...mealTables(), hostal_guests: GUEST };
            const res = await mod[method](req(method, body), ctx(id));
            assert.ok([401, 403].includes(res.status), `${method} ${path} como ${role}: ${res.status}`);
            assert.equal(writes().length, 0, `${method} ${path} como ${role} tocó datos`);
        }
        for (const role of ["recepcion", "superadmin"]) {
            reset(); as(role); tables = { ...mealTables(), hostal_guests: GUEST };
            assert.equal((await mod[method](req(method, body), ctx(id))).status, 200, `${method} ${path} como ${role}`);
        }
    }
});

// ───────────────────────── 32B-A: null histórico ≠ 0 al editar empresas ─────────────────────────
test("formulario de empresas: al editar solo viaja lo modificado; null histórico no se convierte en 0; sin metadatos", async () => {
    const { buildCompanyPayload } = await import(new URL("../src/lib/companies/form-payload.ts", import.meta.url).href);
    const { companyUpdateSchema } = await import(new URL("../src/lib/validators/companies.ts", import.meta.url).href);
    // Registro tal como lo devuelve GET /api/companies (select *): metadatos, columnas documentales y precios null
    const stored = { id: 5, name: "Empresa Ficticia", rut: null, contact_name: "C", contact_email: null, contact_phone: null, notes: null, discount_type: null, discount_value: null,
        credit_days: 30, precio_preferencial: null, precio_normal: 8000, is_active: true, created_at: "2026-01-01", updated_at: "2026-02-02", doc_tracking: true };
    // Sin tocar nada → payload vacío (la página no llama a la API)
    assert.deepEqual(buildCompanyPayload({ ...stored }, stored), {});
    // Cambiar solo el nombre: no aparecen precios, descuento, id ni timestamps
    const p = buildCompanyPayload({ ...stored, name: " Nuevo Nombre " }, stored);
    assert.deepEqual(p, { name: "Nuevo Nombre" });
    assert.equal(companyUpdateSchema.safeParse(p).success, true);
    // Editar un precio deliberadamente a 0 SÍ se envía (decisión del usuario)
    assert.deepEqual(buildCompanyPayload({ ...stored, precio_preferencial: 0 }, stored), { precio_preferencial: 0 });
    // Alta: valores por defecto, todo dentro del contrato del PATCH/POST
    const c = buildCompanyPayload({ name: "Alta", rut: "", discount_type: "ninguno", discount_value: 0, credit_days: 0, precio_preferencial: 0, precio_normal: 0, is_active: true }, null);
    assert.equal(companyUpdateSchema.safeParse(c).success, true);
    assert.deepEqual(Object.keys(buildCompanyPayload({ ...stored }, null)).filter((k) => !["name", "rut", "contact_name", "contact_email", "contact_phone", "notes", "discount_type", "discount_value", "credit_days", "precio_preferencial", "precio_normal", "is_active"].includes(k)), []);
});

test("empresas PATCH: guardar solo el nombre no toca precios (preserva null)", async () => {
    const { PATCH } = await load("companies/[id]");
    reset(); as("recepcion");
    assert.equal((await PATCH(req("PATCH", { name: "Otro" }), ctx("5"))).status, 200);
    const u = updates("hostal_companies")[0].args;
    assert.deepEqual(Object.keys(u).sort(), ["name", "updated_at"]);
});

// ───────────────────────── 32B-B: descuento parcial con combinación efectiva ─────────────────────────
test("empresas PATCH: descuento parcial valida la combinación efectiva tipo/valor con lo guardado", async () => {
    const { PATCH } = await load("companies/[id]");
    const store = (t: string | null, v: number | null) => ({ hostal_companies: { discount_type: t, discount_value: v } });
    const cases: [any, ReturnType<typeof store>, number][] = [
        [{ discount_value: 150 }, store("porcentaje", 10), 400],     // solo valor; tipo guardado porcentaje
        [{ discount_value: 150 }, store("monto_fijo", 0), 200],      // mismo valor es válido como monto fijo
        [{ discount_value: 150 }, store("ninguno", 0), 200],
        [{ discount_value: 100 }, store("porcentaje", 10), 200],     // borde
        [{ discount_value: 101 }, store("porcentaje", 10), 400],
        [{ discount_type: "porcentaje" }, store("monto_fijo", 50000), 400], // solo tipo; valor guardado 50000
        [{ discount_type: "porcentaje" }, store("monto_fijo", 20), 200],
        [{ discount_type: "monto_fijo" }, store("porcentaje", 10), 200],
        [{ discount_type: "porcentaje" }, store(null, null), 200],   // histórico sin valor
        [{ discount_value: 150 }, store(null, null), 200],           // tipo null: no es porcentaje
        [{ discount_type: "porcentaje", discount_value: 150 }, store("monto_fijo", 0), 400], // ambos: no necesita lectura
        [{ discount_type: "monto_fijo", discount_value: 150 }, store("porcentaje", 10), 200],
    ];
    for (const [body, t, status] of cases) {
        reset(); as("recepcion"); tables = t;
        const res = await PATCH(req("PATCH", body), ctx("5"));
        assert.equal(res.status, status, `${JSON.stringify(body)} con guardado ${JSON.stringify(t.hostal_companies)}`);
        assert.equal(updates("hostal_companies").length, status === 200 ? 1 : 0, `escrituras con ${JSON.stringify(body)}`);
    }
    reset(); as("recepcion"); tables = {};
    assert.equal((await PATCH(req("PATCH", { discount_value: 10 }), ctx("5"))).status, 404, "empresa inexistente");
    assert.equal(writes().length, 0);
});

// ───────────────────────── 32B-C: snapshots al quitar y volver a elegir ─────────────────────────
test("consumo: quitar la elección conserva el snapshot; volver a elegir lo recalcula con la regla vigente (sin cambios comerciales)", async () => {
    const { PUT } = await load("meal-consumption/[id]");
    // 1) Quitar elección: SOLO eleccion (+ updated_at), snapshot y plato servido intactos en la fila
    reset(); as("recepcion"); tables = mealTables();
    await PUT(req("PUT", { eleccion: null }), ctx("9"));
    let u = updates("hostal_meal_consumption")[0].args;
    assert.deepEqual(Object.keys(u).sort(), ["eleccion", "updated_at"]);
    // 2) Volver a elegir A con la fila ya sin elección: se resuelven de nuevo precio y plato (regla vigente)
    reset(); as("recepcion"); tables = { ...mealTables(), hostal_meal_consumption: { ...CONSUMPTION, eleccion: null } };
    await PUT(req("PUT", { eleccion: "A" }), ctx("9"));
    u = updates("hostal_meal_consumption")[0].args;
    assert.deepEqual([u.eleccion, u.precio_snapshot, u.menu_servido_id], ["A", 9500, 21]);
    // 3) Sin tarifa configurada: snapshot null + nota de revisión (comportamiento existente) y SIN aceptar precio del cliente
    reset(); as("recepcion"); tables = { ...mealTables(), hostal_companies: { precio_preferencial: null, precio_normal: null } };
    await PUT(req("PUT", { eleccion: "B" }), ctx("9"));
    u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.precio_snapshot, null);
    assert.match(u.notas, /Precio no configurado/);
    // Tarifa de empresa 0 (no null): regla existente conserva 0 en el snapshot y marca la nota; se documenta, no se cambia
    reset(); as("recepcion"); tables = { ...mealTables(), hostal_companies: { precio_preferencial: 0, precio_normal: 0 } };
    await PUT(req("PUT", { eleccion: "B" }), ctx("9"));
    u = updates("hostal_meal_consumption")[0].args;
    assert.equal(u.precio_snapshot, 0);
    assert.match(u.notas, /Precio no configurado/);
    assert.equal(u.menu_servido_id, 22);
});

// ───────────────────────── 32B-D: los consumidores legítimos no envían propiedades rechazadas ─────────────────────────
test("consumidores reales: los cuerpos que arma la interfaz cumplen los nuevos esquemas", async () => {
    const { guestUpdateSchema } = await import(new URL("../src/lib/validators/guests.ts", import.meta.url).href);
    const { mealConsumptionUpdateSchema } = await import(new URL("../src/lib/validators/meal-consumption.ts", import.meta.url).href);
    const { readFileSync } = await import("node:fs");
    const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
    const ok = (s: any, v: unknown, l: string) => assert.equal(s.safeParse(v).success, true, l);
    // Cuerpos construidos con las mismas claves que los componentes (ver las fuentes comprobadas abajo)
    ok(guestUpdateSchema, { id: 3, full_name: "N", document_id: "", email: "", phone: "", country: "", notes: "", is_active: true }, "HuespedesClient (editar)");
    ok(guestUpdateSchema, { id: 3, email: "a@b.cl" }, "ReservationFormModal (email)");
    ok(mealConsumptionUpdateSchema, { eleccion: "A" }, "MealConsumptionTable elección");
    ok(mealConsumptionUpdateSchema, { eleccion: null }, "MealConsumptionTable quitar elección");
    ok(mealConsumptionUpdateSchema, { estado_whatsapp: "respondido" }, "MealConsumptionTable estado");
    ok(mealConsumptionUpdateSchema, { estado_whatsapp: "enviado", whatsapp_enviado_at: new Date().toISOString() }, "WhatsappPreviewModal");
    // Guardia sobre las fuentes: las claves que envían siguen siendo exactamente esas
    const hues = src("app/panel/huespedes/HuespedesClient.tsx");
    assert.match(hues, /body: JSON\.stringify\(\{ id: editingGuest\.id, \.\.\.payload \}\)/);
    const keys = /const payload = \{([^}]*)\}/.exec(hues)![1].split(",").map((x) => x.split(":")[0].trim()).filter(Boolean);
    assert.deepEqual(keys, ["full_name", "document_id", "email", "phone", "country", "notes", "is_active"]);
    assert.match(src("lib/guests/email-update.ts"), /JSON\.stringify\(\{ id: guestId, email \}\)/);
    for (const f of ["components/menus/MealConsumptionTable.tsx", "components/menus/WhatsappPreviewModal.tsx"]) {
        const t = src(f);
        assert.equal(/precio_snapshot|menu_servido_id/.test(/meal-consumption\/\$\{[^`]*`[\s\S]{0,200}?JSON\.stringify\(([\s\S]*?)\)\s*,?\s*\}/.exec(t)?.[1] ?? ""), false, `${f} envía campos del servidor`);
    }
    // El formulario de empresas ya no envía el registro completo
    assert.match(src("app/panel/empresas/page.tsx"), /buildCompanyPayload\(formData, editingCompany\)/);
    assert.equal(/JSON\.stringify\(formData\)/.test(src("app/panel/empresas/page.tsx")), false);
    assert.match(src("app/panel/empresas/page.tsx"), /JSON\.stringify\(\{ is_active: newState \}\)/);
});

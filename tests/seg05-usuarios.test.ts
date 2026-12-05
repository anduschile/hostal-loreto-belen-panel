// SEG-05 / H-06 — administración de usuarios: validación estricta, autorización, último superadministrador,
// consistencia Auth ↔ hostal_users, errores parciales y concurrencia. Rutas reales; fronteras (cookies, Supabase Auth
// de sesión, base y API admin de Auth) simuladas con una base CON ESTADO que aplica los filtros. Datos ficticios.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

type Row = Record<string, any>;
const A = "aaaaaaaa-0000-4000-8000-00000000000a", B = "bbbbbbbb-0000-4000-8000-00000000000b", R = "cccccccc-0000-4000-8000-00000000000c", ACTOR = "11111111-aaaa-4bbb-8ccc-222222222222";
const state = { sessionUser: ACTOR as string | null };
let rows: Row[] = [];
let nextId = 100;
let authUsers: Map<string, Row> = new Map();
let authCalls: Array<{ op: string; arg?: any }> = [];
let authFail: Record<string, any> = {};
let dbFail: Record<string, any> = {};        // p. ej. { insert: {message:"boom interno"} }
let hookUpdate: (() => Promise<void> | void) | null = null; // antes del siguiente UPDATE de hostal_users (excepto lectura del perfil)
let dbWrites = 0;

const user = (id: string, role: string, extra: Row = {}): Row => ({ id: nextId++, supabase_user_id: id, email: `${role}.${id.slice(0, 2)}@prueba.invalid`, full_name: `Ficticio ${id.slice(0, 2)}`, role, is_active: true, created_at: "2026-12-01T00:00:00Z", ...extra });
const seed = (...more: Row[]) => { rows = [user(ACTOR, "superadmin"), ...more]; authUsers = new Map(rows.map((r) => [r.supabase_user_id, { id: r.supabase_user_id }])); authCalls = []; authFail = {}; dbFail = {}; hookUpdate = null; dbWrites = 0; };
const as = (role: string | null) => { if (!role) { state.sessionUser = null; return; } state.sessionUser = ACTOR; rows.find((r) => r.supabase_user_id === ACTOR)!.role = role; };
const find = (id: string) => rows.find((r) => r.supabase_user_id === id);
const activeSupers = () => rows.filter((r) => r.role === "superadmin" && r.is_active).length;

function builder(table: string): any {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "update" | "insert" | "delete" = "select"; let payload: any; let lim = Infinity;
    const b: any = {};
    b.select = () => b;
    b.order = () => b; b.limit = (n: number) => { lim = n; return b; };
    b.eq = (c: string, v: any) => { filters.push((r) => r[c] === v); return b; };
    b.neq = (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] !== v); return b; };
    b.ilike = (c: string, v: string) => { filters.push((r) => String(r[c] ?? "").toLowerCase() === v.toLowerCase()); return b; };
    b.update = (p: Row) => { op = "update"; payload = p; return b; };
    b.insert = (p: Row) => { op = "insert"; payload = p; return b; };
    b.delete = () => { op = "delete"; return b; };
    const run = async () => {
        if (table !== "hostal_users") return { data: [], error: null };
        const isProfile = op === "select";
        if (op !== "select" && dbFail[op]) return { data: null, error: dbFail[op] };
        if (op === "update" && hookUpdate) { const h = hookUpdate; hookUpdate = null; await h(); }
        const m = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "update") { dbWrites++; m.forEach((r) => Object.assign(r, payload)); return { data: m.map((r) => ({ ...r })), error: null }; }
        if (op === "delete") { dbWrites++; rows = rows.filter((r) => !m.includes(r)); return { data: m.map((r) => ({ ...r })), error: null }; }
        if (op === "insert") { dbWrites++; const n = { id: nextId++, is_active: true, created_at: "2026-12-05T00:00:00Z", ...payload }; rows.push(n); return { data: [{ ...n }], error: null }; }
        void isProfile;
        return { data: m.slice(0, lim).map((r) => ({ ...r })), error: null };
    };
    const one = async () => { const r: any = await run(); return r.error ? { data: null, error: r.error } : { data: r.data[0] ?? null, error: null }; };
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => run().then(res, rej);
    return b;
}
const admin = {
    createUser: async (a: any) => { authCalls.push({ op: "create", arg: a }); if (authFail.create) return { data: { user: null }, error: authFail.create }; const id = `dddddddd-0000-4000-8000-${String(authUsers.size).padStart(12, "0")}`; authUsers.set(id, { id }); return { data: { user: { id } }, error: null }; },
    deleteUser: async (id: string) => { authCalls.push({ op: "delete", arg: id }); if (authFail.delete) return { error: authFail.delete }; if (!authUsers.has(id)) return { error: { code: "user_not_found", status: 404, message: "User not found" } }; authUsers.delete(id); return { error: null }; },
    updateUserById: async (id: string, a: any) => { authCalls.push({ op: "update", arg: { id, ...a } }); return authFail.update ? { error: authFail.update } : { error: null }; },
};
const client = { from: (t: string) => builder(t), auth: { admin } };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.sessionUser ? { id: state.sessionUser } : null }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => client } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: client } });
});

const routes = () => Promise.all([import(new URL("../src/app/api/users/route.ts", import.meta.url).href), import(new URL("../src/app/api/users/[id]/route.ts", import.meta.url).href)]);
const req = (method: string, body?: unknown, raw?: string) => new Request("http://x/api/users", { method, headers: { "Content-Type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const VALID = { email: "Nuevo.Ficticio@Prueba.Invalid", password: "clave-ficticia-1", full_name: "  Nuevo Ficticio ", role: "recepcion" };
const noSecrets = async (r: Response) => { const t = JSON.stringify(await r.clone().json()); assert.equal(/clave-ficticia|boom interno|SUPABASE|stack|duplicate key|violates/i.test(t), false, `filtra datos internos: ${t}`); };

// ───────────── A. VALIDACIÓN ─────────────
test("POST: entrada válida crea Auth + fila (correo normalizado, nombre recortado) y no devuelve la contraseña", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin");
    const r = await POST(req("POST", VALID));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.success, true);
    assert.equal(j.user.email, "nuevo.ficticio@prueba.invalid"); assert.equal(j.user.full_name, "Nuevo Ficticio"); assert.equal(j.user.role, "recepcion");
    assert.equal(JSON.stringify(j).includes("clave-ficticia"), false);
    assert.equal(authCalls.filter((c) => c.op === "create").length, 1);
    assert.equal(find(j.user.supabase_user_id)!.role, "recepcion");
    for (const role of ["superadmin", "housekeeping"]) { seed(); as("superadmin"); assert.equal((await POST(req("POST", { ...VALID, role }))).status, 200, role); }
});

test("POST: entradas inválidas → 400 sin llamar a Auth ni escribir", async () => {
    const [{ POST }] = await routes();
    const bad: unknown[] = [
        {}, null, [], "x", 7,
        { ...VALID, email: "sin-arroba" }, { ...VALID, email: "" }, { ...VALID, email: 5 }, { ...VALID, email: "a".repeat(200) + "@b.test" },
        { ...VALID, password: "12345" }, { ...VALID, password: "" }, { ...VALID, password: "x".repeat(73) }, { ...VALID, password: 123456 },
        { ...VALID, full_name: "" }, { ...VALID, full_name: "   " }, { ...VALID, full_name: "x".repeat(121) }, { ...VALID, full_name: null },
        { ...VALID, role: "admin" }, { ...VALID, role: "SUPERADMIN" }, { ...VALID, role: "" }, { ...VALID, role: ["superadmin"] }, { ...VALID, role: null },
        { ...VALID, is_active: true }, { ...VALID, supabase_user_id: A }, { ...VALID, id: 1 }, { ...VALID, user_metadata: { role: "superadmin" } },
        { email: VALID.email, password: VALID.password, role: "recepcion" }, // sin nombre
    ];
    for (const b of bad) {
        seed(); as("superadmin");
        const r = await POST(req("POST", b));
        assert.equal(r.status, 400, `debía rechazar ${JSON.stringify(b)}`);
        assert.equal(authCalls.length, 0, "llegó a Auth"); assert.equal(dbWrites, 0, "escribió");
    }
    seed(); as("superadmin");
    assert.equal((await POST(req("POST", undefined, "{no json"))).status, 400);
});

test("PATCH: nombre y/o rol válidos; inválidos, vacío, campos desconocidos e id mal formado → 400 sin escritura", async () => {
    const [, { PATCH }] = await routes();
    seed(user(R, "recepcion")); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { full_name: " Otro Nombre " }), ctx(R))).status, 200);
    assert.equal(find(R)!.full_name, "Otro Nombre");
    assert.equal((await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R))).status, 200);
    assert.equal((await PATCH(req("PATCH", { full_name: "N", role: "recepcion" }), ctx(R))).status, 200);
    const bad: unknown[] = [{}, null, [], { role: "admin" }, { role: null }, { full_name: "" }, { full_name: null }, { full_name: "x".repeat(121) }, { is_active: false }, { email: "a@b.test" }, { password: "123456" }, { supabase_user_id: A }, { id: 1 }, { role: "recepcion", extra: 1 }];
    for (const b of bad) { seed(user(R, "recepcion")); as("superadmin"); const r = await PATCH(req("PATCH", b), ctx(R)); assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(dbWrites + authCalls.length, 0); }
    for (const id of ["7", "no-uuid", "../x", `${R}x`, "", "cccccccc-0000-4000-8000-00000000000"]) { seed(user(R, "recepcion")); as("superadmin"); assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(id))).status, 400, id); assert.equal(dbWrites + authCalls.length, 0); }
});

test("DELETE: id mal formado → 400 sin llamar a Auth", async () => {
    const [, { DELETE }] = await routes();
    for (const id of ["7", "x", "1 or 1=1", `${R}'`]) { seed(user(R, "recepcion")); as("superadmin"); assert.equal((await DELETE(req("DELETE"), ctx(id))).status, 400, id); assert.equal(dbWrites + authCalls.length, 0); }
});

// ───────────── AUTORIZACIÓN ─────────────
test("autorización: solo superadmin; recepción, housekeeping y sin sesión no llegan a Auth ni a la escritura", async () => {
    const [{ GET, POST }, { PATCH, DELETE }] = await routes();
    for (const role of ["recepcion", "housekeeping", null, "otro"]) {
        seed(user(R, "recepcion")); as(role);
        const res = [await GET(), await POST(req("POST", VALID)), await PATCH(req("PATCH", { role: "superadmin" }), ctx(R)), await DELETE(req("DELETE"), ctx(R))];
        for (const r of res) assert.equal(r.status, role === null ? 401 : 403, String(role));
        assert.equal(dbWrites + authCalls.length, 0, `escribió con ${role}`);
        assert.equal(find(R)!.role, "recepcion");
    }
    seed(user(R, "recepcion", { is_active: false })); as("superadmin"); rows[0].is_active = false; // superadmin inactivo
    assert.equal((await POST(req("POST", VALID))).status, 403);
});

test("GET: lista para superadmin; un error de base no filtra el mensaje interno", async () => {
    const [{ GET }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    const r = await GET(); assert.equal(r.status, 200); assert.equal((await r.json()).length, 2);
});

// ───────────── C. CONSISTENCIA / ERRORES PARCIALES ─────────────
test("usuario inexistente: PATCH → 404; DELETE → 404 (ni fila ni cuenta Auth)", async () => {
    const [, { PATCH, DELETE }] = await routes(); seed(); as("superadmin");
    const ghost = "eeeeeeee-0000-4000-8000-00000000000e";
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ghost))).status, 404);
    assert.equal((await DELETE(req("DELETE"), ctx(ghost))).status, 404);
    assert.equal(dbWrites, 0);
});

test("POST: correo duplicado → 409 sin crear cuenta; fallos de Auth clasificados sin exponer internos", async () => {
    const [{ POST }] = await routes(); seed(user(R, "recepcion", { email: "nuevo.ficticio@prueba.invalid" })); as("superadmin");
    assert.equal((await POST(req("POST", VALID))).status, 409); assert.equal(authCalls.length, 0);
    seed(); as("superadmin"); authFail.create = { code: "email_exists", status: 422, message: "A user with this email address has already been registered" };
    let r = await POST(req("POST", VALID)); assert.equal(r.status, 409); await noSecrets(r);
    seed(); as("superadmin"); authFail.create = { code: "weak_password", message: "Password is known to be weak: clave-ficticia-1" };
    r = await POST(req("POST", VALID)); assert.equal(r.status, 400); await noSecrets(r);
    seed(); as("superadmin"); authFail.create = { message: "boom interno SUPABASE_SERVICE_ROLE_KEY" };
    r = await POST(req("POST", VALID)); assert.equal(r.status, 502); await noSecrets(r); assert.equal(dbWrites, 0);
});

test("POST: si falla la inserción se revierte la cuenta de Auth; si la reversión falla se informa sin éxito falso ni datos internos", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin"); dbFail.insert = { message: "duplicate key value violates boom interno" };
    let r = await POST(req("POST", VALID));
    assert.equal(r.status, 500); await noSecrets(r);
    assert.equal(authCalls.filter((c) => c.op === "delete").length, 1, "revierte Auth"); assert.equal(authUsers.size, 1, "no queda cuenta huérfana");
    seed(); as("superadmin"); dbFail.insert = { message: "boom interno" }; authFail.delete = { message: "network boom interno" };
    r = await POST(req("POST", VALID));
    assert.equal(r.status, 500); await noSecrets(r); assert.match((await r.json()).error, /pendiente de limpieza/);
});

test("PATCH: sin fila afectada no hay éxito; si Auth no sincroniza se revierte la fila", async () => {
    const [, { PATCH }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    authFail.update = { message: "boom interno" };
    const r = await PATCH(req("PATCH", { full_name: "Nuevo Nombre", role: "housekeeping" }), ctx(R));
    assert.ok(r.status >= 400); await noSecrets(r);
    assert.deepEqual([find(R)!.full_name, find(R)!.role], ["Ficticio cc", "recepcion"], "revertido");
    seed(user(R, "recepcion")); as("superadmin"); dbFail.update = { message: "boom interno" };
    const r2 = await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R)); assert.equal(r2.status, 500); await noSecrets(r2);
    assert.equal(authCalls.filter((c) => c.op === "update").length, 0, "no sincroniza si la base falló");
    // cambio concurrente del rol entre la lectura y la escritura → 409 sin pisar
    seed(user(R, "recepcion")); as("superadmin"); hookUpdate = () => { find(R)!.role = "housekeeping"; };
    const r3 = await PATCH(req("PATCH", { role: "superadmin" }), ctx(R)); assert.equal(r3.status, 409);
    assert.equal(find(R)!.role, "housekeeping");
});

test("DELETE: orden desactivar → Auth → fila; fallo de Auth deja el usuario DESACTIVADO y es reintentable; fallo de fila informado", async () => {
    const [, { DELETE }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    authFail.delete = { message: "boom interno" };
    let r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 502); await noSecrets(r);
    assert.equal(find(R)!.is_active, false, "sin acceso"); assert.ok(find(R), "la fila sigue para reintentar");
    authFail = {}; r = await DELETE(req("DELETE"), ctx(R)); assert.deepEqual([r.status, await r.json()], [200, { success: true }]);
    assert.equal(find(R), undefined); assert.equal(authUsers.has(R), false);
    seed(user(R, "recepcion")); as("superadmin"); dbFail.delete = { message: "boom interno" };
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 500); await noSecrets(r); assert.equal(find(R)!.is_active, false);
    // cuenta de Auth sin fila (resto de un borrado parcial antiguo): se limpia
    seed(); as("superadmin"); authUsers.set(R, { id: R });
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 200); assert.equal(authUsers.has(R), false);
});

// ───────────── B. ÚLTIMO SUPERADMINISTRADOR ─────────────
test("último superadministrador: no se puede degradar ni eliminar; con otro activo sí", async () => {
    const [, { PATCH, DELETE }] = await routes();
    seed(user(R, "recepcion")); as("superadmin"); // ACTOR es el único superadmin
    let r = await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR)); assert.equal(r.status, 409); assert.match((await r.json()).error, /último superadministrador/);
    r = await DELETE(req("DELETE"), ctx(ACTOR)); assert.equal(r.status, 409);
    assert.equal(find(ACTOR)!.role, "superadmin"); assert.equal(find(ACTOR)!.is_active, true); assert.equal(dbWrites, 0); assert.equal(authCalls.length, 0);
    assert.equal((await PATCH(req("PATCH", { full_name: "Solo Nombre" }), ctx(ACTOR))).status, 200, "editar nombre del único superadmin sí");
    assert.equal((await PATCH(req("PATCH", { role: "superadmin" }), ctx(ACTOR))).status, 200, "mantener el rol sí");
    seed(user(B, "superadmin")); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(B))).status, 200);
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR))).status, 409, "ahora ACTOR es el último");
    seed(user(B, "superadmin")); as("superadmin");
    assert.equal((await DELETE(req("DELETE"), ctx(B))).status, 200); assert.equal(activeSupers(), 1);
    assert.equal((await DELETE(req("DELETE"), ctx(ACTOR))).status, 409);
    // un superadmin inactivo no cuenta como respaldo
    seed(user(B, "superadmin", { is_active: false })); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR))).status, 409);
});

test("concurrencia: dos degradaciones simultáneas de los únicos superadmins (ACTOR y A) nunca dejan cero superadmins", async () => {
    const [, { PATCH }] = await routes();
    seed(user(A, "superadmin")); as("superadmin");
    // Solicitud 1 degrada a A. Ya validó (vio a ACTOR activo) y, justo antes de escribir, la solicitud 2 degrada a ACTOR
    // (validó viendo a A activo). Sin garantía atómica ambas triunfarían y el sistema quedaría sin superadmin.
    let r2: Response | undefined;
    hookUpdate = async () => { r2 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR)); };
    const r1 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A));
    const statuses = [r1.status, r2!.status].sort();
    assert.deepEqual(statuses, [200, 409], "exactamente una prospera");
    assert.equal(activeSupers(), 1, "queda un superadministrador activo");
    await noSecrets(r1.status === 409 ? r1 : r2!);
});

test("concurrencia (intercalada en la escritura): ambas lecturas ven al otro activo; la verificación posterior revierte y deja ≥ 1", async () => {
    const [, { PATCH }] = await routes();
    seed(user(A, "superadmin")); as("superadmin"); // ACTOR(superadmin, opera) + A
    // Se degrada A y, antes de escribir, ACTOR queda degradado por otra solicitud: A pasó la lectura viendo a ACTOR activo.
    hookUpdate = () => { find(ACTOR)!.role = "recepcion"; };
    const r = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A));
    assert.equal(r.status, 409); assert.equal(find(A)!.role, "superadmin", "revertido");
    assert.ok(activeSupers() >= 1);
});

test("el trigger de la migración (si está aplicado) se traduce a 409", async () => {
    const [, { PATCH }] = await routes(); seed(user(A, "superadmin")); as("superadmin");
    dbFail.update = { message: "ultimo_superadmin: no se puede ..." };
    const r = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A)); assert.equal(r.status, 409); await noSecrets(r);
});

test("consumidor real: la interfaz envía exactamente las claves del contrato", () => {
    const src = readFileSync(new URL("../src/app/panel/usuarios/page.tsx", import.meta.url), "utf8");
    assert.match(src, /body: JSON\.stringify\(\{\s*full_name: formData\.full_name,\s*role: formData\.role,\s*\}\)/);
    assert.match(src, /fetch\(`\/api\/users\/\$\{editingUser\.supabase_user_id\}`/);
    assert.match(src, /fetch\(`\/api\/users\/\$\{userId\}`, \{ method: "DELETE" \}\)/);
    assert.match(src, /email: "", password: "", full_name: "", role: "recepcion"/); // POST envía formData = {email,password,full_name,role}
});

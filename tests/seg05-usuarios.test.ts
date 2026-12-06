// SEG-05 / H-06 — administración de usuarios: validación estricta, autorización, último superadministrador,
// AISLAMIENTO ENTRE APLICACIONES (Auth compartido), errores parciales y concurrencia. Rutas reales; fronteras (cookies,
// Auth de sesión, base y API admin de Auth) simuladas con una base CON ESTADO que aplica filtros, LIKE, claves foráneas y
// el trigger «último superadmin» de la migración. Datos ficticios. La API admin de Auth SOLO permite createUser: cualquier
// otra operación (deleteUser, updateUserById…) lanza «PROHIBIDO», así que una regresión que la use hace fallar la prueba.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Row = Record<string, any>;
const A = "aaaaaaaa-0000-4000-8000-00000000000a", B = "bbbbbbbb-0000-4000-8000-00000000000b", R = "cccccccc-0000-4000-8000-00000000000c", ACTOR = "11111111-aaaa-4bbb-8ccc-222222222222";
// Identidades de Auth ficticias: exclusivo del hostal, exclusivo de otra app, compartido, y sin membresía en el hostal
const ID_HOSTAL = "90000000-0000-4000-8000-000000000001", ID_OTRA = "90000000-0000-4000-8000-000000000002", ID_COMPARTIDO = "90000000-0000-4000-8000-000000000003", ID_SIN = "90000000-0000-4000-8000-000000000004";
const state = { sessionUser: ACTOR as string | null };
let rows: Row[] = [];
let nextId = 100;
let identities: Map<string, Row> = new Map();   // auth.users (global, compartido)
let otherApp: Map<string, Row> = new Map();     // membresías de OTRA aplicación (no deben cambiar nunca)
let authCalls: Array<{ op: string; arg?: any }> = [];
let authFail: Record<string, any> = {};
let dbFail: Record<string, any> = {};
let fkRefs: Set<string> = new Set();            // supabase_user_id referenciados por otra tabla (FK)
let triggerOn = true;                           // emula el trigger de la migración
let insertLost = false;                         // el INSERT se confirma pero la respuesta se pierde
let verifyFails = false;                        // la lectura de verificación posterior al INSERT falla
let insertDone = false;
let hook: (() => Promise<void> | void) | null = null; // antes del siguiente UPDATE/DELETE de hostal_users
let hookUpdate: (() => Promise<void> | void) | null = null; // antes del siguiente UPDATE (p. ej. la desactivación tras un error de FK)
let dbWrites = 0;
let errors: string[] = [];

const user = (id: string, role: string, extra: Row = {}): Row => ({ id: nextId++, supabase_user_id: id, email: `${role}.${id.slice(0, 2)}@prueba.invalid`, full_name: `Ficticio ${id.slice(0, 2)}`, role, is_active: true, created_at: "2026-12-01T00:00:00Z", ...extra });
const ident = (id: string, email: string, meta: Row = {}): Row => ({ id, email, user_metadata: meta, app_metadata: { providers: ["email"] }, banned_until: null, encrypted_password: `hash-${id}` });
const seed = (...more: Row[]) => {
    rows = [user(ACTOR, "superadmin"), ...more];
    identities = new Map(rows.map((r) => [r.supabase_user_id, ident(r.supabase_user_id, r.email, { app: "ambas" })]));
    otherApp = new Map(); authCalls = []; authFail = {}; dbFail = {}; fkRefs = new Set(); triggerOn = true; insertLost = false; verifyFails = false; insertDone = false; hook = null; hookUpdate = null; dbWrites = 0; errors = [];
};
const as = (role: string | null) => { if (!role) { state.sessionUser = null; return; } state.sessionUser = ACTOR; rows.find((r) => r.supabase_user_id === ACTOR)!.role = role; };
const find = (id: string) => rows.find((r) => r.supabase_user_id === id);
const activeSupers = () => rows.filter((r) => r.role === "superadmin" && r.is_active).length;
const snapIdentities = () => JSON.stringify([...identities.entries()].sort(([a], [b]) => a.localeCompare(b)));
const snapOther = () => JSON.stringify([...otherApp.entries()]);
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const likeToRe = (p: string) => { let out = ""; for (let i = 0; i < p.length; i++) { const c = p[i]; if (c === "\\" && i + 1 < p.length) { out += esc(p[++i]); } else if (c === "%") out += ".*"; else if (c === "_") out += "."; else out += esc(c); } return new RegExp("^" + out + "$", "i"); };

function builder(table: string): any {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "update" | "insert" | "delete" = "select"; let payload: any; let lim = Infinity;
    const b: any = {};
    b.select = () => b;
    b.order = () => b; b.limit = (n: number) => { lim = n; return b; };
    b.eq = (c: string, v: any) => { filters.push((r) => r[c] === v); return b; };
    b.is = (c: string, v: null) => { filters.push((r) => (r[c] ?? null) === v); return b; };
    b.neq = (c: string, v: any) => { filters.push((r) => r[c] != null && r[c] !== v); return b; };
    b.ilike = (c: string, v: string) => { const re = likeToRe(v); filters.push((r) => re.test(String(r[c] ?? ""))); return b; };
    b.update = (p: Row) => { op = "update"; payload = p; return b; };
    b.insert = (p: Row) => { op = "insert"; payload = p; return b; };
    b.delete = () => { op = "delete"; return b; };
    const leaves = (r: Row, nv: Row | null) => r.role === "superadmin" && r.is_active && (nv === null || (nv.role !== undefined && nv.role !== "superadmin") || nv.is_active === false);
    const run = async () => {
        if (table !== "hostal_users") return { data: [], error: null };
        if (op === "select" && verifyFails && insertDone) return { data: null, error: { message: "boom" } };
        if (op !== "select" && dbFail[op]) return { data: null, error: dbFail[op] };
        if (op === "update" || op === "delete") { if (hook) { const h = hook; hook = null; await h(); } else if (hookUpdate && op === "update") { const h = hookUpdate; hookUpdate = null; await h(); } }
        const m = rows.filter((r) => filters.every((f) => f(r)));
        if (op === "update" || op === "delete") {
            if (triggerOn) {
                // el trigger se evalúa fila por fila (cada fila ve las anteriores ya aplicadas) y la sentencia es atómica
                const snapshot = rows.map((r) => ({ ...r })); const saved = rows;
                for (const r of m) {
                    if (leaves(r, op === "delete" ? null : payload)) {
                        const others = rows.filter((x) => x !== r && x.role === "superadmin" && x.is_active && x.id !== r.id);
                        if (others.length === 0) { rows = saved; rows.forEach((x, i) => { delete x.__gone; Object.assign(x, snapshot[i]); }); return { data: null, error: { code: "P0001", message: "ultimo_superadmin: no se puede eliminar, desactivar ni degradar al último superadministrador activo" } }; }
                    }
                    if (op === "update") Object.assign(r, payload); else r.__gone = true;
                    if (op === "delete") rows = rows.filter((x) => !x.__gone);
                }
            } else if (op === "delete" && m.some((r) => fkRefs.has(r.supabase_user_id))) {
                return { data: null, error: { code: "23503", message: 'update or delete on table "hostal_users" violates foreign key constraint' } };
            } else if (op === "update") m.forEach((r) => Object.assign(r, payload)); else rows = rows.filter((r) => !m.includes(r));
            if (triggerOn && op === "delete" && m.some((r) => fkRefs.has(r.supabase_user_id))) { /* FK con trigger: se resuelve abajo */ }
            dbWrites++;
            return { data: m.map((r) => ({ ...r })), error: null };
        }
        if (op === "insert") {
            dbWrites++; insertDone = true; const n = { id: nextId++, is_active: true, created_at: "2026-12-05T00:00:00Z", ...payload }; rows.push(n);
            if (insertLost) return { data: null, error: { message: "fetch failed (respuesta perdida)" } };
            return { data: [{ ...n }], error: null };
        }
        return { data: m.slice(0, lim).map((r) => ({ ...r })), error: null };
    };
    const one = async () => { const r: any = await run(); return r.error ? { data: null, error: r.error } : { data: r.data[0] ?? null, error: null }; };
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => run().then(res, rej);
    return b;
}
const FORBIDDEN = (name: string) => async () => { authCalls.push({ op: name }); throw new Error(`PROHIBIDO: auth.admin.${name} no debe usarse desde los endpoints del hostal`); };
const admin = {
    createUser: async (a: any) => {
        authCalls.push({ op: "create", arg: a });
        if (authFail.create) return { data: { user: null }, error: authFail.create };
        if ([...identities.values()].some((i) => String(i.email).toLowerCase() === String(a.email).toLowerCase())) return { data: { user: null }, error: { code: "email_exists", status: 422, message: "A user with this email address has already been registered" } };
        const id = `dddddddd-0000-4000-8000-${String(identities.size).padStart(12, "0")}`; identities.set(id, ident(id, a.email, a.user_metadata)); return { data: { user: { id } }, error: null };
    },
    deleteUser: FORBIDDEN("deleteUser"), updateUserById: FORBIDDEN("updateUserById"), listUsers: FORBIDDEN("listUsers"), getUserById: FORBIDDEN("getUserById"),
    generateLink: FORBIDDEN("generateLink"), inviteUserByEmail: FORBIDDEN("inviteUserByEmail"), signOut: FORBIDDEN("signOut"),
};
const client = { from: (t: string) => builder(t), auth: { admin } };

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.sessionUser ? { id: state.sessionUser } : null }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => client } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: client } });
    console.error = (...a: any[]) => { errors.push(a.map(String).join(" ")); };
});

const routes = () => Promise.all([import(new URL("../src/app/api/users/route.ts", import.meta.url).href), import(new URL("../src/app/api/users/[id]/route.ts", import.meta.url).href)]);
const req = (method: string, body?: unknown, raw?: string) => new Request("http://x/api/users", { method, headers: { "Content-Type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const VALID = { email: "Nuevo.Ficticio@Prueba.Invalid", password: "clave-ficticia-1", full_name: "  Nuevo Ficticio ", role: "recepcion" };
const noSecrets = async (r: Response) => { const t = JSON.stringify(await r.clone().json()); assert.equal(/clave-ficticia|boom interno|SUPABASE|stack|duplicate key|violates|hash-/i.test(t), false, `filtra datos internos: ${t}`); };

// ───────────── A. VALIDACIÓN ─────────────
test("POST: entrada válida crea la identidad + la fila (correo normalizado, nombre recortado, SIN contraseña en la respuesta)", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin");
    const r = await POST(req("POST", VALID));
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.success, true);
    assert.equal(j.user.email, "nuevo.ficticio@prueba.invalid"); assert.equal(j.user.full_name, "Nuevo Ficticio"); assert.equal(j.user.role, "recepcion");
    assert.equal(JSON.stringify(j).includes("clave-ficticia"), false);
    assert.deepEqual(authCalls.map((c) => c.op), ["create"], "la única operación de Auth es crear la identidad nueva");
    assert.deepEqual(authCalls[0].arg.user_metadata, { full_name: "Nuevo Ficticio" }, "sin rol en los metadatos globales de Auth");
    for (const role of ["superadmin", "housekeeping"]) { seed(); as("superadmin"); assert.equal((await POST(req("POST", { ...VALID, role }))).status, 200, role); }
});

test("POST: entradas inválidas → 400 sin llamar a Auth ni escribir", async () => {
    const [{ POST }] = await routes();
    const bad: unknown[] = [
        {}, null, [], "x", 7,
        { ...VALID, email: "sin-arroba" }, { ...VALID, email: "" }, { ...VALID, email: 5 }, { ...VALID, email: "a".repeat(200) + "@b.test" },
        { ...VALID, password: "12345" }, { ...VALID, password: "" }, { ...VALID, password: 123456 }, { ...VALID, password: "x".repeat(73) },
        { ...VALID, full_name: "" }, { ...VALID, full_name: "   " }, { ...VALID, full_name: "x".repeat(121) }, { ...VALID, full_name: null },
        { ...VALID, role: "admin" }, { ...VALID, role: "SUPERADMIN" }, { ...VALID, role: "" }, { ...VALID, role: ["superadmin"] }, { ...VALID, role: null },
        { ...VALID, is_active: true }, { ...VALID, supabase_user_id: A }, { ...VALID, id: 1 }, { ...VALID, user_metadata: { role: "superadmin" } },
        { email: VALID.email, password: VALID.password, role: "recepcion" },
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

test("contraseña: máximo 72 BYTES UTF-8 (ASCII, tildes, Unicode, emojis), mínimo 6, sin recortes ni truncamientos", async () => {
    const [{ POST }] = await routes();
    const mk = (unit: string, n: number) => unit.repeat(n);
    const cases: Array<[string, string, boolean]> = [
        ["ASCII 72", mk("a", 72), true], ["ASCII 73", mk("a", 73), false],
        ["tilde (2 B) 36 = 72 B", mk("é", 36), true], ["tilde 37 = 74 B", mk("é", 37), false],
        ["euro (3 B) 24 = 72 B", mk("€", 24), true], ["euro 25 = 75 B", mk("€", 25), false],
        ["emoji (4 B) 18 = 72 B", mk("😀", 18), true], ["emoji 19 = 76 B", mk("😀", 19), false],
        ["ASCII 70 + tilde = 72 B", mk("a", 70) + "é", true], ["ASCII 71 + tilde = 73 B", mk("a", 71) + "é", false],
        ["ASCII 68 + emoji = 72 B", mk("a", 68) + "😀", true], ["ASCII 69 + emoji = 73 B", mk("a", 69) + "😀", false],
        ["72 caracteres pero > 72 B (tildes)", mk("é", 72), false], ["Unicode CJK 24 caracteres = 72 B", mk("漢", 24), true],
        ["mínimo 6", "abcdef", true], ["5 caracteres", "abcde", false],
    ];
    for (const [name, pwd, ok] of cases) {
        seed(); as("superadmin");
        const r = await POST(req("POST", { ...VALID, password: pwd }));
        assert.equal(r.status, ok ? 200 : 400, name);
        if (ok) assert.equal(authCalls[0].arg.password, pwd, `${name}: la contraseña viaja íntegra, sin recortar ni truncar`);
        else { assert.equal(authCalls.length, 0, name); assert.match((await r.json()).error, /contraseña/i); }
    }
    seed(); as("superadmin");
    assert.equal((await POST(req("POST", { ...VALID, password: "  abcdef  " }))).status, 200);
    assert.equal(authCalls[0].arg.password, "  abcdef  ", "los espacios no se recortan");
});

test("PATCH: nombre y/o rol válidos; inválidos, vacío, campos desconocidos e id mal formado → 400 sin escritura", async () => {
    const [, { PATCH }] = await routes();
    seed(user(R, "recepcion")); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { full_name: " Otro Nombre " }), ctx(R))).status, 200);
    assert.equal(find(R)!.full_name, "Otro Nombre");
    assert.equal((await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R))).status, 200);
    assert.equal((await PATCH(req("PATCH", { full_name: "N", role: "recepcion" }), ctx(R))).status, 200);
    assert.equal(authCalls.length, 0, "PATCH no llama a Auth");
    const bad: unknown[] = [{}, null, [], { role: "admin" }, { role: null }, { full_name: "" }, { full_name: null }, { full_name: "x".repeat(121) }, { is_active: false }, { email: "a@b.test" }, { password: "123456" }, { supabase_user_id: A }, { id: 1 }, { role: "recepcion", extra: 1 }];
    for (const b of bad) { seed(user(R, "recepcion")); as("superadmin"); const r = await PATCH(req("PATCH", b), ctx(R)); assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(dbWrites + authCalls.length, 0); }
    for (const id of ["7", "no-uuid", "../x", `${R}x`, "", "cccccccc-0000-4000-8000-00000000000"]) { seed(user(R, "recepcion")); as("superadmin"); assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(id))).status, 400, id); assert.equal(dbWrites + authCalls.length, 0); }
});

test("DELETE: id mal formado → 400 sin escritura", async () => {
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
    seed(user(R, "recepcion")); as("superadmin"); rows[0].is_active = false;
    assert.equal((await POST(req("POST", VALID))).status, 403);
});

test("GET: lista para superadmin", async () => {
    const [{ GET }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    const r = await GET(); assert.equal(r.status, 200); assert.equal((await r.json()).length, 2);
});

// ───────────── AISLAMIENTO ENTRE APLICACIONES (Auth compartido) ─────────────
function aislamiento() {
    seed(
        user(ID_HOSTAL, "recepcion", { email: "hostal.solo@prueba.invalid" }),
        user(ID_COMPARTIDO, "housekeeping", { email: "compartido@prueba.invalid" }),
    );
    identities.set(ID_OTRA, ident(ID_OTRA, "otra.solo@prueba.invalid", { app: "otra" }));
    identities.set(ID_SIN, ident(ID_SIN, "sin.hostal@prueba.invalid", {}));
    identities.set(ID_HOSTAL, ident(ID_HOSTAL, "hostal.solo@prueba.invalid", { app: "hostal" }));
    identities.set(ID_COMPARTIDO, ident(ID_COMPARTIDO, "compartido@prueba.invalid", { app: "ambas" }));
    otherApp.set(ID_OTRA, { app: "otra", role: "admin" }); otherApp.set(ID_COMPARTIDO, { app: "otra", role: "editor" });
}

test("aislamiento: retirar el acceso al hostal conserva la identidad global y la membresía de otras aplicaciones", async () => {
    const [, { DELETE }] = await routes();
    aislamiento(); as("superadmin");
    const before = snapIdentities(), beforeOther = snapOther();
    let r = await DELETE(req("DELETE"), ctx(ID_COMPARTIDO));
    assert.equal(r.status, 200); const j = await r.json(); assert.equal(j.success, true); assert.equal(j.mode, "removed");
    assert.equal(find(ID_COMPARTIDO), undefined, "sin acceso al hostal");
    assert.equal(snapIdentities(), before, "identidades de Auth intactas (byte a byte)");
    assert.equal(snapOther(), beforeOther, "membresías de otras aplicaciones intactas");
    assert.equal(authCalls.length, 0, "cero llamadas administrativas a Auth");
    r = await DELETE(req("DELETE"), ctx(ID_HOSTAL)); assert.equal(r.status, 200);
    assert.equal(snapIdentities(), before); assert.equal(authCalls.length, 0);
    assert.equal(identities.has(ID_HOSTAL), true, "la identidad queda (sin membresía); su limpieza es un procedimiento administrativo aparte");
    for (const id of [ID_OTRA, ID_SIN]) {
        r = await DELETE(req("DELETE"), ctx(id)); assert.equal(r.status, 404, id);
        assert.equal(snapIdentities(), before, `${id}: identidad intacta`); assert.equal(snapOther(), beforeOther);
    }
    assert.equal(authCalls.length, 0, "ni una operación de Auth en todo el recorrido");
});

test("aislamiento: PATCH solo toca la fila del hostal; nunca metadatos ni credenciales globales; sin fila → 404 sin tocar nada", async () => {
    const [, { PATCH }] = await routes();
    aislamiento(); as("superadmin");
    const before = snapIdentities(), beforeOther = snapOther();
    let r = await PATCH(req("PATCH", { full_name: "Nombre Nuevo", role: "recepcion" }), ctx(ID_COMPARTIDO));
    assert.equal(r.status, 200); assert.equal(find(ID_COMPARTIDO)!.role, "recepcion");
    assert.equal(snapIdentities(), before, "metadatos globales intactos (otra app depende de ellos)"); assert.equal(snapOther(), beforeOther);
    for (const id of [ID_OTRA, ID_SIN]) { r = await PATCH(req("PATCH", { role: "superadmin" }), ctx(id)); assert.equal(r.status, 404); }
    assert.equal(snapIdentities(), before); assert.equal(authCalls.length, 0);
    assert.equal(rows.some((x) => x.supabase_user_id === ID_OTRA || x.supabase_user_id === ID_SIN), false, "no se crearon filas para identidades ajenas");
});

test("aislamiento: crear usuario con un correo que ya es una identidad global (otra app / compartida / sin membresía) → 409 sin vincular ni modificar", async () => {
    const [{ POST }] = await routes();
    for (const email of ["otra.solo@prueba.invalid", "SIN.HOSTAL@prueba.invalid", "hostal.solo@prueba.invalid", "compartido@prueba.invalid"]) {
        aislamiento(); as("superadmin");
        const before = snapIdentities(), beforeOther = snapOther(), rowsBefore = rows.length;
        const r = await POST(req("POST", { ...VALID, email, password: "otra-clave-zz" }));
        assert.equal(r.status, 409, email);
        assert.equal(snapIdentities(), before, `${email}: credenciales/metadatos de la identidad existente intactos`);
        assert.equal(snapOther(), beforeOther); assert.equal(rows.length, rowsBefore, "no se vinculó ni creó fila en el hostal");
        assert.ok(authCalls.every((c) => c.op === "create"), "solo se intentó crear; nada más");
        await noSecrets(r);
    }
    aislamiento(); as("superadmin");
    const r = await POST(req("POST", { ...VALID, email: "otra.solo@prueba.invalid" }));
    assert.match((await r.json()).error, /cuenta de acceso global[\s\S]*otra aplicación[\s\S]*procedimiento administrativo/);
});

test("aislamiento (regresión de código): los endpoints del hostal solo usan auth.admin.createUser; la migración no toca auth/storage", () => {
    const dir = fileURLToPath(new URL("../src/app/api/users", import.meta.url));
    const files: string[] = []; const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } }; walk(dir);
    assert.ok(files.length >= 2);
    for (const f of files) {
        const s = readFileSync(f, "utf8");
        const ops = [...s.matchAll(/auth\.admin\.(\w+)/g)].map((m) => m[1]);
        assert.deepEqual(ops.filter((o) => o !== "createUser"), [], `${f}: operaciones administrativas de Auth no permitidas`);
        assert.equal(/deleteUser\(|updateUserById|signOut|banned_until|ban_duration|app_metadata|from\("auth\.users"\)/.test(s.replace(/\/\/.*$/gm, "")), false, `${f}: toca la identidad global`);
        assert.equal(/revert\b/.test(s.replace(/\/\/.*$/gm, "")), false, `${f}: reversiones incondicionales`);
    }
    const sql = readFileSync(new URL("../supabase/migrations/20261205120000_seg05_h06_proteger_ultimo_superadmin.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
    assert.equal(/\bauth\.|storage\./i.test(sql), false, "la migración no referencia auth ni storage");
    assert.equal((sql.match(/create (or replace )?(trigger|function)/gi) || []).length, 4);
    const triggers = sql.match(/create trigger[^;]*;/gi) || [];
    assert.equal(triggers.length, 2); for (const t of triggers) assert.match(t, /on public\.hostal_users\b/);
});

// ───────────── DELETE: membresía, FK, concurrencia ─────────────
test("usuario inexistente: PATCH y DELETE → 404 sin operaciones (ni de Auth ni de base)", async () => {
    const [, { PATCH, DELETE }] = await routes(); seed(); as("superadmin");
    const ghost = "eeeeeeee-0000-4000-8000-00000000000e";
    identities.set(ghost, ident(ghost, "fantasma@prueba.invalid")); const before = snapIdentities();
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ghost))).status, 404);
    assert.equal((await DELETE(req("DELETE"), ctx(ghost))).status, 404);
    assert.equal(dbWrites, 0); assert.equal(authCalls.length, 0); assert.equal(snapIdentities(), before);
});

test("DELETE: si la fila está referenciada (FK) se CONSERVA desactivada; contrato de éxito explícito; sin Auth", async () => {
    const [, { DELETE }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    triggerOn = false; fkRefs.add(R); const before = snapIdentities();
    const r = await DELETE(req("DELETE"), ctx(R)); const j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.success, true); assert.equal(j.mode, "deactivated"); assert.match(j.message, /desactivado/);
    assert.equal(find(R)!.is_active, false); assert.equal(snapIdentities(), before); assert.equal(authCalls.length, 0);
    state.sessionUser = R; assert.equal((await DELETE(req("DELETE"), ctx(ACTOR))).status, 403, "un usuario inactivo ya no opera (H-03)");
});

test("DELETE: error de base distinto de FK → 500 genérico (sin datos internos); retirada ya hecha por otra solicitud → 404", async () => {
    const [, { DELETE }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    dbFail.delete = { message: "boom interno SUPABASE" }; let r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 500); await noSecrets(r); assert.ok(find(R));
    seed(user(R, "recepcion")); as("superadmin");
    hook = () => { rows = rows.filter((x) => x.supabase_user_id !== R); };
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 404, "ya retirada");
});

// ───────────── PATCH/PATCH, PATCH/DELETE intercalados ─────────────
test("PATCH/PATCH intercalados sobre el mismo usuario: un cambio válido posterior no se pisa ni se 'restaura' nunca (409)", async () => {
    const [, { PATCH }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    let p2: Response | undefined;
    hook = async () => { p2 = await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R)); };
    const p1 = await PATCH(req("PATCH", { role: "superadmin" }), ctx(R));
    assert.equal(p2!.status, 200); assert.equal(p1.status, 409);
    assert.equal(find(R)!.role, "housekeeping", "prevalece el cambio válido posterior");
    assert.equal(authCalls.length, 0);
    seed(user(R, "recepcion")); as("superadmin"); hook = () => { find(R)!.is_active = false; };
    assert.equal((await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R))).status, 409);
    assert.equal(find(R)!.role, "recepcion");
});

test("PATCH/DELETE intercalados: si la membresía se retira entre la lectura y la escritura, el PATCH no la resucita (409)", async () => {
    const [, { PATCH, DELETE }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    let d: Response | undefined;
    hook = async () => { d = await DELETE(req("DELETE"), ctx(R)); };
    const p = await PATCH(req("PATCH", { full_name: "Nuevo Nombre", role: "housekeeping" }), ctx(R));
    assert.equal(d!.status, 200); assert.equal(p.status, 409); assert.equal(find(R), undefined, "no reaparece");
    seed(user(R, "recepcion")); as("superadmin");
    let d2: Response | undefined; hook = async () => { d2 = await DELETE(req("DELETE"), ctx(R)); };
    const d1 = await DELETE(req("DELETE"), ctx(R));
    assert.deepEqual([d2!.status, d1.status].sort(), [200, 404]);
});

// ───────────── Condiciones optimistas completas (33C) ─────────────
test("PATCH: el nombre modificado también está condicionado; un campo no modificado no genera falsos conflictos", async () => {
    const [, { PATCH }] = await routes(); seed(user(R, "recepcion", { full_name: "Original" })); as("superadmin");
    let p2: Response | undefined;
    hook = async () => { p2 = await PATCH(req("PATCH", { full_name: "Cambio B" }), ctx(R)); };
    const p1 = await PATCH(req("PATCH", { full_name: "Cambio A" }), ctx(R));
    assert.equal(p2!.status, 200); assert.equal(p1.status, 409);
    assert.equal(find(R)!.full_name, "Cambio B", "el nombre posterior no se pisa");
    // solo rol: un cambio concurrente del nombre (campo no modificado por esta solicitud) no lo sobrescribe ni lo bloquea
    seed(user(R, "recepcion", { full_name: "Original" })); as("superadmin");
    hook = () => { find(R)!.full_name = "Nombre concurrente"; };
    const p3 = await PATCH(req("PATCH", { role: "housekeeping" }), ctx(R));
    assert.equal(p3.status, 200); assert.equal(find(R)!.role, "housekeeping"); assert.equal(find(R)!.full_name, "Nombre concurrente");
    assert.equal(authCalls.length, 0);
});

test("DELETE: si la membresía leída cambió (rol/estado) o fue reemplazada por otra fila, 409 sin eliminar ni sobrescribir", async () => {
    const [, { DELETE }] = await routes(); seed(user(R, "recepcion")); as("superadmin");
    hook = () => { find(R)!.role = "housekeeping"; };
    let r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 409);
    assert.equal(find(R)!.role, "housekeeping", "la modificación posterior se conserva"); await noSecrets(r);
    // la fila fue retirada y se re-creó una membresía NUEVA (otra fila `id`) con el mismo supabase_user_id
    seed(user(R, "recepcion")); as("superadmin");
    hook = () => { rows = rows.filter((x) => x.supabase_user_id !== R); rows.push(user(R, "recepcion", { full_name: "Nueva membresía" })); };
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 409);
    assert.equal(find(R)!.full_name, "Nueva membresía", "la membresía nueva no se elimina");
    // desactivación concurrente previa
    seed(user(R, "recepcion")); as("superadmin");
    hook = () => { find(R)!.is_active = false; };
    assert.equal((await DELETE(req("DELETE"), ctx(R))).status, 409);
    assert.equal(authCalls.length, 0);
});

test("DELETE con FK: la desactivación solo afecta a la membresía leída (409 si cambió o se reemplazó; 404 si ya no existe)", async () => {
    const [, { DELETE }] = await routes();
    // rol cambiado entre el borrado fallido (FK) y la desactivación
    seed(user(R, "recepcion")); as("superadmin"); triggerOn = false; fkRefs.add(R);
    hookUpdate = () => { find(R)!.role = "housekeeping"; };
    let r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 409);
    assert.equal(find(R)!.is_active, true, "no se desactivó una membresía modificada"); assert.equal(find(R)!.role, "housekeeping");
    // fila reemplazada por una membresía nueva (otra fila id)
    seed(user(R, "recepcion")); as("superadmin"); triggerOn = false; fkRefs.add(R);
    hookUpdate = () => { const old = find(R)!; rows = rows.filter((x) => x !== old); rows.push(user(R, "recepcion", { full_name: "Nueva" })); };
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 409);
    assert.equal(find(R)!.is_active, true, "la membresía nueva sigue activa");
    // retirada por completo entre tanto
    seed(user(R, "recepcion")); as("superadmin"); triggerOn = false; fkRefs.add(R);
    hookUpdate = () => { rows = rows.filter((x) => x.supabase_user_id !== R); };
    r = await DELETE(req("DELETE"), ctx(R)); assert.equal(r.status, 404);
    assert.equal(authCalls.length, 0);
});

// ───────────── ALTA: duplicados, compensación y resultado incierto ─────────────
test("alta: el guion bajo de un correo válido no actúa como comodín de ILIKE (sin falsos duplicados); el duplicado literal sí se detecta", async () => {
    const [{ POST }] = await routes();
    // Sin escapar, `juan_perez` coincidiría con `juanxperez` (el `_` es «cualquier carácter») y se rechazaría un alta legítima.
    seed(user(R, "recepcion", { email: "juanxperez@prueba.invalid" }), user(A, "recepcion", { email: "ana1b@prueba.invalid" })); as("superadmin");
    for (const e of ["juan_perez@prueba.invalid", "an_1b@prueba.invalid", "a_a1b@prueba.invalid"]) {
        const r = await POST(req("POST", { ...VALID, email: e })); assert.equal(r.status, 200, `falso duplicado con ${e}`);
    }
    for (const e of ["juanxperez@prueba.invalid", "JUANXPEREZ@PRUEBA.INVALID", "juan_perez@prueba.invalid"]) { assert.equal((await POST(req("POST", { ...VALID, email: e }))).status, 409, `duplicado literal ${e}`); }
    const src = readFileSync(new URL("../src/app/api/users/route.ts", import.meta.url), "utf8");
    assert.match(src, /\.ilike\("email", escapeLike\(email\)\)/, "regresión: el correo debe escaparse antes de ILIKE");
});

test("alta: fallo de Auth clasificado (sin datos internos) y sin fila; correo duplicado del panel → 409 sin tocar Auth", async () => {
    const [{ POST }] = await routes(); seed(user(R, "recepcion", { email: "nuevo.ficticio@prueba.invalid" })); as("superadmin");
    assert.equal((await POST(req("POST", VALID))).status, 409); assert.equal(authCalls.length, 0);
    seed(); as("superadmin"); authFail.create = { code: "weak_password", message: "Password is known to be weak: clave-ficticia-1" };
    let r = await POST(req("POST", VALID)); assert.equal(r.status, 400); await noSecrets(r);
    seed(); as("superadmin"); authFail.create = { message: "boom interno SUPABASE_SERVICE_ROLE_KEY" };
    r = await POST(req("POST", VALID)); assert.equal(r.status, 502); await noSecrets(r); assert.equal(dbWrites, 0);
});

test("alta: INSERT definitivamente fallido → NO se borra la identidad (conciliación administrativa), sin éxito falso ni datos internos", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin"); dbFail.insert = { message: "duplicate key value violates boom interno" };
    const before = identities.size;
    const r = await POST(req("POST", VALID));
    assert.equal(r.status, 500); await noSecrets(r); assert.match((await r.json()).error, /pendiente de conciliación/);
    assert.deepEqual(authCalls.map((c) => c.op), ["create"], "no se llamó a deleteUser (la compensación automática no es demostrablemente segura)");
    assert.equal(identities.size, before + 1, "la identidad creada permanece, pendiente de conciliación");
    assert.ok(errors.some((e) => /SEG05-RECONCILE.*fila ausente/.test(e)), "queda registrado para conciliar");
    assert.equal(rows.some((x) => x.email === "nuevo.ficticio@prueba.invalid"), false);
});

test("alta: respuesta perdida tras un INSERT confirmado → se verifica el estado real y se informa éxito (sin borrar nada)", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin"); insertLost = true;
    const r = await POST(req("POST", VALID)); const j = await r.json();
    assert.equal(r.status, 200); assert.equal(j.success, true); assert.equal(j.user.email, "nuevo.ficticio@prueba.invalid");
    assert.deepEqual(authCalls.map((c) => c.op), ["create"]); assert.equal(rows.filter((x) => x.email === "nuevo.ficticio@prueba.invalid").length, 1);
});

test("alta: INSERT fallido y verificación imposible (estado incierto) → error genérico sin borrar la identidad", async () => {
    const [{ POST }] = await routes(); seed(); as("superadmin"); dbFail.insert = { message: "boom interno" }; verifyFails = true; insertDone = false;
    // insertDone se activa solo cuando el INSERT llega a la base; aquí dbFail lo corta, así que se marca para simular «resultado incierto»
    const origInsert = client.from; (client as any).from = (t: string) => { const b = origInsert(t); const ins = b.insert; b.insert = (p: any) => { insertDone = true; return ins(p); }; return b; };
    try {
        const r = await POST(req("POST", VALID)); assert.equal(r.status, 500); await noSecrets(r);
        assert.deepEqual(authCalls.map((c) => c.op), ["create"]); assert.ok(errors.some((e) => /SEG05-RECONCILE.*incierto/.test(e)));
    } finally { (client as any).from = origInsert; }
});

// ───────────── B. ÚLTIMO SUPERADMINISTRADOR ─────────────
test("último superadministrador: mensaje previo de la API y trigger como garantía; con otro activo sí", async () => {
    const [, { PATCH, DELETE }] = await routes();
    seed(user(R, "recepcion")); as("superadmin");
    let r = await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR)); assert.equal(r.status, 409); assert.match((await r.json()).error, /último superadministrador/);
    r = await DELETE(req("DELETE"), ctx(ACTOR)); assert.equal(r.status, 409);
    assert.equal(find(ACTOR)!.role, "superadmin"); assert.equal(dbWrites, 0); assert.equal(authCalls.length, 0);
    assert.equal((await PATCH(req("PATCH", { full_name: "Solo Nombre" }), ctx(ACTOR))).status, 200);
    assert.equal((await PATCH(req("PATCH", { role: "superadmin" }), ctx(ACTOR))).status, 200);
    seed(user(B, "superadmin")); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(B))).status, 200);
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR))).status, 409, "ahora ACTOR es el último");
    seed(user(B, "superadmin")); as("superadmin");
    assert.equal((await DELETE(req("DELETE"), ctx(B))).status, 200); assert.equal(activeSupers(), 1);
    assert.equal((await DELETE(req("DELETE"), ctx(ACTOR))).status, 409);
    seed(user(B, "superadmin", { is_active: false })); as("superadmin");
    assert.equal((await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR))).status, 409, "un superadmin inactivo no cuenta");
});

test("último superadministrador, concurrencia: la garantía es el trigger (sin reparaciones posteriores); una prospera y la otra recibe 409", async () => {
    const [, { PATCH, DELETE }] = await routes();
    seed(user(A, "superadmin")); as("superadmin");
    let r2: Response | undefined;
    hook = async () => { r2 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR)); };
    const r1 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A));
    assert.deepEqual([r1.status, r2!.status].sort(), [200, 409]); assert.equal(activeSupers(), 1);
    await noSecrets(r1.status === 409 ? r1 : r2!);
    seed(user(A, "superadmin")); as("superadmin");
    hook = async () => { r2 = await DELETE(req("DELETE"), ctx(ACTOR)); };
    const d1 = await DELETE(req("DELETE"), ctx(A));
    assert.deepEqual([d1.status, r2!.status].sort(), [200, 409]); assert.equal(activeSupers(), 1);
    // degradar contra eliminar
    seed(user(A, "superadmin")); as("superadmin");
    hook = async () => { r2 = await DELETE(req("DELETE"), ctx(ACTOR)); };
    const m1 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A));
    assert.deepEqual([m1.status, r2!.status].sort(), [200, 409]); assert.ok(activeSupers() >= 1);
});

test("sin el trigger la API sola NO garantiza el último superadmin (hueco que cierra la migración: orden de despliegue migración → API)", async () => {
    const [, { PATCH }] = await routes(); seed(user(A, "superadmin")); as("superadmin"); triggerOn = false;
    let r2: Response | undefined;
    hook = async () => { r2 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(ACTOR)); };
    const r1 = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A));
    assert.deepEqual([r1.status, r2!.status], [200, 200]); assert.equal(activeSupers(), 0, "documenta el hueco sin trigger");
});

test("el error del trigger (incluido el de aislamiento no soportado) se traduce a 409 sin filtrar internos", async () => {
    const [, { PATCH }] = await routes(); seed(user(A, "superadmin")); as("superadmin"); triggerOn = false;
    dbFail.update = { code: "P0001", message: "ultimo_superadmin_aislamiento_no_soportado: nivel serializable boom interno" };
    const r = await PATCH(req("PATCH", { role: "recepcion" }), ctx(A)); assert.equal(r.status, 409); await noSecrets(r);
});

test("consumidor real: la interfaz usa el contrato (PATCH/DELETE por UUID) y muestra el mensaje del servidor", () => {
    const src = readFileSync(new URL("../src/app/panel/usuarios/page.tsx", import.meta.url), "utf8");
    assert.match(src, /body: JSON\.stringify\(\{\s*full_name: formData\.full_name,\s*role: formData\.role,\s*\}\)/);
    assert.match(src, /fetch\(`\/api\/users\/\$\{editingUser\.supabase_user_id\}`/);
    assert.match(src, /fetch\(`\/api\/users\/\$\{userId\}`, \{ method: "DELETE" \}\)/);
    assert.match(src, /email: "", password: "", full_name: "", role: "recepcion"/);
    assert.match(src, /La cuenta global de acceso \(compartida con otras aplicaciones\) no se elimina/);
    assert.match(src, /done\.message/);
});

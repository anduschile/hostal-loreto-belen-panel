// SEG-03 / H-03: cumplimiento efectivo de la autorización sobre los handlers y páginas REALES.
// Datos ficticios; Supabase simulado en memoria (nada toca producción, no se envían correos).
// Si una solicitud/página rechazada llega a la base (`reached`), la prueba falla.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

// ---------- Fronteras simuladas ----------
type Prof = { role: string | null; full_name: string; is_active: boolean } | null;
const state: { user: { id: string } | null; profile: Prof; tables: Record<string, unknown[]> } = { user: null, profile: null, tables: {} };
let reached = 0;
let sentEmails = 0;
const P = (role: string | null, is_active = true): Prof => ({ role, full_name: "Ficticio", is_active });
const set = (user: typeof state.user, profile: Prof, tables: Record<string, unknown[]> = {}) => {
    state.user = user; state.profile = profile; state.tables = tables; reached = 0; sentEmails = 0;
};

// Cadena genérica tipo query-builder: cualquier método devuelve la cadena; al hacer await resuelve con las filas de la tabla.
const chain = (rows: unknown[] = []): any =>
    new Proxy(function () {}, {
        get: (_t, p) => (p === "then" ? (res: (v: unknown) => void) => res({ data: rows, error: null, count: rows.length }) : chain(rows)),
        apply: () => chain(rows),
    });
const fakeClient = () =>
    new Proxy({}, {
        get: (_t, p) => {
            if (p === "then") return undefined; // no es "thenable": se puede hacer await createClient()
            if (p === "from")
                return (table: string) => {
                    if (table === "hostal_users") {
                        const c: any = new Proxy({}, { get: (_x, m) => (m === "then" ? undefined : m === "maybeSingle" ? async () => ({ data: state.profile, error: null }) : () => c) });
                        return c;
                    }
                    reached++;
                    return chain(state.tables[table] ?? []);
                };
            return (..._a: unknown[]) => { reached++; return chain(); };
        },
    });

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("@supabase/ssr", {
        namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }) },
    });
    mock.module("next/navigation", {
        namedExports: { redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } },
    });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {}, revalidateTag: () => {} } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeClient() } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: fakeClient() } });
    mock.module("resend", {
        namedExports: { Resend: class { emails = { send: async () => { sentEmails++; return { data: null, error: null }; } }; } },
    });
});

// ---------- Inventario estático ----------
const root = fileURLToPath(new URL("..", import.meta.url));
const apiDir = join(root, "src/app/api");
const panelDir = join(root, "src/app/panel");
const read = (p: string) => readFileSync(p, "utf8");
function walk(dir: string, pred: (f: string) => boolean, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p, pred, out);
        else if (pred(f)) out.push(p);
    }
    return out;
}
const routeFiles = walk(apiDir, (f) => /^route\.tsx?$/.test(f));
const routeName = (file: string) => relative(apiDir, file).split(sep).join("/").replace(/\/route\.tsx?$/, "");

/** Rutas privadas sin requirePermission por diseño (documentado). */
const SELF_CHECKED = new Set(["me"]); // /api/me: sesión + fila activa + rol válido, devuelve su propio perfil
const isPublic = (name: string) => name.startsWith("public/");

type Found = { key: string; file: string; perm: string | null; guardFirst: boolean };
function scanHandlers(): Found[] {
    const out: Found[] = [];
    for (const file of routeFiles) {
        const name = routeName(file);
        const s = read(file);
        const re = /export async function (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\(/g;
        const starts: { m: string; i: number }[] = [];
        let mm: RegExpExecArray | null;
        while ((mm = re.exec(s))) starts.push({ m: mm[1], i: mm.index });
        // otros estilos de exportación que esta comprobación no entiende => fallo explícito
        assert.equal((s.match(/export (const|let|var) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g) ?? []).length, 0, `${name}: exporta handler no analizable`);
        starts.forEach((h, k) => {
            const body = s.slice(h.i, k + 1 < starts.length ? starts[k + 1].i : s.length);
            const g = body.match(/requirePermission\("([a-z]+:[a-z]+)"\)/);
            const open = body.indexOf("{", body.indexOf(")", body.indexOf("(")) );
            const afterOpen = body.slice(body.indexOf("{\n", 0) + 1);
            const gi = g ? body.indexOf(g[0]) : -1;
            const firstOther = [afterOpen.search(/\.json\(\)|\bawait\b(?! requirePermission)|\bcreateClient\b|supabase|get[A-Z]\w*\(/)].filter((x) => x >= 0)[0];
            const guardFirst = gi >= 0 && (firstOther === undefined || gi - (body.length - afterOpen.length) <= firstOther + 1);
            void open;
            out.push({ key: `${h.m} ${name}`, file, perm: g ? g[1] : null, guardFirst });
        });
    }
    return out;
}

const EXPECT: Record<string, string> = {
    "GET calendar": "calendar:read",
    "GET companies": "companies:read",
    "POST companies": "companies:write",
    "PATCH companies/[id]": "companies:write",
    "GET companies/[id]/terms": "companies:read",
    "PUT companies/[id]/terms": "companies:terms",
    "DELETE companies/[id]": "companies:discounts",
    "GET daybook": "daybook:read",
    "PUT daybook": "daybook:invoice",
    "GET guests": "guests:read",
    "POST guests": "guests:write",
    "PUT guests": "guests:write",
    "DELETE guests": "guests:delete",
    "GET guests/search": "guests:read",
    "GET guests-log": "guests:read",
    "GET housekeeping": "housekeeping:read",
    "POST housekeeping": "housekeeping:write",
    "PUT meal-consumption/[id]": "meals:write",
    "DELETE meal-consumption/[id]": "meals:delete",
    "GET meal-services": "meals:read",
    "POST meal-services": "meals:write",
    "GET meal-services/[id]": "meals:read",
    "PUT meal-services/[id]": "meals:write",
    "DELETE meal-services/[id]": "meals:delete",
    "GET meal-services/[id]/consumption": "meals:read",
    "POST meal-services/[id]/consumption": "meals:write",
    "POST meal-services/[id]/consumption/manual": "meals:write",
    "POST meal-services/[id]/consumption/sync": "meals:write",
    "GET menus": "menus:read",
    "POST menus": "menus:write",
    "POST menus/upload-photo": "menus:write",
    "GET menus/[id]": "menus:read",
    "PUT menus/[id]": "menus:write",
    "DELETE menus/[id]": "menus:delete",
    "GET menus/[id]/prices": "menus:read",
    "POST menus/[id]/prices": "menus:write",
    "PUT menus/[id]/prices": "menus:write",
    "DELETE menus/[id]/prices": "menus:delete",
    "GET payments": "payments:read",
    "POST payments": "payments:write",
    "PUT payments": "payments:write",
    "DELETE payments": "payments:delete",
    "GET quote-rates": "quotes:rates",
    "PUT quote-rates": "quotes:rates",
    "GET quote-settings": "quotes:settings",
    "PUT quote-settings": "quotes:settings",
    "GET quotes/context": "quotes:read",
    "GET quotes": "quotes:read",
    "POST quotes": "quotes:write",
    "GET quotes/[id]": "quotes:read",
    "PUT quotes/[id]": "quotes:write",
    "PATCH quotes/[id]": "quotes:write",
    "DELETE quotes/[id]": "quotes:delete",
    "GET quotes/[id]/pdf": "quotes:read",
    "POST quotes/[id]/send": "quotes:send",
    "GET reports/meal-services": "reports:read",
    "GET reports/meal-services/export": "reports:read",
    "GET reservations": "reservations:read",
    "POST reservations": "reservations:write",
    "PUT reservations": "reservations:write",
    "DELETE reservations": "reservations:delete",
    "GET reservations/overlaps": "reservations:read",
    "PATCH reservations/[id]/invoice": "daybook:invoice",
    "GET reservations/[id]/documents": "docs:read",
    "POST reservations/[id]/documents": "docs:write",
    "PATCH reservations/[id]/documents": "docs:write",
    "POST reservations/[id]/documents/terms": "docs:adjust",
    "POST reservations/[id]/documents/historical": "docs:write",
    "POST reservations/[id]/documents/verify": "docs:write",
    "POST reservations/[id]/documents/company-change": "docs:write",
    "GET companies/[id]/terms/incorporate": "companies:terms",
    "POST companies/[id]/terms/incorporate": "companies:terms",
    "GET docs/control": "docs:read",
    "GET ical/calendars": "ical:read",
    "POST ical/calendars": "ical:admin",
    "PATCH ical/calendars/[id]": "ical:admin",
    "POST ical/calendars/[id]/sync": "ical:sync",
    "POST ical/sync": "ical:sync",
    "GET ical/conflicts": "ical:read",
    "GET ical/review": "ical:read",
    "POST ical/review": "ical:admin",
    "POST reservations/[id]/send-confirmation": "reservations:send",
    "POST reservations/[id]/send-voucher": "reservations:send",
    "PATCH reservations/[id]/status": "reservations:write",
    "GET reservations/[id]/move": "reservations:write",
    "POST reservations/[id]/move": "reservations:write",
    "GET reservations/[id]/voucher": "reservations:read",
    "POST rooms": "rooms:write",
    "PUT rooms": "rooms:write",
    "PATCH rooms": "rooms:status",
    "POST rooms/status": "rooms:status",
    "GET public-rates": "publicrates:read",
    "PUT public-rates": "publicrates:write",
    "DELETE public-rates": "publicrates:clear",
    "GET stats/dashboard": "dashboard:read",
    "GET users": "users:admin",
    "POST users": "users:admin",
    "PATCH users/[id]": "users:admin",
    "DELETE users/[id]": "users:admin",
};

test("inventario: todo handler privado exige el permiso esperado y lo comprueba antes que nada", async () => {
    const { PERMISSIONS } = await import("../src/lib/auth/permissions");
    const found = scanHandlers().filter((h) => !isPublic(h.key.split(" ")[1]) && !SELF_CHECKED.has(h.key.split(" ")[1]));
    const got: Record<string, string | null> = {};
    for (const h of found) {
        got[h.key] = h.perm;
        assert.ok(h.perm, `${h.key}: SIN requirePermission`);
        assert.ok(h.perm! in PERMISSIONS, `${h.key}: permiso inexistente ${h.perm}`);
        assert.ok(h.guardFirst, `${h.key}: la autorización no es lo primero del handler`);
    }
    assert.deepEqual(got, EXPECT, "handlers/permisos no coinciden con la matriz aprobada (¿ruta privada nueva sin autorización?)");
    assert.equal(found.length, Object.keys(EXPECT).length);
});

test("rutas públicas y /api/me: sin requirePermission; solo las públicas legítimas (3 + 2 iCal por token) están exentas", () => {
    const pub = routeFiles.map(routeName).filter(isPublic).sort();
    // LB-35: las dos rutas iCal públicas se autentican con un token secreto (exportación) o una credencial de cron (sincronización
    // programada), no con sesión de panel: están cubiertas por tests/ical-routes.test.ts.
    assert.deepEqual(pub, ["public/availability", "public/health", "public/ical-cron", "public/ical/[token]", "public/reservation-requests"]);
    for (const f of routeFiles.filter((f) => isPublic(routeName(f)))) {
        assert.doesNotMatch(read(f), /requirePermission|requireUser|requireRole|lib\/auth\//, f);
    }
    const priv = routeFiles.map(routeName).filter((n) => !isPublic(n));
    for (const n of priv) assert.ok(SELF_CHECKED.has(n) || Object.keys(EXPECT).some((k) => k.endsWith(` ${n}`)), `${n}: ruta privada sin autorización declarada`);
});

test("ningún código del panel usa requireUser/requireRole en rutas (solo requirePermission); overlapGuard conserva su lectura de rol", () => {
    for (const f of routeFiles) assert.doesNotMatch(read(f), /requireUser|requireRole/, f);
    assert.match(read(join(root, "src/lib/reservations/overlapGuard.ts")), /auth\.role === "superadmin"/);
});

// ---------- Handlers reales por rol ----------
const EXTERNAL = new Set([
    "POST reservations/[id]/send-voucher", "POST reservations/[id]/send-confirmation", "POST quotes/[id]/send",
    "PATCH reservations/[id]/status", "POST menus/upload-photo",
]); // acciones externas (correo/almacenamiento): solo se prueba que el rechazo no las alcanza

const ROLES: [string, Prof | "none", { allowed: (p: string) => boolean }][] = [];

async function loadHandler(key: string) {
    const [method, name] = key.split(" ");
    const file = routeFiles.find((f) => routeName(f) === name)!;
    const mod = await import(file.replace(/\\/g, "/").startsWith("/") ? file : "file:///" + file.replace(/\\/g, "/"));
    return { fn: mod[method] as (req: Request, ctx: unknown) => Promise<Response>, name, method };
}
const ctx = { params: Promise.resolve({ id: "1" }) };
const mkReq = (method: string, body: boolean) =>
    new Request("http://x/api/test?from=2026-01-01&to=2026-01-31&date=2026-01-01&id=1&q=ab&room_id=1&check_in=2026-01-01&check_out=2026-01-02", {
        method,
        body: body && method !== "GET" && method !== "DELETE" ? JSON.stringify({ role: "superadmin", is_active: true, id: 1 }) : undefined,
    });

const SESSIONS: { label: string; user: typeof state.user; profile: Prof; role: string | null }[] = [
    { label: "sin sesión", user: null, profile: null, role: null },
    { label: "inactivo", user: { id: "u1" }, profile: P("superadmin", false), role: null },
    { label: "sin fila", user: { id: "u1" }, profile: null, role: null },
    { label: "rol desconocido", user: { id: "u1" }, profile: P("administrador"), role: null },
    { label: "rol nulo", user: { id: "u1" }, profile: P(null), role: null },
    { label: "superadmin", user: { id: "u1" }, profile: P("superadmin"), role: "superadmin" },
    { label: "recepcion", user: { id: "u1" }, profile: P("recepcion"), role: "recepcion" },
    { label: "housekeeping", user: { id: "u1" }, profile: P("housekeeping"), role: "housekeeping" },
    { label: "supervisor", user: { id: "u1" }, profile: P("supervisor"), role: "supervisor" },
];
void ROLES;

test("handlers reales: cada rol recibe 401/403 sin tocar datos, o pasa la autorización (el rol del cuerpo se ignora)", async () => {
    const { can } = await import("../src/lib/auth/permissions");
    let checked = 0;
    for (const key of Object.keys(EXPECT)) {
        const { fn, method } = await loadHandler(key);
        for (const s of SESSIONS) {
            const permitted = s.role !== null && can(s.role, EXPECT[key]);
            if (permitted && EXTERNAL.has(key)) continue; // no se ejecutan acciones externas
            set(s.user, s.profile);
            const tag = `${key} como ${s.label}`;
            const TIMEOUT = Symbol("timeout");
            const t0 = Date.now();
            const r = await Promise.race([fn(mkReq(method, true), ctx), new Promise<symbol>((r) => setTimeout(() => r(TIMEOUT), 4000).unref())]);
            if (Date.now() - t0 > 3000) console.log("LENTO/COLGADO:", tag);
            // Colgarse con datos simulados solo es posible tras pasar la autorización (p. ej. PDF/Excel en streaming).
            if (r === TIMEOUT) { assert.ok(permitted, `${tag}: se colgó estando denegado`); continue; }
            const res = r as Response;
            if (permitted) {
                assert.ok(![401, 403].includes(res.status), `${tag}: debería pasar la autorización (status ${res.status})`);
            } else {
                assert.equal(res.status, s.user ? 403 : 401, tag);
                assert.equal(reached, 0, `${tag}: una solicitud rechazada llegó a la base`);
            }
            assert.equal(sentEmails, 0, `${tag}: envió correo`);
            checked++;
        }
    }
    assert.equal(checked >= 74 * 8 - EXTERNAL.size * 3, true);
});

test("housekeeping: SOLO /api/housekeeping (GET y POST); todo lo demás es 403", async () => {
    let allowed: string[] = [];
    for (const key of Object.keys(EXPECT)) {
        const { fn, method } = await loadHandler(key);
        if (EXTERNAL.has(key)) { assert.equal(EXPECT[key].startsWith("housekeeping"), false); continue; }
        set({ id: "u1" }, P("housekeeping"));
        const res = await fn(mkReq(method, true), ctx);
        if (res.status !== 403) allowed.push(key);
    }
    assert.deepEqual(allowed.sort(), ["GET housekeeping", "POST housekeeping"]);
});

test("recepción conserva todo lo operativo; solo pierde lo administrativo que ya tenía vedado", async () => {
    const admin = new Set(["users:admin", "quotes:settings", "audit:read", "companies:terms", "docs:adjust", "ical:admin", "publicrates:write", "publicrates:clear", "quotes:rates", "companies:discounts", "ical:sync"]); // ical:sync: LB-COORD-36, decisión de José (única pérdida de Recepción respecto de master); companies:discounts se evalúa aparte; las tres últimas son NUEVAS (LB-EMP, LB-35): recepción no pierde nada que ya tuviera; publicrates:write es NUEVA (LB-TAR-01)
    for (const [key, perm] of Object.entries(EXPECT)) {
        const { can } = await import("../src/lib/auth/permissions");
        assert.equal(can("recepcion", perm), perm === "companies:discounts" || !admin.has(perm), key);
        assert.equal(can("superadmin", perm), true, key);
    }
    // Las que ya eran solo superadmin antes de H-03 siguen siéndolo
    for (const k of ["GET users", "POST users", "PATCH users/[id]", "DELETE users/[id]", "GET quote-rates", "PUT quote-rates", "GET quote-settings", "PUT quote-settings"]) {
        assert.ok(EXPECT[k] === "users:admin" || EXPECT[k] === "quotes:settings" || EXPECT[k] === "quotes:rates", k);
    }
});

test("housekeeping: la respuesta de /api/housekeeping no contiene datos sensibles aunque la base los devuelva", async () => {
    const SECRET = "SENSIBLE-9f3a";
    const hk = await import("../src/app/api/housekeeping/route");
    set({ id: "u1" }, P("housekeeping"), {
        hostal_rooms: [{ id: 1, name: "Hab 1", code: "H1", default_rate: SECRET, capacity_adults: 9, status: "disponible", notes: SECRET }],
        hostal_housekeeping: [{ id: 5, room_id: 1, date: "2026-01-01", status: "sucia", notes: "toallas", guest_name: SECRET, document_id: SECRET, created_at: "x", updated_at: "y" }],
    });
    const res = await hk.GET(new Request("http://x/api/housekeeping?date=2026-01-01"));
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(SECRET), "fuga de datos sensibles");
    const body = JSON.parse(text);
    for (const it of body.items) {
        assert.deepEqual(Object.keys(it).sort(), ["housekeeping_id", "notes", "room_code", "room_id", "room_name", "status"]);
    }
});

test("housekeeping: POST valida el estado de limpieza y rechaza estados comerciales", async () => {
    const hk = await import("../src/app/api/housekeeping/route");
    const post = (status: string) =>
        hk.POST(new Request("http://x/api/housekeeping", { method: "POST", body: JSON.stringify({ room_id: 1, date: "2026-01-01", status }) }));
    for (const bad of ["disponible", "fuera_servicio", "ocupada", "x"]) {
        set({ id: "u1" }, P("housekeeping"));
        assert.equal((await post(bad)).status, 400, bad);
        assert.equal(reached, 0, bad);
    }
    for (const ok of ["sucia", "en_limpieza", "lista", "mantenimiento"]) {
        set({ id: "u1" }, P("housekeeping"), { hostal_housekeeping: [{ id: 1, room_id: 1, date: "2026-01-01", status: ok }] });
        assert.equal((await post(ok)).status, 200, ok);
    }
});

test("housekeeping: POST ignora propiedades extra y valida fecha y notas", async () => {
    const hk = await import("../src/app/api/housekeeping/route");
    const post = (b: object) => hk.POST(new Request("http://x/api/housekeeping", { method: "POST", body: JSON.stringify(b) }));
    const touched: string[] = [];
    for (const bad of [{ date: "mañana" }, { notes: { x: 1 } }, { notes: "a".repeat(501) }]) {
        set({ id: "u1" }, P("housekeeping"));
        assert.equal((await post({ room_id: 1, date: "2026-01-01", status: "sucia", ...bad })).status, 400);
        assert.equal(reached, 0);
    }
    set({ id: "u1" }, P("housekeeping"), { hostal_housekeeping: [{ id: 1, room_id: 1, date: "2026-01-01", status: "mantenimiento" }] });
    const res = await post({ room_id: 1, date: "2026-01-01", status: "mantenimiento", notes: "llave", price: 1, capacity: 99, room_status: "fuera_servicio", reservation_id: 7 });
    assert.equal(res.status, 200);
    void touched;
    const src = read(join(root, "src/lib/data/housekeeping.ts"));
    const up = src.slice(src.indexOf("export async function upsertHousekeepingEntry"), src.indexOf("export type HousekeepingWithRoom"));
    assert.deepEqual([...up.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]), ["hostal_housekeeping"], "solo escribe en hostal_housekeeping");
    assert.doesNotMatch(up, /\.\.\.payload|price|capacity|hostal_rooms|reservation/);
});

// ---------- Páginas reales ----------
type PageInfo = { dir: string; route: string; file: string; client: boolean };
const pageFiles = walk(panelDir, (f) => f === "page.tsx");
const pages: PageInfo[] = pageFiles.map((file) => {
    const dir = relative(panelDir, join(file, "..")).split(sep).join("/");
    return { dir, route: "/panel" + (dir ? "/" + dir : ""), file, client: /^\s*["']use client["']/.test(read(file)) };
});

function guardPath(src: string): string | null {
    const m = src.match(/requirePagePermission\("([^"]+)"\)/);
    return m ? m[1] : null;
}
/** Layout con guarda de la propia carpeta o de un ancestro dentro de /panel. */
function layoutGuard(dir: string): string | null {
    let d = dir;
    for (;;) {
        const l = join(panelDir, d, "layout.tsx");
        if (existsSync(l) && guardPath(read(l))) return guardPath(read(l));
        if (!d) return null;
        d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "";
    }
}

test("páginas: todas las páginas privadas del panel tienen autorización de servidor correcta", async () => {
    const { PAGE_PERMISSIONS } = await import("../src/lib/auth/permissions");
    for (const p of pages) {
        const own = guardPath(read(p.file));
        if (p.client) {
            const lg = layoutGuard(p.dir);
            assert.ok(lg, `${p.route}: página de cliente sin layout con guarda`);
            assert.ok(lg! in PAGE_PERMISSIONS, p.route);
            assert.ok(p.route === lg || p.route.startsWith(lg + "/"), `${p.route}: layout cubre ${lg}`);
        } else {
            assert.equal(own, p.route, `${p.route}: debe llamar requirePagePermission("${p.route}") ella misma`);
            // y antes de consultar datos
            const full = read(p.file);
            const s = full.slice(full.indexOf("export default"));
            const g = 0;
            const firstData = s.search(/await (get|supabase|createClient)|getHousekeeping|getRooms|getGuests|getCalendar|getPayments|getReservations|getDaybook|getDashboard|getMeal/);
            assert.ok(firstData < 0 || s.indexOf("await requirePagePermission") < firstData, `${p.route}: la guarda debe ir antes de los datos`);
            void g;
        }
        assert.ok(p.route.includes("[") || p.route in PAGE_PERMISSIONS, `${p.route}: sin permiso en PAGE_PERMISSIONS`);
    }
    // sin páginas privadas fuera de /panel con datos
    for (const f of walk(join(root, "src/app"), (n) => n === "page.tsx").filter((f) => !f.startsWith(panelDir) && !f.includes(sep + "api" + sep))) {
        assert.doesNotMatch(read(f), /lib\/data|supabase/, f);
    }
});

test("páginas reales: sin sesión/inactivo/rol desconocido => /login; sin permiso => inicio del rol; sin tocar datos", async () => {
    const { PAGE_PERMISSIONS, ROLE_HOME, can } = await import("../src/lib/auth/permissions");
    const dataPages = pages.filter((p) => !p.client);
    for (const p of dataPages) {
        const mod = await import("file:///" + p.file.replace(/\\/g, "/"));
        const Page = mod.default as (props: unknown) => Promise<unknown>;
        const perm = PAGE_PERMISSIONS[p.route as keyof typeof PAGE_PERMISSIONS];
        for (const s of SESSIONS) {
            set(s.user, s.profile);
            let outcome = "ok";
            try { await Page({ searchParams: Promise.resolve({}) }); } catch (e) { outcome = String((e as Error).message); }
            const tag = `${p.route} como ${s.label}`;
            if (s.role === null) {
                assert.equal(outcome, "REDIRECT:/login", tag);
                assert.equal(reached, 0, tag);
            } else if (!can(s.role, perm)) {
                assert.equal(outcome, `REDIRECT:${ROLE_HOME[s.role as keyof typeof ROLE_HOME]}`, tag);
                assert.equal(reached, 0, `${tag}: llegó a la base`);
            } else {
                assert.ok(!outcome.startsWith("REDIRECT:"), `${tag}: no debería redirigir (${outcome})`);
            }
        }
    }
});

test("layouts de páginas de cliente: misma política (URL directa)", async () => {
    const { PAGE_PERMISSIONS, ROLE_HOME, can } = await import("../src/lib/auth/permissions");
    for (const l of walk(panelDir, (f) => f === "layout.tsx").filter((f) => guardPath(read(f)))) {
        const route = guardPath(read(l))!;
        const Layout = (await import("file:///" + l.replace(/\\/g, "/"))).default as (p: unknown) => Promise<unknown>;
        for (const s of SESSIONS) {
            set(s.user, s.profile);
            let outcome = "ok";
            try { await Layout({ children: null }); } catch (e) { outcome = String((e as Error).message); }
            const perm = PAGE_PERMISSIONS[route as keyof typeof PAGE_PERMISSIONS];
            const exp = s.role === null ? "REDIRECT:/login" : can(s.role, perm) ? "ok" : `REDIRECT:${ROLE_HOME[s.role as keyof typeof ROLE_HOME]}`;
            assert.equal(outcome, exp, `${route} como ${s.label}`);
            assert.equal(reached, 0);
        }
    }
});

test("sin bucles: el inicio de cada rol es una página que ese rol puede ver, y /login no es destino de roles válidos", async () => {
    const { PAGE_PERMISSIONS, ROLE_HOME, can, PANEL_ROLES } = await import("../src/lib/auth/permissions");
    for (const r of PANEL_ROLES) {
        assert.ok(can(r, PAGE_PERMISSIONS[ROLE_HOME[r]]), `${r}: su inicio ${ROLE_HOME[r]} no es accesible`);
        assert.ok(pages.some((p) => p.route === ROLE_HOME[r]), `${r}: la página de inicio no existe`);
    }
});

// ---------- Menú lateral ----------
test("menú lateral usa la misma matriz: cada rol ve exactamente las páginas que puede abrir", async () => {
    const { PAGE_PERMISSIONS, can, PANEL_ROLES } = await import("../src/lib/auth/permissions");
    const sidebar = read(join(root, "src/components/layout/Sidebar.tsx"));
    assert.doesNotMatch(sidebar, /roleRequired|=== "superadmin"|=== "housekeeping"|=== "recepcion"/, "matriz paralela en el menú");
    assert.match(sidebar, /can\(role, PAGE_PERMISSIONS\[item\.href\]\)/);
    const hrefs = [...sidebar.matchAll(/href: "(\/panel[^"]*)"/g)].map((m) => m[1]);
    assert.ok(hrefs.length >= 11);
    for (const h of hrefs) assert.ok(h in PAGE_PERMISSIONS, `${h} sin permiso`);
    const visible = (role: string) => hrefs.filter((h) => can(role, PAGE_PERMISSIONS[h as keyof typeof PAGE_PERMISSIONS]));
    assert.deepEqual(visible("housekeeping"), ["/panel/housekeeping"]);
    assert.deepEqual(visible("recepcion"), hrefs.filter((h) => h !== "/panel/usuarios"));
    assert.deepEqual(visible("superadmin"), hrefs);
    assert.deepEqual(visible("desconocido"), []);
    // cada opción visible tiene página que la protege
    for (const r of PANEL_ROLES) for (const h of visible(r)) assert.ok(pages.some((p) => p.route === h), `${h} sin página`);
});

// ---------- Middleware ----------
test("middleware: rol desconocido => 403 en /api y /login en páginas; roles válidos pasan", async () => {
    const { middleware } = await import("../src/middleware");
    const { NextRequest } = await import("next/server");
    const call = async (path: string) => middleware(new NextRequest("http://x" + path));
    for (const [prof, user] of [[P("administrador"), { id: "u1" }], [P(null), { id: "u1" }], [null, { id: "u1" }]] as const) {
        set(user, prof);
        assert.equal((await call("/api/payments")).status, 403);
        const page = await call("/panel/pagos");
        assert.equal(page.status, 307);
        assert.match(page.headers.get("location")!, /\/login$/);
    }
    set(null, null);
    assert.equal((await call("/api/payments")).status, 401);
    for (const role of ["superadmin", "recepcion", "housekeeping"]) {
        set({ id: "u1" }, P(role));
        assert.equal((await call("/api/payments")).status, 200, role);
    }
});

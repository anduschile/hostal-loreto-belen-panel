// LB-35 — Rutas reales de la sincronización iCal con las FRONTERAS simuladas (cookies, Supabase Auth, base). Datos ficticios.
// Sin red (no se descarga ningún calendario), sin correos. Cubre: bandera apagada, roles, validación estricta, URL privadas que no salen
// al navegador, exportación pública por token (sin datos personales) y credencial del endpoint programado.
import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

type Prof = { role: string | null; full_name: string; is_active: boolean } | null;
const state: { user: { id: string } | null; profile: Prof } = { user: null, profile: null };
const as = (role: string | null) => { state.user = role ? { id: "11111111-aaaa-bbbb-cccc-222222222222" } : null; state.profile = role ? { role, full_name: "Persona Ficticia", is_active: true } : null; };

type Call = { kind: "rpc" | "update" | "insert" | "delete" | "select"; name: string; args?: any };
let calls: Call[] = [];
let rpcData: Record<string, any> = {};
let tables: Record<string, any> = {};
let writeError: Record<string, any> = {};
const reset = () => { calls = []; rpcData = { hostal_ical_review_ready: true }; tables = {}; writeError = {}; };

function builder(table: string): any {
    const b: any = {};
    let op: Call["kind"] = "select";
    for (const m of ["select", "eq", "neq", "lt", "gt", "gte", "lte", "in", "not", "or", "order", "limit", "range", "is"]) b[m] = () => b;
    b.update = (payload: any) => { op = "update"; calls.push({ kind: "update", name: table, args: payload }); return b; };
    b.insert = (payload: any) => { op = "insert"; calls.push({ kind: "insert", name: table, args: payload }); return b; };
    b.delete = () => { op = "delete"; calls.push({ kind: "delete", name: table }); return b; };
    const one = async () => {
        if (table === "hostal_users") return { data: state.profile, error: null };
        if (writeError[table] && (op === "insert" || op === "update")) return { data: null, error: writeError[table] };
        const last = calls[calls.length - 1];
        if ((op === "insert" || op === "update") && tables[table + ":written"]) return { data: { ...tables[table + ":written"], ...last.args }, error: null };
        return { data: Array.isArray(tables[table]) ? tables[table][0] ?? null : tables[table] ?? null, error: null };
    };
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => Promise.resolve({ data: Array.isArray(tables[table]) ? tables[table] : [], error: null }).then(res, rej);
    return b;
}
const fakeClient = {
    from: (t: string) => builder(t),
    rpc: async (fn: string, args: any) => { calls.push({ kind: "rpc", name: fn, args }); const r = rpcData[fn]; if (typeof r === "function") return r(args); return r && typeof r === "object" && "error" in r ? r : { data: r ?? null, error: null }; },
};

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeClient } });
});
beforeEach(() => { reset(); as(null); for (const k of ["LB_ICAL_SYNC", "ICAL_CRON_TOKEN", "CRON_SECRET", "ICAL_PUBLIC_BASE_URL", "PUBLIC_API_RESERVATION_REQUESTS_ENABLED"]) delete process.env[k]; });

const ON = () => { process.env.LB_ICAL_SYNC = "1"; };
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
const req = (method: string, body?: unknown, headers: Record<string, string> = {}) => new Request("https://hostal.example.invalid/api/test", { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const load = async (rel: string) => import(new URL(`../src/app/api/${rel}`, import.meta.url).href);
const CAL = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const SECRET_IMPORT = "https://ical.booking.com/v1/export?t=TOKEN-PRIVADO-FICTICIO-abcd";
const EXPORT_TOKEN = "0123456789abcdef".repeat(4);
const calRow = (over: Record<string, unknown> = {}) => ({ id: CAL, room_id: 5, channel: "booking", import_url: SECRET_IMPORT, export_token: EXPORT_TOKEN, is_active: true, last_sync_at: null, last_success_at: null, last_status: "never", last_error: null, consecutive_failures: 0, last_counts: null, ...over });

test("bandera apagada (por omisión): toda ruta iCal responde sin tocar la base de calendarios", async () => {
    as("superadmin");
    const list = await load("ical/calendars/route.ts");
    const one = await load("ical/calendars/[id]/route.ts");
    const syncOne = await load("ical/calendars/[id]/sync/route.ts");
    const syncAll = await load("ical/sync/route.ts");
    const conflicts = await load("ical/conflicts/route.ts");
    const exp = await load("public/ical/[token]/route.ts");
    const cron = await load("public/ical-cron/route.ts");
    assert.equal((await list.GET(req("GET"))).status, 503);
    assert.equal((await list.POST(req("POST", { room_id: 1, channel: "booking" }))).status, 503);
    assert.equal((await one.PATCH(req("PATCH", { is_active: true }), ctx({ id: CAL }))).status, 503);
    assert.equal((await syncOne.POST(req("POST"), ctx({ id: CAL }))).status, 503);
    assert.equal((await syncAll.POST()).status, 503);
    assert.equal((await conflicts.GET()).status, 503);
    assert.equal((await exp.GET(req("GET"), ctx({ token: EXPORT_TOKEN }))).status, 404);
    process.env.ICAL_CRON_TOKEN = "x".repeat(40);
    assert.equal((await cron.GET(req("GET", undefined, { authorization: `Bearer ${"x".repeat(40)}` }))).status, 404);
    assert.equal(calls.filter((c) => c.name.startsWith("hostal_ical_")).length, 0, "ni RPC ni consultas iCal con la función apagada");
});

test("roles: sin sesión 401; housekeeping 403 en todo; recepción lee, no sincroniza ni administra", async () => {
    ON();
    const list = await load("ical/calendars/route.ts");
    const one = await load("ical/calendars/[id]/route.ts");
    const syncOne = await load("ical/calendars/[id]/sync/route.ts");
    const conflicts = await load("ical/conflicts/route.ts");
    const attempt = async () => ({
        list: (await list.GET(req("GET"))).status,
        create: (await list.POST(req("POST", { room_id: 1, channel: "booking" }))).status,
        patch: (await one.PATCH(req("PATCH", { is_active: true }), ctx({ id: CAL }))).status,
        sync: (await syncOne.POST(req("POST"), ctx({ id: CAL }))).status,
        conflicts: (await conflicts.GET()).status,
    });
    as(null);
    assert.deepEqual(await attempt(), { list: 401, create: 401, patch: 401, sync: 401, conflicts: 401 });
    as("housekeeping");
    assert.deepEqual(await attempt(), { list: 403, create: 403, patch: 403, sync: 403, conflicts: 403 });
    as("rol_inventado");
    assert.deepEqual(await attempt(), { list: 403, create: 403, patch: 403, sync: 403, conflicts: 403 });
    assert.equal(calls.filter((c) => c.name.startsWith("hostal_ical_")).length, 0, "los rechazados no tocan los calendarios");
    as("recepcion");
    tables.hostal_rooms = [{ id: 5, code: "301", name: "Hab 301", room_type: "cuadruple" }];
    tables.hostal_ical_calendars = [calRow()];
    const a = await attempt();
    assert.equal(a.list, 200);
    assert.equal(a.conflicts, 200);
    assert.ok([401, 403].includes(a.sync), "LB-COORD-36: recepción NO sincroniza a mano (solo superadmin)");
    assert.equal(a.create, 403);
    assert.equal(a.patch, 403);
});

test("GET calendarios: la URL de importación sale SOLO enmascarada; la de exportación solo para superadmin", async () => {
    ON();
    const list = await load("ical/calendars/route.ts");
    tables.hostal_rooms = [{ id: 5, code: "301", name: "Hab 301", room_type: "cuadruple", status: "disponible", is_archived: false }];
    tables.hostal_ical_calendars = [calRow()];
    tables.hostal_ical_events = [{ calendar_id: CAL }, { calendar_id: CAL }];
    as("recepcion");
    const rec = await (await list.GET(req("GET"))).text();
    assert.ok(!rec.includes("TOKEN-PRIVADO") && !rec.includes(EXPORT_TOKEN) && !rec.includes("export_token"), "recepción no ve ni la URL de importación ni la de exportación");
    assert.equal(JSON.parse(rec).data.calendars[0].export_url, null);
    assert.equal(JSON.parse(rec).data.calendars[0].active_blocks, 2);
    assert.match(JSON.parse(rec).data.calendars[0].import_url_masked, /^ical\.booking\.com\/…abcd$/);
    as("superadmin");
    const sup = await (await list.GET(req("GET"))).text();
    assert.ok(!sup.includes("TOKEN-PRIVADO") && !/v1\/export/.test(sup), "ni siquiera el superadmin recibe la URL de importación completa");
    assert.equal(JSON.parse(sup).data.calendars[0].export_url, `https://hostal.example.invalid/api/public/ical/${EXPORT_TOKEN}.ics`);
    assert.equal(JSON.parse(sup).cron_configured, false);
    process.env.ICAL_PUBLIC_BASE_URL = "https://panel.hostal.example.invalid/";
    assert.equal(JSON.parse(await (await list.GET(req("GET"))).text()).data.calendars[0].export_url, `https://panel.hostal.example.invalid/api/public/ical/${EXPORT_TOKEN}.ics`);
});

test("crear calendario: validación estricta, URL anti-SSRF, nace INACTIVO y no admite campos extra", async () => {
    ON(); as("superadmin");
    const list = await load("ical/calendars/route.ts");
    tables.hostal_rooms = { id: 5 };
    tables["hostal_ical_calendars:written"] = calRow({ is_active: false });
    const post = (body: unknown) => list.POST(req("POST", body));
    for (const bad of [
        {}, { room_id: 5 }, { room_id: "5", channel: "booking" }, { room_id: -1, channel: "booking" }, { room_id: 5, channel: "expedia" },
        { room_id: 5, channel: "booking", is_active: true }, { room_id: 5, channel: "booking", export_token: "a".repeat(64) },
        { room_id: 5, channel: "booking", import_url: "http://ical.booking.com/x" },
        { room_id: 5, channel: "booking", import_url: "https://127.0.0.1/x" },
        { room_id: 5, channel: "booking", import_url: "https://evil.example.com/x" },
        { room_id: 5, channel: "airbnb", import_url: SECRET_IMPORT },
    ]) {
        const r = await post(bad);
        assert.equal(r.status, 400, JSON.stringify(bad));
        assert.ok(!(await r.text()).includes("TOKEN-PRIVADO"));
    }
    assert.equal(calls.filter((c) => c.kind === "insert").length, 0, "nada inválido llegó a la base");
    const ok = await post({ room_id: 5, channel: "booking", import_url: SECRET_IMPORT });
    assert.equal(ok.status, 201);
    const ins = calls.find((c) => c.kind === "insert")!;
    assert.deepEqual(ins.args, { room_id: 5, channel: "booking", import_url: SECRET_IMPORT, is_active: false });
    const body = await ok.text();
    assert.ok(!body.includes("TOKEN-PRIVADO"), "la respuesta no devuelve la URL de importación");
    writeError.hostal_ical_calendars = { code: "23505", message: "duplicate" };
    assert.equal((await post({ room_id: 5, channel: "booking" })).status, 409);
    tables.hostal_rooms = null;
    assert.equal((await post({ room_id: 99, channel: "booking" })).status, 400);
});

test("PATCH: uuid válido, cuerpo estricto, solo campos permitidos; desactivar no libera ocupaciones", async () => {
    ON(); as("superadmin");
    const one = await load("ical/calendars/[id]/route.ts");
    tables.hostal_ical_calendars = { id: CAL, channel: "booking" };
    tables["hostal_ical_calendars:written"] = calRow();
    const patch = (body: unknown, id = CAL) => one.PATCH(req("PATCH", body), ctx({ id }));
    assert.equal((await patch({ is_active: true }, "no-es-uuid")).status, 400);
    for (const bad of [{}, { is_active: "si" }, { regenerate_token: false }, { export_token: "a".repeat(64) }, { channel: "airbnb" }, { room_id: 9 }, { import_url: "https://evil.example.com/x" }, { import_url: "http://ical.booking.com/x" }, { import_url: "https://[::1]/x" }]) {
        assert.equal((await patch(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(calls.filter((c) => c.kind === "update").length, 0);
    assert.equal((await patch({ is_active: false })).status, 200);
    const off = calls.filter((c) => c.kind === "update");
    assert.equal(off.length, 1);
    assert.deepEqual(Object.keys(off[0].args).sort(), ["is_active", "updated_at"]);
    assert.equal(calls.filter((c) => c.name === "hostal_reservations" || c.name === "hostal_ical_events").length, 0, "desactivar no toca reservas ni el libro");

    reset(); as("superadmin");
    tables.hostal_ical_calendars = { id: CAL, channel: "booking" };
    tables["hostal_ical_calendars:written"] = calRow();
    assert.equal((await patch({ regenerate_token: true })).status, 200);
    const tok = calls.find((c) => c.kind === "update")!.args.export_token;
    assert.match(tok, /^[a-f0-9]{64}$/);
    assert.notEqual(tok, EXPORT_TOKEN);
    const r = await patch({ import_url: "https://ical.booking.com/v1/export?t=nuevo-ficticio" });
    assert.equal(r.status, 200);
    const u = calls.filter((c) => c.kind === "update")[1].args;
    assert.equal(u.import_url, "https://ical.booking.com/v1/export?t=nuevo-ficticio");
    assert.equal(u.last_status, "never");
    assert.equal(u.consecutive_failures, 0);
    assert.ok(!(await r.text()).includes("nuevo-ficticio"), "la respuesta no devuelve la URL nueva");
    const clear = await patch({ import_url: null });
    assert.equal(clear.status, 200);
    assert.equal(calls.filter((c) => c.kind === "update")[2].args.import_url, null);
    tables.hostal_ical_calendars = null;
    assert.equal((await patch({ is_active: true })).status, 404);
});

test("sincronización manual: identificador validado; calendario sin URL → omitido (sin red)", async () => {
    ON(); as("superadmin");
    const syncOne = await load("ical/calendars/[id]/sync/route.ts");
    assert.equal((await syncOne.POST(req("POST"), ctx({ id: "x" }))).status, 400);
    rpcData.hostal_ical_get_sync_target = [{ id: CAL, channel: "booking", import_url: null, is_active: true, last_sync_at: null }];
    const r = await syncOne.POST(req("POST"), ctx({ id: CAL }));
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.outcome.status, "skipped");
    assert.equal(calls.filter((c) => c.name === "hostal_ical_apply_feed").length, 0);
});

// ---------- exportación pública ----------
test("exportación: token inválido/desconocido/inactivo → mismo 404 (sin oráculo) y los formatos inválidos ni siquiera consultan la base", async () => {
    ON();
    const exp = await load("public/ical/[token]/route.ts");
    for (const t of ["", "abc", "g".repeat(64), "../etc/passwd", "a".repeat(63), "a".repeat(65), "%00", "a".repeat(64) + "x"]) {
        const r = await exp.GET(req("GET"), ctx({ token: t }));
        assert.equal(r.status, 404, t);
    }
    assert.equal(calls.length, 0, "formato inválido: sin consulta a la base");
    rpcData.hostal_ical_export_events = { found: false };
    const unknown = await exp.GET(req("GET"), ctx({ token: EXPORT_TOKEN }));
    rpcData.hostal_ical_export_events = { found: true, active: false, events: [] };
    const inactive = await exp.GET(req("GET"), ctx({ token: EXPORT_TOKEN }));
    rpcData.hostal_ical_export_events = { error: { message: "boom" } };
    const broken = await exp.GET(req("GET"), ctx({ token: EXPORT_TOKEN }));
    for (const r of [unknown, inactive, broken]) assert.equal(r.status, 404);
    assert.equal(await unknown.text(), await inactive.text());
    assert.equal(unknown.headers.get("cache-control"), "no-store");
});

test("exportación: calendario válido → text/calendar solo con fechas; acepta .ics; nada de datos personales aunque la base devolviera más", async () => {
    ON();
    const exp = await load("public/ical/[token]/route.ts");
    rpcData.hostal_ical_export_events = { found: true, active: true, events: [
        { id: 7, check_in: "2026-12-10", check_out: "2026-12-12", guest_name: "Nombre Privado Ficticio", phone: "+56 9 0000 0000", notes: "nota privada" },
        { id: 8, check_in: "2026-12-20", check_out: "2026-12-21" },
    ] };
    for (const t of [EXPORT_TOKEN, `${EXPORT_TOKEN}.ics`, `${EXPORT_TOKEN.toUpperCase()}.ICS`]) {
        const r = await exp.GET(req("GET"), ctx({ token: t }));
        assert.equal(r.status, 200, t);
        assert.match(r.headers.get("content-type") ?? "", /^text\/calendar; charset=utf-8$/);
        assert.equal(r.headers.get("cache-control"), "private, max-age=300");
        assert.equal(r.headers.get("x-robots-tag"), "noindex");
        const body = await r.text();
        assert.equal((body.match(/BEGIN:VEVENT/g) ?? []).length, 2);
        assert.match(body, /DTSTART;VALUE=DATE:20261210/);
        assert.ok(!/Nombre|Privado|0000|nota/.test(body));
        assert.ok(!body.includes(EXPORT_TOKEN), "el calendario no repite su propio token");
    }
    const rpc = calls.filter((c) => c.name === "hostal_ical_export_events");
    assert.ok(rpc.every((c) => JSON.stringify(Object.keys(c.args)) === '["p_token"]' && /^[a-f0-9]{64}$/.test(c.args.p_token)));
});

// ---------- sincronización programada ----------
test("cron: sin credencial configurada o débil → 404; sin Bearer o incorrecto → 401; el token en la URL no vale", async () => {
    ON();
    const cron = await load("public/ical-cron/route.ts");
    const strong = "k".repeat(48);
    assert.equal((await cron.GET(req("GET", undefined, { authorization: `Bearer ${strong}` }))).status, 404, "sin ICAL_CRON_TOKEN");
    process.env.ICAL_CRON_TOKEN = "corto";
    assert.equal((await cron.GET(req("GET", undefined, { authorization: "Bearer corto" }))).status, 404, "credencial débil (< 24)");
    process.env.ICAL_CRON_TOKEN = strong;
    for (const h of [{}, { authorization: "" }, { authorization: strong }, { authorization: `Basic ${strong}` }, { authorization: `Bearer ${strong}x` }, { authorization: `Bearer ${"z".repeat(48)}` }, { authorization: "Bearer " }]) {
        assert.equal((await cron.GET(req("GET", undefined, h))).status, 401, JSON.stringify(h));
    }
    const viaUrl = new Request(`https://hostal.example.invalid/api/public/ical-cron?token=${strong}`, { method: "GET" });
    assert.equal((await cron.GET(viaUrl)).status, 401);
    assert.equal(calls.length, 0, "los rechazados no consultan calendarios");
});

const CAL_AIRBNB = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CAL_AJENO = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const scope = (...cals: [string, string][]) => ({ room_id: 31, calendars: cals.map(([id, channel]) => ({ id, channel })) });
const cronSetup = async (rows: any[]) => {
    ON();
    process.env.ICAL_CRON_TOKEN = "k".repeat(48);
    tables.hostal_ical_calendars = rows;
    rpcData.hostal_ical_get_sync_target = (args: any) => ({ data: [{ id: args.p_calendar_id, channel: "booking", import_url: null, is_active: true, last_sync_at: null }], error: null });
    const cron = await load("public/ical-cron/route.ts");
    return (body?: unknown, m: "GET" | "POST" = "POST", token = "k".repeat(48)) => cron[m](req(m, body, { authorization: `Bearer ${token}` }));
};
const active = (id: string, channel: string, over: Record<string, unknown> = {}) => calRow({ id, channel, room_id: 31, ...over });
const touched = () => calls.filter((c) => c.kind === "rpc").length;

test("cron E7: uno o dos calendarios declarados y activos → sincroniza exactamente esos, en orden, con eco del alcance; también CRON_SECRET", async () => {
    const one = await cronSetup([active(CAL, "booking")]);
    let j = await (await one(scope([CAL, "booking"]))).json();
    assert.deepEqual([j.synced, j.scope], [1, { room_id: 31, channels: "booking" }]);
    const two = await cronSetup([active(CAL_AIRBNB, "airbnb"), active(CAL, "booking")]);
    j = await (await two(scope([CAL, "booking"], [CAL_AIRBNB, "airbnb"]))).json();
    assert.deepEqual(j.results.map((r: any) => r.calendar_id), [CAL, CAL_AIRBNB]);
    assert.equal(j.scope.channels, "booking,airbnb");
    assert.ok(!JSON.stringify(j).includes("https://"), "la respuesta no incluye URL");
    delete process.env.ICAL_CRON_TOKEN;
    process.env.CRON_SECRET = "v".repeat(40);
    assert.equal((await two(scope([CAL, "booking"], [CAL_AIRBNB, "airbnb"]), "POST", "v".repeat(40))).status, 200);
});

test("cron E7: sin alcance, por GET o con alcance inválido → 400 y CERO lecturas o escrituras", async () => {
    const run = await cronSetup([active(CAL, "booking")]);
    assert.equal((await run(undefined, "GET")).status, 400);
    for (const body of [undefined, {}, { room_id: 31, calendars: [] }, { ...scope([CAL, "booking"]), extra: 1 }, scope(["x", "booking"]), scope([CAL, "vrbo"]),
        scope([CAL, "booking"], [CAL, "airbnb"]), scope([CAL, "booking"], [CAL_AIRBNB, "booking"])]) {
        assert.equal((await run(body)).status, 400, JSON.stringify(body));
    }
    assert.equal(calls.length, 0);
});

test("cron E7: calendario ajeno, faltante, de otra habitación/canal, sin importación o reciente → 409 ANTES de escribir", async () => {
    const both = scope([CAL, "booking"], [CAL_AIRBNB, "airbnb"]);
    const b = active(CAL, "booking"), a = active(CAL_AIRBNB, "airbnb");
    const cases: [any[], unknown, string][] = [
        [[b, a, active(CAL_AJENO, "booking", { room_id: 32 })], both, "scope_mismatch"],
        [[b, a], scope([CAL, "booking"]), "scope_mismatch"],
        [[b], both, "scope_mismatch"],
        [[], scope([CAL, "booking"]), "scope_mismatch"],
        [[b, active(CAL_AIRBNB, "airbnb", { room_id: 32 })], both, "scope_mismatch"],
        [[b, active(CAL_AIRBNB, "booking")], both, "scope_mismatch"],
        [[b, active(CAL_AIRBNB, "airbnb", { import_url: null })], both, "scope_mismatch"],
        [[b, active(CAL_AIRBNB, "airbnb", { last_sync_at: new Date(Date.now() - 60_000).toISOString() })], both, "not_due"],
    ];
    for (const [rows, body, reason] of cases) {
        const r = await (await cronSetup(rows))(body);
        assert.equal(r.status, 409, reason);
        assert.equal((await r.json()).reason, reason);
        assert.equal(touched(), 0, "ninguna RPC: cero escrituras");
    }
});

test("cron E7: un fallo de lectura no sincroniza; un fallo parcial se informa con ok=false", async () => {
    const run = await cronSetup([active(CAL, "booking"), active(CAL_AIRBNB, "airbnb")]);
    rpcData.hostal_ical_get_sync_target = (args: any) => args.p_calendar_id === CAL
        ? { data: [{ id: CAL, channel: "booking", import_url: null, is_active: true, last_sync_at: null }], error: null }
        : { data: null, error: { message: "boom" } };
    const j = await (await run(scope([CAL, "booking"], [CAL_AIRBNB, "airbnb"]))).json();
    assert.equal(j.ok, false);
    assert.deepEqual(j.results.map((r: any) => r.status), ["skipped", "error"]);
});

test("conflictos: devuelve lo que informa la base, sin datos personales en las columnas expuestas", async () => {
    ON(); as("recepcion");
    const conflicts = await load("ical/conflicts/route.ts");
    rpcData.hostal_ical_conflicts = [{ room_id: 5, room_code: "301", block_reservation_id: 9, block_channel: "booking", block_start: "2026-12-10", block_end: "2026-12-12", other_reservation_id: 3, other_code: "R-3", other_status: "confirmed", other_source: "manual", other_start: "2026-12-11", other_end: "2026-12-13", kind: "ical_vs_reserva" }];
    const r = await conflicts.GET();
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.data.length, 1);
    assert.ok(!/guest|nombre|phone|email/i.test(JSON.stringify(j)));
    rpcData.hostal_ical_conflicts = { error: { message: "boom" } };
    assert.equal((await conflicts.GET()).status, 500);
});

// ───────────── LB-35 (35A): guarda de frescura en la web pública y URL duplicada ─────────────
const AVAIL = [{ room_type: "doble", rooms_available: 2, max_adults: 3 }, { room_type: "triple", rooms_available: 1, max_adults: 4 }];
const FRESH = new Date(Date.now() - 10 * 60_000).toISOString();
const STALE = new Date(Date.now() - 6 * 3_600_000).toISOString();
const availReq = () => new Request("https://hostal.example.invalid/api/public/availability?check_in=2027-02-10&check_out=2027-02-12");
const reqBody = { check_in: "2027-02-10", check_out: "2027-02-12", room_type: "doble", adults: 2, children: 0, full_name: "Persona Ficticia", email: "ficticia@example.invalid", accepted_nightly_rate_clp: 108000 };
const postReq = () => new Request("https://hostal.example.invalid/api/public/reservation-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reqBody) });
const CREATED = { data: [{ out_reservation_id: 1, out_code: "W1", out_hold_expires_at: new Date(Date.now() + 3_600_000).toISOString() }], error: null };

test("web pública: con la función apagada no se consulta ningún calendario y todo sigue igual", async () => {
    rpcData.hostal_public_availability = AVAIL;
    const r = await (await load("public/availability/route.ts")).GET(availReq());
    const j = await r.json();
    assert.deepEqual(j.types.map((t: any) => [t.type, t.available, t.verify]), [["doble", true, undefined], ["triple", true, undefined]]);
});

test("web pública: calendario desactualizado -> su tipo no se afirma disponible (verify) y los demás sí", async () => {
    ON(); rpcData.hostal_public_availability = AVAIL;
    tables.hostal_ical_calendars = [{ room_id: 7, last_success_at: STALE }];
    tables.hostal_rooms = [{ id: 7, room_type: "doble" }];
    const j = await (await (await load("public/availability/route.ts")).GET(availReq())).json();
    assert.deepEqual(j.types.map((t: any) => [t.type, t.available, t.verify]), [["doble", false, true], ["triple", true, undefined]]);
});

test("web pública: calendarios al día -> disponibilidad normal", async () => {
    ON(); rpcData.hostal_public_availability = AVAIL;
    tables.hostal_ical_calendars = [{ room_id: 7, last_success_at: FRESH }];
    const j = await (await (await load("public/availability/route.ts")).GET(availReq())).json();
    assert.ok(j.types.every((t: any) => t.available === true && t.verify === undefined));
});

test("solicitud web: tipo con calendario desactualizado -> 503 y NO se crea la solicitud", async () => {
    ON(); process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = "true"; rpcData.hostal_public_create_request = CREATED;
    tables.hostal_ical_calendars = [{ room_id: 7, last_success_at: null }];
    tables.hostal_rooms = [{ id: 7, room_type: "doble" }];
    const r = await (await load("public/reservation-requests/route.ts")).POST(postReq());
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "disponibilidad_no_verificable");
    assert.ok(!calls.some((c) => c.kind === "rpc" && c.name === "hostal_public_create_request"));
});

test("solicitud web: calendarios al día -> se crea normalmente (201)", async () => {
    ON(); process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = "true"; rpcData.hostal_public_create_request = CREATED;
    tables.hostal_ical_calendars = [{ room_id: 7, last_success_at: FRESH }];
    const r = await (await load("public/reservation-requests/route.ts")).POST(postReq());
    assert.equal(r.status, 201);
    assert.ok(calls.some((c) => c.kind === "rpc" && c.name === "hostal_public_create_request"));
});

test("URL de importación repetida en otra habitación -> 409 (un anuncio por habitación)", async () => {
    ON(); as("superadmin");
    tables.hostal_ical_calendars = [{ id: "ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee", channel: "booking" }];
    const r = await (await load("ical/calendars/[id]/route.ts")).PATCH(req("PATCH", { import_url: SECRET_IMPORT }), ctx({ id: CAL }));
    assert.equal(r.status, 409);
    const txt = await r.text();
    assert.ok(!txt.includes("TOKEN-PRIVADO"));
    assert.ok(!calls.some((c) => c.kind === "update"));
});

test("INT64C: revisión exige permisos existentes; recepción lee y solo superadmin decide", async () => {
    ON();
    const route = await load("ical/review/route.ts");
    assert.equal((await route.GET()).status, 401);
    as("housekeeping");
    assert.equal((await route.GET()).status, 403);
    assert.equal((await route.POST(req("POST", {}))).status, 403);
    as("recepcion");
    rpcData.hostal_ical_review_data = [];
    assert.equal((await route.GET()).status, 200);
    assert.equal((await route.POST(req("POST", { event_id: 1, action: "independent", expected_version: 0 }))).status, 403);
    assert.equal(calls.filter(c => c.name === "hostal_ical_review_event").length, 0);
});

test("INT64C: decisión estricta, actor de sesión y versión obligatoria", async () => {
    ON(); as("superadmin");
    const route = await load("ical/review/route.ts");
    for (const body of [{ event_id: 1, action: "link", expected_version: 0 }, { event_id: 1, action: "release" }, { event_id: 1, action: "independent", expected_version: 0, p_actor: "otro" }]) {
        assert.equal((await route.POST(req("POST", body))).status, 400);
    }
    const response = await route.POST(req("POST", { event_id: 1, action: "link", target_id: 99, expected_version: 2 }));
    assert.equal(response.status, 200);
    const call = calls.find(c => c.name === "hostal_ical_review_event");
    assert.deepEqual(call?.args, { p_event_id: 1, p_action: "link", p_target_id: 99, p_expected_version: 2, p_actor: state.user!.id });
});

test("INT64C: revisión apagada o migración ausente falla cerrado; error CAS sin datos privados", async () => {
    as("superadmin");
    const route = await load("ical/review/route.ts");
    assert.equal((await route.GET()).status, 503);
    assert.equal((await route.POST(req("POST", {}))).status, 503);
    assert.equal(calls.length, 0);
    ON();
    rpcData.hostal_ical_review_data = { data: null, error: { message: "missing function" } };
    assert.equal((await route.GET()).status, 503);
    rpcData.hostal_ical_review_event = { data: null, error: { message: "REVISION_DESACTUALIZADA " + SECRET_IMPORT } };
    const r = await route.POST(req("POST", { event_id: 1, action: "reopen", expected_version: 0 }));
    assert.equal(r.status, 409);
    assert.ok(!(await r.text()).includes(SECRET_IMPORT));
});

test("INT64C: importación suspendida antes de descargar si falta la migración de revisión", async () => {
    ON(); as("superadmin");
    rpcData.hostal_ical_review_ready = { data: null, error: { message: "missing" } };
    const route = await load("ical/calendars/[id]/sync/route.ts");
    const response = await route.POST(req("POST"), ctx({ id: CAL }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).outcome.status, "error");
    assert.ok(!calls.some(c => c.name === "hostal_ical_get_sync_target" || c.name === "hostal_ical_apply_feed"));
});

test("INT64C: registro de huéspedes excluye bloqueos técnicos incluso después de conciliar", async () => {
    as("recepcion");
    tables.hostal_reservations = [
        { id: 401, source: "ical:booking", status: "blocked" },
        { id: 402, source: "booking", status: "confirmed" },
        { id: 403, source: null, status: "confirmed" },
        { id: 404, source: "  ICAL:airbnb", status: "cancelled" },
    ];
    const route = await load("guests-log/route.ts");
    const response = await route.GET(new Request("https://hostal.example.invalid/api/guests-log?from=2027-01-01&to=2027-02-01"));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).map((r: { id: number }) => r.id), [402, 403]);
});

test("INT64C: exportación también falla cerrado si falta la migración", async () => {
    ON();
    rpcData.hostal_ical_review_ready = { data: null, error: { message: "missing function" } };
    rpcData.hostal_ical_export_events = { found: true, active: true, events: [{ id: 7, check_in: "2027-01-01", check_out: "2027-01-03" }] };
    const exp = await load("public/ical/[token]/route.ts");
    const r = await exp.GET(req("GET"), ctx({ token: EXPORT_TOKEN }));
    assert.equal(r.status, 404);
    assert.ok(!calls.some(c => c.name === "hostal_ical_export_events"));
});

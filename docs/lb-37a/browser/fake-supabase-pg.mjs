// LB-37A / PANEL-48A — puente local que habla el protocolo de Supabase (Auth + PostgREST) FICTICIO y está respaldado por un PostgreSQL
// LOCAL DESCARTABLE. Lecturas, inserciones, ediciones y los RPC (traslado y escritura con solapamiento autorizado) se ejecutan en PG con las
// migraciones reales: el trigger de LB-37A decide, no el puente. Nunca apunta a Supabase: exige host local y base lbtest_lb37_<id>.
//
//   LB_PSQL=<ruta/psql> LB_DEMO_DB_URL=postgresql://postgres@127.0.0.1:54338/lbtest_lb37_demo PGPASSWORD=<clave> PORT=54399 node fake-supabase-pg.mjs
import http from "node:http";
import { spawnSync } from "node:child_process";
const PORT = Number(process.env.PORT || 54399);
const PSQL = process.env.LB_PSQL || "psql";
const DBURL = process.env.LB_DEMO_DB_URL || "";
if (!/^postgresql:\/\/[^@/]*@?(127\.0\.0\.1|localhost):\d+\/lbtest_lb37_[a-z0-9]{1,16}$/.test(DBURL)) throw new Error("destino no permitido: solo PostgreSQL local y base lbtest_lb37_<id>");
const ENV = { ...process.env, PGCLIENTENCODING: "UTF8", PGOPTIONS: "-c lc_messages=C" };
function run(q) { return spawnSync(PSQL, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", DBURL], { env: ENV, encoding: "utf8", input: q + ";\n" }); }
const sql = (q) => { const r = run(q); if (r.status !== 0) throw new Error(r.stderr.trim()); return r.stdout.trim(); };
// Error de PostgreSQL -> error estilo PostgREST (code = SQLSTATE; 23P01 -> HTTP 409 y 42501 -> HTTP 403, como PostgREST)
function pgError(stderr) {
    const m = /ERROR:\s+(\w{5}):\s+(.*)/.exec(stderr); const d = /DETAIL:\s+(.*)/.exec(stderr);
    const code = m?.[1] ?? "P0001";
    return { http: code === "23P01" ? 409 : code === "23505" ? 409 : code === "42501" ? 403 : 400, body: { code, message: (m?.[2] ?? stderr).trim(), details: d?.[1]?.trim() ?? null, hint: null } };
}
const table = (t) => JSON.parse(sql(`select coalesce(json_agg(t order by id),'[]'::json) from public.${t} t`) || "[]");
const USER = { id: "11111111-aaaa-bbbb-cccc-222222222222", aud: "authenticated", role: "authenticated", email: "recepcion@ficticio.test", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const state = { role: "recepcion" };
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*" };
const json = (res, code, body, extra = {}) => { res.writeHead(code, { "content-type": "application/json", ...CORS, ...extra }); res.end(JSON.stringify(body)); };
const cmp = (a, b) => (a == null ? -1 : a < b ? -1 : a > b ? 1 : 0);
function match(row, key, val) {
    const v = row[key]; const [op, ...rest] = val.split("."); const arg = rest.join("."); const eqv = (x) => String(x) === String(v);
    switch (op) {
        case "eq": return eqv(arg); case "neq": return !eqv(arg);
        case "lt": return v != null && String(v) < arg; case "gt": return v != null && String(v) > arg;
        case "lte": return v != null && String(v) <= arg; case "gte": return v != null && String(v) >= arg;
        case "is": return arg === "null" ? v == null : String(v) === arg;
        case "in": return arg.slice(1, -1).split(",").map((s) => s.replace(/^"|"$/g, "")).includes(String(v));
        case "not": { const [op2, ...r2] = rest; if (op2 === "in") return !r2.join(".").slice(1, -1).split(",").includes(String(v)); if (op2 === "is") return !(r2.join(".") === "null" ? v == null : String(v) === r2.join(".")); return true; }
        default: return true;
    }
}
const lit = (v) => (v == null ? "null" : typeof v === "number" ? String(Number(v)) : `'${String(v).replace(/'/g, "''")}'`);
const jlit = (o) => `'${JSON.stringify(o).replace(/'/g, "''")}'::json`;
const idents = (o) => Object.keys(o).map((k) => `"${k.replace(/"/g, "")}"`).join(", ");
const wantsObject = (req) => (req.headers.accept || "").includes("vnd.pgrst.object");

http.createServer(async (req, res) => {
    try {
        if (req.method === "OPTIONS") { res.writeHead(204, CORS); return res.end(); }
        const url = new URL(req.url, "http://x"); let raw = ""; for await (const c of req) raw += c; const body = raw ? JSON.parse(raw) : null; const p = url.pathname;
        if (p === "/__control") { Object.assign(state, body || {}); return json(res, 200, { ok: true, role: state.role }); }
        if (p === "/__sql") { return json(res, 200, { out: sql(String(body?.q ?? "select 1")) }); }   // solo para el guion de prueba (base local descartable)
        if (p === "/auth/v1/token") {
            if (body?.email === "recepcion@ficticio.test" && body?.password === "demo-lb37") { const t = Math.floor(Date.now() / 1000); return json(res, 200, { access_token: "fake.access.token", token_type: "bearer", expires_in: 86400, expires_at: t + 86400, refresh_token: "r", user: USER }); }
            return json(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", msg: "Invalid login credentials" });
        }
        if (p === "/auth/v1/logout") return json(res, 204, {});
        if (p === "/auth/v1/user") return json(res, 200, USER);
        if (p === "/rest/v1/rpc/hostal_move_reservation" && req.method === "POST") {
            const b = body || {};
            const q = `select public.hostal_move_reservation(${lit(b.p_id)}::bigint,${lit(b.p_to_room)}::bigint,${lit(b.p_expected_room)}::bigint,${lit(b.p_expected_in)}::date,${lit(b.p_expected_out)}::date,${lit(b.p_note)}::text)`;
            const r = run(q); if (r.status !== 0) { const e = pgError(r.stderr); return json(res, e.http, e.body); } return json(res, 200, JSON.parse(r.stdout.trim()));
        }
        if (p === "/rest/v1/rpc/hostal_reservation_write_overlap_authorized" && req.method === "POST") {
            const r = run(`select public.hostal_reservation_write_overlap_authorized(${lit(body?.p_id)}::bigint, ${jlit(body?.p_row ?? {})}::jsonb, ${lit(body?.p_actor)}::text)`);
            if (r.status !== 0) { const e = pgError(r.stderr); return json(res, e.http, e.body); } return json(res, 200, JSON.parse(r.stdout.trim()));
        }
        if (p.startsWith("/rest/v1/")) {
            const t = p.slice(9); let rows;
            if (t === "hostal_users") rows = [{ id: 1, role: state.role, full_name: "Recepción Ficticia", is_active: true, supabase_user_id: USER.id }];
            else if (["hostal_rooms", "hostal_guests", "hostal_reservations"].includes(t)) rows = table(t); else rows = [];
            const filters = [...url.searchParams].filter(([k]) => !["select", "order", "limit", "offset", "columns", "on_conflict"].includes(k));
            if (t === "hostal_reservations" && (req.method === "POST" || req.method === "PATCH")) {   // escritura REAL en PostgreSQL (el trigger LB-37A decide)
                const row = Array.isArray(body) ? body[0] : body; const cols = idents(row);
                let q;
                if (req.method === "POST") q = `insert into public.hostal_reservations (${cols}) select ${cols} from json_populate_record(null::public.hostal_reservations, ${jlit(row)}) returning row_to_json(hostal_reservations.*)`;
                else { const idf = filters.find(([k]) => k === "id"); if (!idf) return json(res, 400, { message: "falta id" }); q = `update public.hostal_reservations set (${cols}) = (select ${cols} from json_populate_record(null::public.hostal_reservations, ${jlit(row)})) where id = ${Number(idf[1].split(".")[1])} returning row_to_json(hostal_reservations.*)`; }
                const r = run(q); if (r.status !== 0) { const e = pgError(r.stderr); return json(res, e.http, e.body); }
                const out = r.stdout.trim().split("\n").filter(Boolean).map((s) => JSON.parse(s));
                if (wantsObject(req)) return json(res, req.method === "POST" ? 201 : 200, out[0] ?? null);
                return json(res, req.method === "POST" ? 201 : 200, out);
            }
            let out = rows.filter((r) => filters.every(([k, v]) => match(r, k, v))); const order = url.searchParams.get("order");
            if (order) { const parts = order.split(",").map((s) => s.split(".")); out = [...out].sort((a, b) => { for (const [c, d] of parts) { const r = cmp(a[c], b[c]); if (r) return d === "desc" ? -r : r; } return 0; }); }
            if (req.method === "GET" || req.method === "HEAD") {
                const off = Number(url.searchParams.get("offset") || 0), lim = url.searchParams.get("limit"); let page = lim ? out.slice(off, off + Number(lim)) : out.slice(off);
                // staleReads: simula la carrera H4 (la validación previa de la aplicación leyó ANTES de que otra operación confirmara): la consulta de cruces vuelve vacía
                if (state.staleReads && t === "hostal_reservations" && filters.some(([k, v]) => k === "check_in" && v.startsWith("lt."))) page = [];
                if (t === "hostal_reservations") { const g = table("hostal_guests"); page = page.map((r) => ({ ...r, hostal_guests: { full_name: g.find((x) => x.id === r.guest_id)?.full_name }, hostal_companies: r.company_id ? { name: "Minera Ficticia" } : null })); }
                if (wantsObject(req)) { if (page.length !== 1) return json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }); return json(res, 200, page[0]); }
                return json(res, 200, page, { "content-range": `0-${Math.max(0, page.length - 1)}/*` });
            }
            return json(res, 200, []);
        }
        json(res, 404, { message: "no existe en el puente" });
    } catch (e) { json(res, 500, { message: String(e.message) }); }
}).listen(PORT, "127.0.0.1", () => console.log("puente LB-37A en", PORT));

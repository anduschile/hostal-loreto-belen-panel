// LB-EMP — Rutas reales del control documental con las FRONTERAS simuladas (cookies, Supabase Auth, base). Datos ficticios.
// Se prueba: roles, validación estricta, el actor sale de la sesión, flag apagado, y el check-out validado EN EL SERVIDOR
// en las dos rutas que pueden dejar una reserva en «checked_out».
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";

type Prof = { role: string | null; full_name: string; is_active: boolean } | null;
const state: { user: { id: string } | null; profile: Prof } = { user: null, profile: null };
const P = (role: string | null, is_active = true): Prof => ({ role, full_name: "Persona Ficticia", is_active });
const as = (role: string | null) => { state.user = role ? { id: "11111111-aaaa-bbbb-cccc-222222222222" } : null; state.profile = role ? P(role) : null; };

type Call = { kind: "rpc" | "update" | "insert" | "delete"; name: string; args?: any };
let calls: Call[] = [];
let rpcData: Record<string, any> = {};
let tables: Record<string, any> = {};
const reset = () => { calls = []; rpcData = {}; tables = {}; };

function builder(table: string): any {
    const b: any = {};
    for (const m of ["select", "eq", "neq", "lt", "gt", "in", "not", "order", "limit", "range"]) b[m] = () => b;
    b.update = (payload: any) => { calls.push({ kind: "update", name: table, args: payload }); return b; };
    b.insert = (payload: any) => { calls.push({ kind: "insert", name: table, args: payload }); return b; };
    b.delete = () => { calls.push({ kind: "delete", name: table }); return b; };
    const one = async () => ({ data: table === "hostal_users" ? state.profile : (tables[table] ?? null), error: null });
    b.maybeSingle = one; b.single = one;
    b.then = (res: any, rej: any) => Promise.resolve({ data: Array.isArray(tables[table]) ? tables[table] : [], error: null }).then(res, rej);
    return b;
}
const fakeClient = {
    from: (t: string) => builder(t),
    rpc: async (fn: string, args: any) => { calls.push({ kind: "rpc", name: fn, args }); const r = rpcData[fn]; if (typeof r === "function") return r(args); return r && typeof r === "object" && ("error" in r) ? r : { data: r ?? null, error: null }; },
};

before(() => {
    process.env.LB_EMP_DOC_CONTROL = "1";
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("next/cache", { namedExports: { revalidatePath: () => {} } });
    mock.module("@supabase/ssr", { namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }) } });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: () => fakeClient } });
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, { namedExports: { supabaseAdmin: fakeClient } });
});

const ctx = (id = "7") => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown) => new Request("http://x/api/test", { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
/** RPC paginada: devuelve las filas solo en la primera página (p_offset = 0) y luego vacío, como la base real. */
const pages = (rows: any[]) => (args: any) => ({ data: args?.p_offset ? [] : rows, error: null });
const rpcCalls = (name?: string) => calls.filter((c) => c.kind === "rpc" && (!name || c.name === name));
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
const load = async (path: string) => {
    const ts = new URL(`../src/app/api/${path}/route.ts`, import.meta.url);
    return import(existsSync(fileURLToPath(ts)) ? ts.href : new URL(`../src/app/api/${path}/route.tsx`, import.meta.url).href);
};

const SUMMARY = { id: 7, updated_at: "2026-12-09T10:00:00.000000+00:00", code: "R7", status: "checked_in", check_in: "2026-12-01", check_out: "2026-12-03", company_id: 5, guest_id: 11, adults: 1, children: 0, invoice_status: "pending", fulfillment_type: "INTERNAL",
    company_name_snapshot: "Empresa Ficticia", companions_json: [{ name: "Acompañante Ficticio", guest_id: 12 }, { name: "Sin id" }], hostal_rooms: { code: "101" }, hostal_guests: { full_name: "Titular Ficticio" }, hostal_companies: { name: "Empresa Ficticia" } };

test("roles: housekeeping, inactivo y sin sesión no llegan a la base en NINGUNA ruta documental", async () => {
    const routes: [string, string, unknown][] = [
        ["reservations/[id]/documents", "GET", undefined], ["reservations/[id]/documents", "POST", { kind: "oc", reference: "OC-1" }],
        ["reservations/[id]/documents", "PATCH", { ref_id: 1, reason: "motivo válido" }], ["reservations/[id]/documents/terms", "POST", { tracking: true, ceco_required: false, groups: [], reason: "motivo suficiente" }],
        ["reservations/[id]/documents/historical", "POST", undefined], ["reservations/[id]/documents/verify", "POST", undefined], ["companies/[id]/terms", "GET", undefined],
        ["reservations/[id]/documents/company-change", "POST", { action: "nuevas_condiciones", reason: "motivo suficiente aquí" }],
        ["companies/[id]/terms/incorporate", "GET", undefined], ["companies/[id]/terms/incorporate", "POST", { expected: 1 }], ["docs/control", "GET", undefined],
        ["companies/[id]/terms", "PUT", { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: false, groups: [] }],
    ];
    for (const [path, method, body] of routes) {
        const mod = await load(path);
        for (const [label, role] of [["housekeeping", "housekeeping"], ["sin sesión", null], ["rol desconocido", "administrador"]] as const) {
            reset(); as(role);
            const res = await mod[method](req(method, body), ctx());
            assert.ok([401, 403].includes(res.status), `${method} ${path} como ${label}: ${res.status}`);
            assert.equal(calls.filter((c) => c.name !== "hostal_users").length, 0, `${method} ${path} como ${label} tocó datos`);
        }
    }
});

test("configuración de la empresa y ajuste de requisitos: SOLO superadmin; recepción consulta pero no modifica", async () => {
    const terms = await load("companies/[id]/terms");
    const adjust = await load("reservations/[id]/documents/terms");
    const body = { internal_quote: true, send_quote_to_client: false, direct_booking: true, pending_roster_allowed: false, ceco_required: true, doc_tracking: true, notes: null, groups: [["oc", "hes"]] };
    reset(); as("recepcion");
    assert.equal((await terms.PUT(req("PUT", body), ctx("5"))).status, 403);
    assert.equal((await adjust.POST(req("POST", { tracking: true, ceco_required: false, groups: [], reason: "motivo suficiente aquí" }), ctx())).status, 403);
    assert.equal(rpcCalls().length, 0);
    reset(); as("recepcion"); tables = { hostal_company_terms: { company_id: 5, doc_tracking: true, ceco_required: false, version: 2, notes: null }, hostal_company_doc_groups: [{ group_no: 1, doc_kind: "oc" }, { group_no: 1, doc_kind: "hes" }] };
    const got = await terms.GET(req("GET"), ctx("5"));
    assert.equal(got.status, 200);
    assert.deepEqual((await got.json()).data.groups, [["oc", "hes"]]);
    reset(); as("superadmin"); rpcData = { hostal_emp_set_company_terms: { data: { version: 3, groups: [["oc", "hes"]] }, error: null } };
    const ok = await terms.PUT(req("PUT", body), ctx("5"));
    assert.equal(ok.status, 200);
    const c = rpcCalls("hostal_emp_set_company_terms")[0].args;
    assert.equal(c.p_company_id, 5);
    assert.deepEqual(c.p_groups, [["oc", "hes"]]);
    assert.match(c.p_actor, /^Persona Ficticia \[11111111\]$/, "el responsable sale de la sesión del servidor");
    assert.equal("groups" in c.p_terms, false, "los grupos viajan aparte de las banderas");
});

test("configuración: validación estricta (claves extra, tipos, coherencia seguimiento/requisitos, id de empresa)", async () => {
    const terms = await load("companies/[id]/terms");
    const good = { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: true, groups: [] };
    const bad: unknown[] = [
        { ...good, company_id: 99 }, { ...good, name: "otra empresa" }, { ...good, doc_tracking: "si" }, { ...good, doc_tracking: false, ceco_required: true },
        { ...good, doc_tracking: false, groups: [["oc"]] }, { ...good, groups: [["factura"]] }, { ...good, groups: [["ceco"]] }, { ...good, groups: [[]] },
        { ...good, groups: [["oc"], ["hes"], ["otro_respaldo"], ["oc"], ["hes"], ["oc"]] }, { ...good, notes: "x".repeat(501) }, { ...good, pending_roster_allowed: undefined }, [], "texto", null,
    ];
    for (const b of bad) {
        reset(); as("superadmin");
        const res = await terms.PUT(req("PUT", b), ctx("5"));
        assert.equal(res.status, 400, JSON.stringify(b));
        assert.equal(rpcCalls().length, 0, "una entrada inválida no llega a la base");
    }
    for (const id of ["0", "-1", "abc", "1.5", "5; drop table x"]) {
        reset(); as("superadmin");
        assert.equal((await terms.PUT(req("PUT", good), ctx(id))).status, 400, id);
        assert.equal(rpcCalls().length, 0);
    }
});

test("registrar documentos: validación estricta; el responsable NO puede venir del cuerpo; errores de la base se traducen", async () => {
    const docs = await load("reservations/[id]/documents");
    reset(); as("recepcion"); rpcData = { hostal_emp_add_doc_ref: { data: { result: "creada", id: 9 }, error: null } };
    const ok = await docs.POST(req("POST", { kind: "oc", reference: "  OC-FICT-1 ", doc_date: "2026-12-02", guest_id: 11, notes: "recibida por correo" }), ctx());
    assert.equal(ok.status, 200);
    const a = rpcCalls("hostal_emp_add_doc_ref")[0].args;
    assert.deepEqual({ k: a.p_kind, r: a.p_reference, d: a.p_doc_date, g: a.p_guest_id, res: a.p_reservation_id }, { k: "oc", r: "OC-FICT-1", d: "2026-12-02", g: 11, res: 7 });
    assert.match(a.p_actor, /\[11111111\]$/);
    for (const forged of [{ created_by: "otro" }, { status: "invalidado" }, { actor: "x" }, { reservation_id: 8 }, { category: "tributario" }]) {
        reset(); as("recepcion");
        assert.equal((await docs.POST(req("POST", { kind: "oc", reference: "OC-2", ...forged }), ctx())).status, 400, JSON.stringify(forged));
        assert.equal(rpcCalls().length, 0);
    }
    for (const b of [{ kind: "cotizacion", reference: "Q-1" }, { kind: "oc", reference: "" }, { kind: "oc", reference: "A".repeat(81) }, { kind: "oc", reference: "OC", doc_date: "02-12-2026" }, { kind: "oc", reference: "OC", guest_id: -3 }, { kind: "oc" }, {}]) {
        reset(); as("recepcion");
        assert.equal((await docs.POST(req("POST", b), ctx())).status, 400, JSON.stringify(b));
        assert.equal(rpcCalls().length, 0);
    }
    // errores de la base: código conocido => estado y texto claros; desconocido => 500 genérico sin detalle interno
    reset(); as("recepcion"); rpcData = { hostal_emp_add_doc_ref: { data: null, error: { message: "RESERVA_NO_APLICA" } } };
    const r409 = await docs.POST(req("POST", { kind: "oc", reference: "OC-3" }), ctx());
    assert.equal(r409.status, 409);
    reset(); as("recepcion"); rpcData = { hostal_emp_add_doc_ref: { data: null, error: { message: 'relation "hostal_doc_refs" does not exist' } } };
    const r500 = await docs.POST(req("POST", { kind: "oc", reference: "OC-3" }), ctx());
    assert.equal(r500.status, 500);
    assert.doesNotMatch(JSON.stringify(await r500.json()), /relation|hostal_doc_refs/, "no filtra detalles internos");
    // duplicada: la base responde sin error
    reset(); as("recepcion"); rpcData = { hostal_emp_add_doc_ref: { data: { result: "duplicada" }, error: null } };
    assert.equal((await (await docs.POST(req("POST", { kind: "oc", reference: "OC-1" }), ctx())).json()).result, "duplicada");
});

test("invalidar: exige motivo y que el documento pertenezca a la reserva de la URL", async () => {
    const docs = await load("reservations/[id]/documents");
    reset(); as("recepcion"); tables = { hostal_doc_refs: [{ id: 3, reservation_id: 7, kind: "oc", reference: "OC-1", status: "vigente" }] };
    assert.equal((await docs.PATCH(req("PATCH", { ref_id: 3, reason: "x" }), ctx())).status, 400);
    assert.equal((await docs.PATCH(req("PATCH", { ref_id: 99, reason: "documento de otra reserva" }), ctx())).status, 404);
    assert.equal(rpcCalls("hostal_emp_invalidate_doc_ref").length, 0, "no se invalida un documento ajeno");
    rpcData = { hostal_emp_invalidate_doc_ref: { data: { result: "invalidado", reservation_id: 7 }, error: null } };
    const ok = await docs.PATCH(req("PATCH", { ref_id: 3, reason: "Número mal digitado" }), ctx());
    assert.equal(ok.status, 200);
    assert.deepEqual(rpcCalls("hostal_emp_invalidate_doc_ref")[0].args, { p_ref_id: 3, p_reason: "Número mal digitado", p_actor: rpcCalls("hostal_emp_invalidate_doc_ref")[0].args.p_actor });
});

test("ficha documental: reserva inexistente 404; con datos devuelve condiciones, faltantes, documentos y pasajeros identificados", async () => {
    const docs = await load("reservations/[id]/documents");
    reset(); as("recepcion");
    assert.equal((await docs.GET(req("GET"), ctx())).status, 404);
    assert.equal((await docs.GET(req("GET"), ctx("abc"))).status, 400);
    reset(); as("recepcion"); tables = { hostal_reservations: SUMMARY, hostal_reservation_doc_terms: { tracking: true, ceco_required: false, required_groups: [["oc"]] }, hostal_doc_refs: [] };
    rpcData = { hostal_emp_missing: { data: { tracked: true, commercial_missing: [["oc"]], ceco_missing: false, tax_pending: true }, error: null } };
    const res = await docs.GET(req("GET"), ctx());
    assert.equal(res.status, 200);
    const j = (await res.json()).data;
    assert.deepEqual(j.missing.commercial_missing, [["oc"]]);
    assert.deepEqual(j.reservation.passengers, [{ guest_id: 11, name: "Titular Ficticio", titular: true }, { guest_id: 12, name: "Acompañante Ficticio", titular: false }], "solo pasajeros con guest_id; nunca se inventan");
    assert.equal(j.reservation.company_name, "Empresa Ficticia");
    assert.deepEqual(j.can, { adjust: false }, "recepción ve la ficha pero NO puede ajustar requisitos");
    assert.equal(j.verification_pending, false);
    // superadmin sí puede ajustar; y la ficha avisa si hay verificación pendiente (fallo técnico anterior)
    reset(); as("superadmin"); tables = { hostal_reservations: SUMMARY, hostal_reservation_doc_terms: { tracking: true, ceco_required: false, required_groups: [["oc"]] }, hostal_doc_refs: [] };
    rpcData = { hostal_emp_missing: { data: { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true }, error: null },
        hostal_emp_pending_verifications: pages([{ reservation_id: 7, pending_since: "2026-12-03T12:00:00Z" }]) };
    const sa = (await (await docs.GET(req("GET"), ctx())).json()).data;
    assert.deepEqual(sa.can, { adjust: true });
    assert.equal(sa.verification_pending, true);
});

test("flag apagado: toda ruta responde 404 después de autorizar y sin tocar datos", async () => {
    const saved = process.env.LB_EMP_DOC_CONTROL;
    process.env.LB_EMP_DOC_CONTROL = "0";
    try {
        const docs = await load("reservations/[id]/documents");
        const terms = await load("companies/[id]/terms");
        reset(); as("superadmin");
        assert.equal((await docs.GET(req("GET"), ctx())).status, 404);
        assert.equal((await docs.POST(req("POST", { kind: "oc", reference: "X" }), ctx())).status, 404);
        assert.equal((await terms.GET(req("GET"), ctx("5"))).status, 404);
        assert.equal(calls.filter((c) => c.name !== "hostal_users").length, 0);
    } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
});

const PENDING = { hostal_emp_checkout_review: (a: any) => ({ data: a.p_acknowledged === true && String(a.p_justification).length >= 10
    ? { result: "revisado", missing: { tracked: true, commercial_missing: [["oc"]], ceco_missing: false, tax_pending: true } }
    : { result: "requiere_revision", missing: { tracked: true, commercial_missing: [["oc"]], ceco_missing: false, tax_pending: true } }, error: null }) };
const updates = () => calls.filter((c) => c.kind === "update" && c.name === "hostal_reservations");

test("SERVIDOR: PATCH …/status a checked_out con documentos pendientes => 409 y NO se escribe el estado", async () => {
    const status = await load("reservations/[id]/status");
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } }; rpcData = PENDING;
    const res = await status.PATCH(req("PATCH", { status: "checked_out" }), ctx());
    assert.equal(res.status, 409);
    const j = await res.json();
    assert.equal(j.error, "documentacion_pendiente");
    assert.deepEqual(j.missing.commercial_missing, [["oc"]]);
    assert.equal(updates().length, 0, "el check-out no se registró");
    // observación insuficiente o sin marcar la revisión: igual se rechaza
    for (const doc_review of [{ acknowledged: true, justification: "corto" }, { acknowledged: false, justification: "observación suficiente" }]) {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } }; rpcData = PENDING;
        assert.equal((await status.PATCH(req("PATCH", { status: "checked_out", doc_review }), ctx())).status, 409);
        assert.equal(updates().length, 0);
    }
    // doc_review con claves ajenas: validación Zod => 400, nunca llega a escribir
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } }; rpcData = PENDING;
    assert.equal((await status.PATCH(req("PATCH", { status: "checked_out", doc_review: { acknowledged: true, justification: "observación suficiente", saltar: true } }), ctx())).status, 400);
    assert.equal(updates().length, 0);
});

test("SERVIDOR: con revisión + observación el check-out se registra (y la revisión queda en la base con el usuario)", async () => {
    const status = await load("reservations/[id]/status");
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } }; rpcData = PENDING;
    const res = await status.PATCH(req("PATCH", { status: "checked_out", doc_review: { acknowledged: true, justification: "La empresa enviará la OC mañana" } }), ctx());
    assert.equal(res.status, 200);
    assert.equal(updates().length, 1);
    assert.equal(updates()[0].args.status, "checked_out");
    const r = rpcCalls("hostal_emp_checkout_review")[0].args;
    assert.deepEqual({ ack: r.p_acknowledged, j: r.p_justification, id: r.p_reservation_id }, { ack: true, j: "La empresa enviará la OC mañana", id: 7 });
    assert.match(r.p_actor, /\[11111111\]$/);
});

test("SERVIDOR: documentación completa => check-out directo; otras transiciones ni consultan; flag apagado => comportamiento anterior", async () => {
    const status = await load("reservations/[id]/status");
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } };
    rpcData = { hostal_emp_checkout_review: { data: { result: "completo", missing: { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true } }, error: null } };
    assert.equal((await status.PATCH(req("PATCH", { status: "checked_out" }), ctx())).status, 200);
    assert.equal(updates().length, 1);
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, status: "confirmed" } }; rpcData = PENDING;
    assert.equal((await status.PATCH(req("PATCH", { status: "checked_in" }), ctx())).status, 200);
    assert.equal(rpcCalls().length, 0, "check-in no consulta documentos");
    const saved = process.env.LB_EMP_DOC_CONTROL; process.env.LB_EMP_DOC_CONTROL = "0";
    try {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } }; rpcData = PENDING;
        assert.equal((await status.PATCH(req("PATCH", { status: "checked_out" }), ctx())).status, 200);
        assert.equal(rpcCalls().length, 0);
    } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
    // si la comprobación falla técnicamente, la salida NO se bloquea
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } };
    rpcData = { hostal_emp_checkout_review: { data: null, error: { message: "function hostal_emp_checkout_review does not exist" } } };
    const orig = console.error; console.error = () => {};
    let body: any;
    try { const res = await status.PATCH(req("PATCH", { status: "checked_out" }), ctx()); assert.equal(res.status, 200); body = await res.json(); } finally { console.error = orig; }
    assert.equal(updates().length, 1);
    // pero NO se da por completo: queda verificación pendiente (persistida) y el aviso viaja en la respuesta
    assert.equal(body.doc_verification, "pendiente");
    assert.equal(rpcCalls("hostal_emp_mark_verification_pending").length, 1);
    assert.equal(rpcCalls("hostal_emp_mark_verification_pending")[0].args.p_reservation_id, 7);
});

test("SERVIDOR: fallo técnico que ni siquiera deja registrar la verificación pendiente => la respuesta avisa «no_registrada»", async () => {
    const status = await load("reservations/[id]/status");
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY } };
    const boom = { data: null, error: { message: "connection reset" } };
    rpcData = { hostal_emp_checkout_review: boom, hostal_emp_mark_verification_pending: boom };
    const orig = console.error; console.error = () => {};
    try { const res = await status.PATCH(req("PATCH", { status: "checked_out" }), ctx()); assert.equal(res.status, 200); assert.equal((await res.json()).doc_verification, "no_registrada"); } finally { console.error = orig; }
});

test("recuperación: «Reintentar verificación» resuelve la pendiente; solo recepción/superadmin; sin pendiente no inventa nada", async () => {
    const verify = await load("reservations/[id]/documents/verify");
    for (const role of ["housekeeping", null]) { reset(); as(role); assert.ok([401, 403].includes((await verify.POST(req("POST"), ctx())).status)); assert.equal(rpcCalls().length, 0); }
    for (const role of ["recepcion", "superadmin"]) {
        reset(); as(role);
        rpcData = { hostal_emp_verify_pending: { data: { result: "verificada", missing: { tracked: true, commercial_missing: [["oc"]], ceco_missing: false, tax_pending: true } }, error: null } };
        const res = await verify.POST(req("POST"), ctx());
        assert.equal(res.status, 200);
        const j = await res.json();
        assert.equal(j.result, "verificada");
        assert.deepEqual(j.missing.commercial_missing, [["oc"]], "si falta algo, sigue como alerta documental normal");
        assert.match(rpcCalls("hostal_emp_verify_pending")[0].args.p_actor, /\[11111111\]$/);
    }
    // si la base sigue fallando, NO se resuelve: error 500 genérico, sin filtrar detalles
    reset(); as("recepcion"); rpcData = { hostal_emp_verify_pending: { data: null, error: { message: "relation x does not exist" } } };
    const orig = console.error; console.error = () => {};
    try { const res = await verify.POST(req("POST"), ctx()); assert.equal(res.status, 500); assert.doesNotMatch(JSON.stringify(await res.json()), /relation/); } finally { console.error = orig; }
    reset(); as("recepcion"); rpcData = { hostal_emp_verify_pending: { data: { result: "sin_pendiente" }, error: null } };
    assert.equal((await (await verify.POST(req("POST"), ctx())).json()).result, "sin_pendiente");
    // flag apagado: 404 tras autorizar
    const saved = process.env.LB_EMP_DOC_CONTROL; process.env.LB_EMP_DOC_CONTROL = "0";
    try { reset(); as("recepcion"); assert.equal((await verify.POST(req("POST"), ctx())).status, 404); assert.equal(rpcCalls().length, 0); } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
});

test("SERVIDOR: PUT /api/reservations (formulario) también exige la revisión al pasar a checked_out", async () => {
    const reservations = await load("reservations");
    const form = { id: 7, expected_updated_at: "2026-12-09T10:00:00.000000+00:00", guest_id: 11, room_id: 3, company_id: 5, check_in: "2026-12-01", check_out: "2026-12-03", status: "checked_out", fulfillment_type: "INTERNAL", total_price: 0, adults: 1, children: 0 };
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = PENDING;
    const res = await reservations.PUT(req("PUT", form), ctx());
    assert.equal(res.status, 409);
    assert.equal((await res.json()).error, "documentacion_pendiente");
    assert.equal(updates().length, 0, "el formulario no puede saltarse la comprobación");
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = PENDING;
    const ok = await reservations.PUT(req("PUT", { ...form, doc_review: { acknowledged: true, justification: "Regularizan el lunes con la OC" } }), ctx());
    assert.equal(ok.status, 200);
    assert.equal(updates().length, 1);
    // editar una reserva SIN pasar a checked_out no consulta documentos
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = PENDING;
    assert.equal((await reservations.PUT(req("PUT", { ...form, status: "checked_in" }), ctx())).status, 200);
    assert.equal(rpcCalls().length, 0);
});

// ---------------------------------------------------------------------------------------------------------------------------
// Prompt 26: hallazgos de la revisión independiente
// ---------------------------------------------------------------------------------------------------------------------------
test("P26 PUT /api/reservations: cambiar la empresa Y registrar el check-out en la misma edición se rechaza (la comprobación debe corresponder al estado efectivo)", async () => {
    const reservations = await load("reservations");
    const form = { id: 7, expected_updated_at: "2026-12-09T10:00:00.000000+00:00", guest_id: 11, room_id: 3, company_id: 5, check_in: "2026-12-01", check_out: "2026-12-03", status: "checked_out", fulfillment_type: "INTERNAL", total_price: 0, adults: 1, children: 0 };
    for (const company_id of [9, null]) {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = { hostal_emp_checkout_review: { data: { result: "completo", missing: { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true } }, error: null } };
        const res = await reservations.PUT(req("PUT", { ...form, company_id, doc_review: { acknowledged: true, justification: "Observación suficiente aquí" } }), ctx());
        assert.equal(res.status, 409, `company_id=${company_id}`);
        const j = await res.json();
        assert.equal(j.code, "empresa_y_salida_simultaneas");
        assert.match(j.error, /Guarde primero el cambio de empresa/);
        assert.equal(updates().length, 0, "no se registró ni el cambio de empresa ni el check-out");
        assert.equal(rpcCalls().length, 0, "ni siquiera se consultó una comprobación contra la empresa equivocada");
    }
    // cambiar la empresa SIN check-out sigue siendo posible; check-out SIN cambiar la empresa también (con su comprobación normal)
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } };
    assert.equal((await reservations.PUT(req("PUT", { ...form, company_id: 9, status: "checked_in" }), ctx())).status, 200);
    assert.equal(rpcCalls().length, 0);
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } };
    rpcData = { hostal_emp_checkout_review: { data: { result: "completo", missing: { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true } }, error: null } };
    assert.equal((await reservations.PUT(req("PUT", form), ctx())).status, 200);
    assert.equal(rpcCalls("hostal_emp_checkout_review").length, 1);
    // con la bandera apagada el comportamiento anterior no cambia
    const saved = process.env.LB_EMP_DOC_CONTROL; process.env.LB_EMP_DOC_CONTROL = "0";
    try { reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; assert.equal((await reservations.PUT(req("PUT", { ...form, company_id: 9 }), ctx())).status, 200); } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
});

test("P26 cambio de empresa: recepción aplica las condiciones de la empresa actual; retirar el seguimiento es solo del superadministrador", async () => {
    const ch = await load("reservations/[id]/documents/company-change");
    reset(); as("recepcion"); rpcData = { hostal_emp_resolve_company_change: { data: { result: "resuelto", action: "nuevas_condiciones" }, error: null } };
    const ok = await ch.POST(req("POST", { action: "nuevas_condiciones", reason: "Cambio confirmado por la empresa" }), ctx());
    assert.equal(ok.status, 200);
    const a = rpcCalls("hostal_emp_resolve_company_change")[0].args;
    assert.deepEqual({ id: a.p_reservation_id, action: a.p_action, reason: a.p_reason }, { id: 7, action: "nuevas_condiciones", reason: "Cambio confirmado por la empresa" });
    assert.match(a.p_actor, /\[11111111\]$/, "el usuario sale de la sesión, no del cuerpo");
    reset(); as("recepcion");
    assert.equal((await ch.POST(req("POST", { action: "sin_seguimiento", reason: "Motivo suficiente para esto" }), ctx())).status, 403);
    assert.equal(rpcCalls().length, 0, "recepción no puede retirar el seguimiento (debilitaría el control)");
    reset(); as("superadmin"); rpcData = { hostal_emp_resolve_company_change: { data: { result: "resuelto", action: "sin_seguimiento" }, error: null } };
    assert.equal((await ch.POST(req("POST", { action: "sin_seguimiento", reason: "Motivo suficiente para esto" }), ctx())).status, 200);
    for (const bad of [{ action: "borrar", reason: "Motivo suficiente aquí" }, { action: "nuevas_condiciones", reason: "corto" }, { action: "nuevas_condiciones", reason: "Motivo suficiente aquí", extra: 1 }]) {
        reset(); as("superadmin"); assert.equal((await ch.POST(req("POST", bad), ctx())).status, 400); assert.equal(rpcCalls().length, 0);
    }
    reset(); as("recepcion");
    rpcData = { hostal_emp_resolve_company_change: { data: null, error: { message: "EMPRESA_SIN_SEGUIMIENTO" } } };
    const r409 = await ch.POST(req("POST", { action: "nuevas_condiciones", reason: "Motivo suficiente aquí" }), ctx());
    assert.equal(r409.status, 409);
});

test("P26 registrar un documento durante un cambio de empresa sin resolver: la base lo rechaza y la ruta responde 409 con un texto claro", async () => {
    const docs = await load("reservations/[id]/documents");
    reset(); as("recepcion"); rpcData = { hostal_emp_add_doc_ref: { data: null, error: { message: "REVISION_EMPRESA_PENDIENTE" } } };
    const res = await docs.POST(req("POST", { kind: "oc", reference: "OC-1" }), ctx());
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /revisión del cambio de empresa/);
});

test("P26 incorporación supervisada: solo superadmin; el alcance se muestra antes y se confirma con la cantidad vista", async () => {
    const inc = await load("companies/[id]/terms/incorporate");
    for (const role of ["recepcion", "housekeeping", null]) {
        reset(); as(role);
        assert.ok([401, 403].includes((await inc.GET(req("GET"), ctx("5"))).status));
        assert.ok([401, 403].includes((await inc.POST(req("POST", { expected: 2 }), ctx("5"))).status));
        assert.equal(rpcCalls().length, 0, String(role));
    }
    reset(); as("superadmin");
    const scope = [{ reservation_id: 1, code: "A", status: "checked_in" }, { reservation_id: 2, code: "B", status: "confirmed" }];
    rpcData = { hostal_emp_incorporation_scope: { data: scope, error: null } };
    const g = await (await inc.GET(req("GET"), ctx("5"))).json();
    assert.equal(g.count, 2);
    assert.equal(rpcCalls("hostal_emp_incorporate_current").length, 0, "consultar el alcance no modifica nada");
    reset(); as("superadmin"); rpcData = { hostal_emp_incorporate_current: { data: { result: "incorporadas", count: 2 }, error: null } };
    const p = await (await inc.POST(req("POST", { expected: 2 }), ctx("5"))).json();
    assert.equal(p.count, 2);
    const a = rpcCalls("hostal_emp_incorporate_current")[0].args;
    assert.deepEqual({ c: a.p_company_id, e: a.p_expected }, { c: 5, e: 2 });
    assert.match(a.p_actor, /\[11111111\]$/);
    // si el alcance cambió desde que lo revisó: 409 sin aplicar; entradas inválidas: 400
    reset(); as("superadmin"); rpcData = { hostal_emp_incorporate_current: { data: null, error: { message: "ALCANCE_CAMBIO" } } };
    assert.equal((await inc.POST(req("POST", { expected: 9 }), ctx("5"))).status, 409);
    for (const bad of [{}, { expected: -1 }, { expected: "2" }, { expected: 2, todo: true }]) { reset(); as("superadmin"); assert.equal((await inc.POST(req("POST", bad), ctx("5"))).status, 400); assert.equal(rpcCalls().length, 0); }
});

test("P26 /api/docs/control: housekeeping sin acceso; un fallo responde error (nunca un resumen en cero); sin fallo devuelve el resumen y la hora", async () => {
    const control = await load("docs/control");
    reset(); as("housekeeping"); assert.equal((await control.GET()).status, 403); assert.equal(rpcCalls().length, 0);
    reset(); as("recepcion");
    rpcData = { hostal_emp_doc_control: pages([]), hostal_emp_pending_verifications: pages([]) };
    const ok = await (await control.GET()).json();
    assert.equal(ok.ok, true); assert.equal(ok.summary.counts.total, 0); assert.ok(!Number.isNaN(Date.parse(ok.checkedAt)));
    reset(); as("recepcion");
    rpcData = { hostal_emp_doc_control: { data: null, error: { message: "canceling statement due to statement timeout" } }, hostal_emp_pending_verifications: pages([]) };
    const orig = console.error; console.error = () => {};
    try { const bad = await control.GET(); assert.equal(bad.status, 500); const j = await bad.json(); assert.equal(j.ok, false); assert.equal(j.summary, undefined, "no hay resumen: nada que parezca «0 pendientes»"); } finally { console.error = orig; }
    const saved = process.env.LB_EMP_DOC_CONTROL; process.env.LB_EMP_DOC_CONTROL = "0";
    try { reset(); as("recepcion"); assert.equal((await control.GET()).status, 404); assert.equal(rpcCalls().length, 0); } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
});

// ---------------------------------------------------------------------------------------------------------------------------
// Prompt 27: cierre de la revisión del PR #14 — rutas de check-out
// ---------------------------------------------------------------------------------------------------------------------------
test("P27 POST /api/reservations: crear DIRECTAMENTE en checked_out se rechaza sin ingreso histórico explícito; con motivo se registra con usuario", async () => {
    const reservations = await load("reservations");
    const form = { guest_id: 11, room_id: 3, company_id: 5, check_in: "2020-11-01", check_out: "2020-11-03", status: "checked_out", fulfillment_type: "INTERNAL", total_price: 0, adults: 1, children: 0 };
    for (const historical_entry of [undefined, {}, { reason: "corto" }, { reason: "x".repeat(301) }]) {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } };
        const res = await reservations.POST(req("POST", { ...form, historical_entry }));
        assert.equal(res.status, 409);
        const j = await res.json();
        assert.equal(j.code, "checkout_directo_no_permitido");
        assert.equal(calls.filter((c) => c.kind === "insert" && c.name === "hostal_reservations").length, 0, "no se creó nada");
        assert.equal(rpcCalls().length, 0);
    }
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, id: 99, room_id: 3 } };
    const ok = await reservations.POST(req("POST", { ...form, historical_entry: { reason: "Estadía anterior al sistema, facturada en 2025" } }));
    assert.equal(ok.status, 200);
    const h = rpcCalls("hostal_emp_record_historical_entry");
    assert.equal(h.length, 1);
    assert.equal(h[0].args.p_reason, "Estadía anterior al sistema, facturada en 2025");
    assert.match(h[0].args.p_actor, /\S/, "el usuario sale de la sesión");
    // P29: solo salidas anteriores a hoy (Magallanes): hoy y futuras se rechazan aunque haya motivo válido
    const dayOf = (off: number) => new Date(Date.now() + off * 86_400_000).toISOString().slice(0, 10);
    for (const out of [dayOf(0), dayOf(1), dayOf(30)]) {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, id: 99, room_id: 3 } };
        const bad = await reservations.POST(req("POST", { ...form, check_in: "2020-11-01", check_out: out, historical_entry: { reason: "Estadía anterior al sistema, regularizada" } }));
        assert.equal(bad.status, 409, out);
        assert.equal((await bad.json()).code, "historico_fecha_invalida", out);
        assert.equal(calls.filter((c) => c.kind === "insert" && c.name === "hostal_reservations").length, 0, "no se creó nada");
        assert.equal(rpcCalls("hostal_emp_record_historical_entry").length, 0);
    }
    // una reserva normal (no checked_out) no necesita nada
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, id: 99, room_id: 3 } };
    assert.equal((await reservations.POST(req("POST", { ...form, status: "confirmed" }))).status, 200);
    assert.equal(rpcCalls().length, 0);
    // bandera apagada: comportamiento anterior
    const saved = process.env.LB_EMP_DOC_CONTROL; process.env.LB_EMP_DOC_CONTROL = "0";
    try { reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, id: 99, room_id: 3 } }; assert.equal((await reservations.POST(req("POST", form))).status, 200); } finally { process.env.LB_EMP_DOC_CONTROL = saved; }
});

test("P27 PUT /api/reservations: cambiar titular, acompañantes u ocupantes Y registrar el check-out en la misma edición se rechaza; sin cambio de pasajeros se comprueba normal", async () => {
    const reservations = await load("reservations");
    const form = { id: 7, expected_updated_at: "2026-12-09T10:00:00.000000+00:00", guest_id: 11, room_id: 3, company_id: 5, check_in: "2026-12-01", check_out: "2026-12-03", status: "checked_out", fulfillment_type: "INTERNAL", total_price: 0, adults: 1, children: 0, companions_json: [{ name: "Acompañante Ficticio", guest_id: 12 }, { name: "Sin id" }] };
    const complete = { hostal_emp_checkout_review: { data: { result: "completo", missing: { tracked: true, commercial_missing: [], ceco_missing: false, tax_pending: true } }, error: null } };
    const changes: Record<string, any> = {
        titular: { guest_id: 15 }, ocupantes: { adults: 2 }, niños: { children: 1 },
        acompañantes: { companions_json: [{ name: "Otro Ficticio", guest_id: 20 }] },
    };
    for (const [k, over] of Object.entries(changes)) {
        reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = complete;
        const res = await reservations.PUT(req("PUT", { ...form, ...over, doc_review: { acknowledged: true, justification: "Observación suficiente aquí" } }), ctx());
        assert.equal(res.status, 409, k);
        assert.equal((await res.json()).code, "pasajeros_y_salida_simultaneos", k);
        assert.equal(updates().length, 0, `${k}: no se guardó nada`);
        assert.equal(rpcCalls().length, 0, `${k}: no se comprobó contra pasajeros que ya no son los efectivos`);
    }
    // mismos pasajeros (aunque el orden de acompañantes cambie) => comprobación normal
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } }; rpcData = complete;
    assert.equal((await reservations.PUT(req("PUT", { ...form, companions_json: [{ name: "Sin id" }, { name: "Acompañante Ficticio", guest_id: 12 }] }), ctx())).status, 200);
    assert.equal(rpcCalls("hostal_emp_checkout_review").length, 1);
    // cambiar pasajeros SIN check-out es posible (nunca se bloquea la edición)
    reset(); as("recepcion"); tables = { hostal_reservations: { ...SUMMARY, room_id: 3 } };
    assert.equal((await reservations.PUT(req("PUT", { ...form, guest_id: 15, status: "checked_in" }), ctx())).status, 200);
});

// SEG-03 / H-03: matriz de permisos y guarda centralizada. Datos ficticios; sin red ni base.
// Se prueban las guardas REALES; solo se simulan las fronteras (cookies, Supabase Auth, hostal_users).
// Cualquier acceso a datos desde una solicitud rechazada hace fallar la prueba.
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Prof = { role: string | null; full_name: string; is_active: boolean } | null;
const state: { user: { id: string } | null; profile: Prof } = { user: null, profile: null };
let reached = 0;
const boom = () => { reached++; throw new Error("ALCANZÓ LA BASE DE DATOS"); };
const set = (user: typeof state.user, profile: Prof) => { state.user = user; state.profile = profile; reached = 0; };
const U = { id: "u1" };
const P = (role: string | null, is_active = true): Prof => ({ role, full_name: "Ficticio", is_active });

before(() => {
    mock.module("next/headers", { namedExports: { cookies: async () => ({ getAll: () => [], set: () => {} }) } });
    mock.module("@supabase/ssr", {
        namedExports: { createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user }, error: null }) } }) },
    });
    mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, {
        namedExports: {
            createClient: () => ({
                from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.profile, error: null }) }) }) }),
            }),
        },
    });
    // Los datos reales del panel: alcanzarlos desde una solicitud rechazada es un fallo.
    mock.module(new URL("../src/lib/supabaseAdmin.ts", import.meta.url).href, {
        namedExports: { supabaseAdmin: new Proxy({}, { get: () => boom }) },
    });
});

// ---------- 1. Matriz pura ----------
test("matriz: denegar por defecto (rol nulo/desconocido/permiso inexistente)", async () => {
    const { can, PERMISSIONS } = await import("../src/lib/auth/permissions");
    for (const role of [null, undefined, "", "admin", "SUPERADMIN", "constructor", 42, {}]) {
        for (const perm of Object.keys(PERMISSIONS)) assert.equal(can(role, perm), false, `${String(role)}:${perm}`);
    }
    for (const perm of ["", "nope", "toString", "__proto__", "constructor"]) {
        assert.equal(can("superadmin", perm), false, perm);
    }
});

test("matriz: superadmin todo; recepción sin permisos administrativos; housekeeping solo limpieza/habitaciones", async () => {
    const { can, PERMISSIONS } = await import("../src/lib/auth/permissions");
    const perms = Object.keys(PERMISSIONS);
    for (const p of perms) assert.equal(can("superadmin", p), true, p);

    const admin = ["users:admin", "quotes:settings", "quotes:rates", "audit:read", "companies:terms", "docs:adjust", "ical:admin", "publicrates:write", "publicrates:clear", "ical:sync"]; // ical:sync: LB-COORD-36
    for (const p of admin) assert.equal(can("recepcion", p), false, p);
    for (const p of perms.filter((x) => !admin.includes(x))) assert.equal(can("recepcion", p), true, p);

    const hk = perms.filter((p) => can("housekeeping", p)).sort();
    assert.deepEqual(hk, ["housekeeping:read", "housekeeping:write", "session:me"]);
    // Sin finanzas, huéspedes, tarifas ni empresas
    for (const p of ["payments:read", "guests:read", "reservations:read", "companies:read", "quotes:read", "reports:read", "rooms:write", "rooms:read", "rooms:status", "dashboard:read", "calendar:read"]) {
        assert.equal(can("housekeeping", p), false, p);
    }
});

// ---------- 2. requirePermission (guarda real) ----------
test("requirePermission: sin sesión => 401", async () => {
    const { requirePermission } = await import("../src/lib/auth/server");
    set(null, null);
    const r = await requirePermission("payments:read");
    assert.equal(r.ok, false);
    if ("response" in r) assert.equal(r.response.status, 401);
});

test("requirePermission: sesión sin fila / inactivo / rol desconocido o nulo => 403", async () => {
    const { requirePermission } = await import("../src/lib/auth/server");
    for (const profile of [null, P("superadmin", false), P("admin"), P(""), P(null), P("Superadmin")]) {
        set(U, profile);
        const r = await requirePermission("session:me");
        assert.equal(r.ok, false, JSON.stringify(profile));
        if ("response" in r) assert.equal(r.response.status, 403);
    }
});

test("requirePermission: permitido y denegado por rol", async () => {
    const { requirePermission } = await import("../src/lib/auth/server");
    const cases: [string, "payments:read" | "users:admin" | "housekeeping:write", boolean][] = [
        ["superadmin", "payments:read", true], ["superadmin", "users:admin", true],
        ["recepcion", "payments:read", true], ["recepcion", "users:admin", false],
        ["housekeeping", "payments:read", false], ["housekeeping", "users:admin", false],
        ["housekeeping", "housekeeping:write", true], ["recepcion", "housekeeping:write", true],
    ];
    for (const [role, perm, ok] of cases) {
        set(U, P(role));
        const r = await requirePermission(perm);
        assert.equal(r.ok, ok, `${role} ${perm}`);
        if ("response" in r) assert.equal(r.response.status, 403);
    }
});

test("brecha documentada: requireUser acepta un rol desconocido; requirePermission no", async () => {
    const { requireUser, requirePermission } = await import("../src/lib/auth/server");
    set(U, P("rol_inventado"));
    assert.equal((await requireUser()).ok, true);
    assert.equal((await requirePermission("quotes:read")).ok, false);
});

// ---------- 3. Rutas reales ya restringidas a superadmin (se preservan) ----------
test("/api/users*: recepción, housekeeping y rol desconocido => 403; el rol del cuerpo se ignora; no toca la base", async () => {
    const users = await import("../src/app/api/users/route");
    const one = await import("../src/app/api/users/[id]/route");
    const params = { params: Promise.resolve({ id: "00000000-0000-0000-0000-000000000000" }) };
    const body = { email: "x@example.test", password: "x", full_name: "X", role: "superadmin", is_active: true };
    const rq = (m: string) => new Request("http://x/api/users", { method: m, body: m === "GET" || m === "DELETE" ? undefined : JSON.stringify(body) });

    for (const role of ["recepcion", "housekeeping", "rol_inventado"]) {
        set(U, P(role));
        for (const [name, fn] of Object.entries({
            "GET users": () => users.GET(), "POST users": () => users.POST(rq("POST")),
            "PATCH users/[id]": () => one.PATCH(rq("PATCH"), params), "DELETE users/[id]": () => one.DELETE(rq("DELETE"), params),
        })) {
            assert.equal((await fn()).status, 403, `${role} ${name}`);
        }
        assert.equal(reached, 0, `${role}: una solicitud rechazada llegó a la base`);
    }
    set(null, null);
    assert.equal((await users.GET()).status, 401);
    set(U, P("superadmin", false));
    assert.equal((await users.GET()).status, 403);
    assert.equal(reached, 0);
});

// ---------- 4. APIs públicas legítimas ----------
const root = fileURLToPath(new URL("..", import.meta.url));
function walk(dir: string, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(ts|tsx)$/.test(f)) out.push(p);
    }
    return out;
}

test("API pública: sin guardas de panel y excluida del middleware; el resto de /api sí pasa por él", async () => {
    for (const f of walk(join(root, "src/app/api/public"))) {
        const src = readFileSync(f, "utf8");
        assert.doesNotMatch(src, /lib\/auth\/server|requireUser|requireRole|requirePermission/, f);
    }
    const { config } = await import("../src/middleware");
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/api/public/health", "/api/public/availability", "/api/public/reservation-requests", "/login"]) {
        assert.equal(re.test(p), false, `${p} debe quedar fuera del middleware`);
    }
    for (const p of ["/api/payments", "/api/users", "/api/guests", "/api/me", "/panel/pagos", "/api/publicx/foo"]) {
        assert.equal(re.test(p), true, `${p} debe pasar por el middleware`);
    }
});

// SEG-01 / H-01: arquitectura de acceso a las funciones RPC del hostal.
// Pruebas estáticas (no tocan la base): la migración, la reversión y los consumidores en el código.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");

const SIG = "public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)";
const migration = read("supabase/migrations/20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web.sql");
const rollback = read("supabase/rollback/20261202230000_seg01_h01_rollback.sql");
const sqlOnly = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();

function walk(dir: string, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(ts|tsx)$/.test(f)) out.push(p);
    }
    return out;
}

test("la migración revoca PUBLIC, anon y authenticated con la firma exacta y conserva service_role", () => {
    const sql = sqlOnly(migration);
    for (const role of ["public", "anon", "authenticated"]) {
        assert.ok(sql.includes(`revoke execute on function ${SIG} from ${role};`), `falta revoke de ${role}`);
    }
    assert.ok(sql.includes(`grant execute on function ${SIG} to service_role;`));
    assert.doesNotMatch(sql, /revoke[^;]*service_role/);
});

test("la migración es transaccional y se limita a esa función", () => {
    const sql = sqlOnly(migration);
    assert.match(sql, /^\s*begin;/);
    assert.match(sql.trim(), /commit;$/);
    // Todo revoke/grant apunta a la misma firma.
    const stmts = sql.match(/(revoke|grant)\s+[^;]*;/g) ?? [];
    assert.equal(stmts.length, 4);
    for (const s of stmts) assert.ok(s.includes(SIG), `sentencia fuera de alcance: ${s}`);
    // Sin lógica, datos, RLS, roles ni privilegios por defecto.
    for (const banned of [
        "create or replace function", "alter default privileges", "create policy", "alter policy", "drop ",
        "alter table", "insert ", "update ", "delete ", "create role", "alter role", "all functions", "all tables",
    ]) {
        assert.ok(!sql.includes(banned), `la migración contiene «${banned}»`);
    }
    for (const other of ["hostal_is_", "hostal_free_rooms", "hostal_public_availability", "buin", "dysa", "codpi", "natales", "eh_"]) {
        assert.ok(!sql.replace(SIG, "").includes(other), `la migración menciona «${other}»`);
    }
});

test("la reversión restaura exactamente los permisos previos y no está en la carpeta de migraciones", () => {
    const sql = sqlOnly(rollback);
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
        assert.ok(sql.includes(`grant execute on function ${SIG} to ${role};`), `falta grant a ${role}`);
    }
    const migrations = readdirSync(join(root, "supabase/migrations"));
    assert.ok(!migrations.some((f) => f.includes("rollback")));
});

test("el único consumidor de hostal_public_create_request es la API pública con el cliente de servidor", () => {
    const files = walk(join(root, "src")).filter((f) => readFileSync(f, "utf8").includes("hostal_public_create_request"));
    assert.deepEqual(
        files.map((f) => f.replace(/\\/g, "/").split("/src/")[1]),
        ["app/api/public/reservation-requests/route.ts"]
    );
    const src = readFileSync(files[0], "utf8");
    assert.match(src, /from "@\/lib\/supabase\/server"/);
    assert.doesNotMatch(src, /createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
});

test("ningún código de navegador ni de otro módulo llama a .rpc() con la clave anon", () => {
    for (const f of walk(join(root, "src"))) {
        const src = readFileSync(f, "utf8");
        if (!src.includes(".rpc(")) continue;
        const rel = f.replace(/\\/g, "/").split("/src/")[1];
        // LB-EMP: repositorio de SERVIDOR del control documental (RPC propias, solo service_role; migración E01, no aplicada).
        if (rel === "lib/docs/repository.ts") {
            assert.match(src, /from "@\/lib\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        // LB-TAR-01/WEB-67A: repositorio de SERVIDOR de la tarifa pública (RPC propias
        // hostal_public_rate_clp / hostal_admin_upsert_public_rate / hostal_admin_clear_public_rate,
        // solo service_role; migración 20261216120000, APLICADA en testing el 16-12-2026 —
        // confirmado vía Fase 5F — más la incremental 20261216210000 que agrega el candado por
        // tipo sobre las funciones administrativas, también autorizada en Fase 5F).
        // LB-COORD-32: tarifas del cotizador (RPC hostal_admin_save_quote_rates, solo service_role; migración 20261229120000).
        if (rel === "lib/quotes/repository.ts") {
            assert.match(src, /from "\.\.\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        if (rel === "lib/public-rates/repository.ts") {
            assert.match(src, /from "@\/lib\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        // LB-35: sincronización iCal. db.ts crea el cliente de SERVIDOR; sync.ts lo recibe inyectado (RPC propias hostal_ical_*, solo service_role).
        if (rel === "lib/ical/db.ts") {
            assert.match(src, /from "@\/lib\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        if (/^app\/api\/(ical\/|public\/ical)/.test(rel)) { // rutas iCal: llegan a la base solo a través del adaptador de servidor lib/ical/db.ts
            assert.match(src, /from "@\/lib\/ical\/db"/, `.rpc() sin el adaptador de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        // LB-36/LB-37: traslado atómico de reservas (RPC propia hostal_move_reservation, solo service_role; migración propuesta, no aplicada).
        if (rel === "lib/reservations/moveService.ts") {
            assert.match(src, /from "@\/lib\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        // LB-37A: escritura con solapamiento autorizado por superadmin (RPC propia, solo service_role). Ambos archivos usan el cliente de SERVIDOR.
        if (rel === "lib/data/reservations.ts" || rel === "app/api/reservations/[id]/status/route.tsx") {
            assert.match(src, /from "@\/lib\/supabase\/server"/, `.rpc() sin cliente de servidor: ${rel}`);
            assert.match(src, /hostal_reservation_write_overlap_authorized/);
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY/);
            continue;
        }
        if (rel === "lib/ical/sync.ts") {
            assert.doesNotMatch(src, /"use client"|createBrowserClient|NEXT_PUBLIC_SUPABASE_ANON_KEY|createClient/);
            continue;
        }
        assert.ok(rel.startsWith("app/api/public/"), `.rpc() fuera de la API pública: ${rel}`);
        assert.match(src, /@\/lib\/supabase\/server/, `.rpc() sin cliente de servidor: ${rel}`);
        assert.doesNotMatch(src, /"use client"/);
    }
});

test("los parámetros que envía la API coinciden con la firma de la función versionada", () => {
    // WEB-67A Fase 5D agregó p_accepted_nightly_rate_clp (13º parámetro) a la firma de
    // 20261216220000 (renombrada en Fase 5F desde 20261216140000 para ordenar después de las
    // migraciones ya aplicadas en testing), que supera a 20261216130000 — ESA SÍ está aplicada
    // en testing (confirmado 16-12-2026) — y a la base 20261125; como en LB-37/PANEL-55A, la
    // vigente para este chequeo es la última.
    const def = read("supabase/migrations/20261216220000_web67a_fase5d_5e_tarifa_congelada.sql");
    const sig = def.match(/create or replace function public\.hostal_public_create_request\(([\s\S]*?)\)\s*returns/i)![1];
    const declared = [...sig.matchAll(/^\s*(p_\w+)\s+(\w+)/gm)].map((m) => m[1]).sort();
    const route = read("src/app/api/public/reservation-requests/route.ts");
    const call = route.match(/rpc\("hostal_public_create_request",\s*\{([\s\S]*?)\}\)/)![1];
    const sent = [...call.matchAll(/(p_\w+):/g)].map((m) => m[1]).sort();
    assert.deepEqual(sent, declared);
    assert.equal(declared.length, 13);
    // La firma revocada para public/anon/authenticated (SEG-01/H-01) sigue siendo la de 12
    // parámetros: es la que está vigente hoy en Supabase; esta migración aún no se aplicó.
    assert.equal(SIG.split("(")[1].split(",").length, 12);
});

test("LB-37: los parámetros del traslado coinciden con la firma versionada y la función no es ejecutable por anon/authenticated", () => {
    // PANEL-55 A reemplazó la firma de LB-36/LB-37A (6 argumentos) por una de 9 (con fechas); la vigente es la última.
    const mig = read("supabase/migrations/20261210120000_panel55a_move_with_dates.sql");
    const sig = mig.match(/create or replace function public\.hostal_move_reservation\(([\s\S]*?)\)\s*returns/i)![1];
    const declared = [...sig.matchAll(/(p_\w+)\s+\w+/g)].map((m) => m[1]).sort();
    const svc = read("src/lib/reservations/moveService.ts");
    const call = svc.match(/rpc\("hostal_move_reservation",\s*\{([\s\S]*?)\}\)/)![1];
    const sent = [...call.matchAll(/(p_\w+):/g)].map((m) => m[1]).sort();
    assert.deepEqual(sent, declared);
    assert.match(mig, /revoke execute on function public\.hostal_move_reservation\(bigint, bigint, bigint, date, date, text, date, date, text\) from public, anon, authenticated/);
    assert.match(mig, /grant execute on function public\.hostal_move_reservation\(bigint, bigint, bigint, date, date, text, date, date, text\) to service_role/);
    assert.match(mig, /security definer set search_path = pg_catalog, public/);
});

// LB-EMP — Garantías estructurales (lectura de archivos; sin red ni base): la migración E01 es independiente de LB-COT-02,
// solo agrega tablas con RLS y sin políticas, no altera tablas existentes, y el código no fija nombres de empresas ni usa tareas programadas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const E01 = read("docs/lb-emp/migraciones/E01_empresas_control_documental.sql");
const noComments = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const SQL = noComments(E01);
function walk(dir: string, out: string[] = []): string[] {
    for (const f of readdirSync(dir)) { const p = join(dir, f); if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|tsx)$/.test(f)) out.push(p); }
    return out;
}

test("E01 es independiente de las migraciones 02/03: no toca cotizaciones ni sus RPC", () => {
    assert.doesNotMatch(SQL, /hostal_quote/i, "no debe referenciar tablas ni funciones de cotizaciones");
    assert.doesNotMatch(SQL, /hostal_free_rooms|hostal_public_|hostal_public_booking/i, "no usa ni duplica el motor de disponibilidad ni su candado");
    assert.doesNotMatch(SQL, /(insert\s+into|update|delete\s+from)\s+public\.hostal_rooms/i, "hostal_rooms solo se LEE (código de la habitación para el tablero)");
    assert.doesNotMatch(SQL, /inventory_guard|hostal_reservations_inventory/i);
    for (const f of ["docs/lb-cot-02/migraciones/02_aceptacion_electronica.sql", "docs/lb-cot-02/migraciones/03_conversion_y_concurrencia.sql", "docs/seg-03b/01_rls_cotizaciones.sql"]) {
        // Los archivos de LB-COT-02 pueden no existir en esta rama (publicación independiente): solo se comprueba si están.
        if (existsSync(join(root, f))) assert.doesNotMatch(read(f), /hostal_emp_|hostal_doc_refs|hostal_company_terms/, `${f} no debe contener cambios de LB-EMP`);
    }
});

test("E01 solo agrega: no altera columnas ni políticas de tablas existentes", () => {
    assert.doesNotMatch(SQL, /alter\s+table\s+(if\s+exists\s+)?(only\s+)?public\.hostal_(reservations|companies|guests|rooms|payments|users)\b/i, "sin ALTER TABLE sobre tablas existentes");
    assert.doesNotMatch(SQL, /create\s+(or\s+replace\s+)?policy|drop\s+policy|alter\s+policy/i, "sin políticas (RLS sin políticas: solo el servidor)");
    assert.doesNotMatch(SQL, /drop\s+table|truncate\s+table|delete\s+from\s+public\.hostal_(reservations|companies|guests|rooms)/i, "nada destructivo");
    assert.doesNotMatch(SQL, /grant\s+[^;]*\bto\b[^;]*\b(anon|authenticated|public)\b/i, "ningún privilegio para clientes");
    // los únicos triggers sobre hostal_reservations son los de copia de condiciones y el de archivo previo a la eliminación (no bloquea nada)
    const trg = [...SQL.matchAll(/create trigger (\w+)\s+(?:before|after)\s+[^;]*?on public\.hostal_reservations/gi)].map((m) => m[1]);
    assert.deepEqual(trg.sort(), ["hostal_emp_archive_del", "hostal_emp_snapshot_ins", "hostal_emp_snapshot_upd"]);
    assert.match(SQL, /after insert on public\.hostal_reservations/i);
});

test("toda tabla nueva nace con RLS activo y revoke a anon/authenticated/public", () => {
    const tables = [...SQL.matchAll(/create table if not exists public\.(\w+)/gi)].map((m) => m[1]);
    assert.deepEqual(tables.sort(), ["hostal_company_doc_groups", "hostal_company_terms", "hostal_company_terms_log", "hostal_doc_refs", "hostal_emp_events", "hostal_reservation_doc_terms"]);
    for (const t of tables) {
        assert.match(SQL, new RegExp(`alter table public\\.${t}\\s+enable row level security`, "i"), `${t}: RLS`);
        assert.match(SQL, new RegExp(`revoke all on table[^;]*public\\.${t}\\b[^;]*from anon, authenticated, public`, "i"), `${t}: revoke`);
    }
});

test("toda función nueva se revoca a PUBLIC/anon/authenticated; las RPC se conceden solo a service_role y son SECURITY DEFINER con search_path fijo", () => {
    const fns = [...SQL.matchAll(/create or replace function public\.(\w+)\(/gi)].map((m) => m[1]);
    assert.equal(fns.length, 26);
    const revoked = (SQL.match(/revoke all on function[\s\S]*?from public, anon, authenticated;/gi) ?? []).join("\n");
    for (const f of fns) assert.match(revoked, new RegExp(`public\\.${f}\\(`), `${f}: sin revoke`);
    const grants = (SQL.match(/grant execute on function[\s\S]*?to service_role;/gi) ?? []).join("\n");
    assert.doesNotMatch(grants, /to\s+(anon|authenticated|public)/i);
    // Toda función con acceso a datos (no pura) es SECURITY DEFINER con search_path fijo
    for (const f of fns.filter((n) => !["hostal_emp_has_missing", "hostal_emp_is_service", "hostal_emp_clean_groups", "hostal_emp_events_append_only", "hostal_emp_company_groups"].includes(n) /* auxiliares internos: sin permiso para nadie, solo los invocan las RPC */)) {
        const body = SQL.slice(SQL.indexOf(`function public.${f}(`));
        const head = body.slice(0, body.indexOf("$$"));
        assert.match(head, /security definer set search_path = public, pg_temp/i, `${f}: debe ser SECURITY DEFINER con search_path fijo`);
    }
});

test("la migración es idempotente y reversible (rollback incluido)", () => {
    assert.doesNotMatch(SQL, /create table (?!if not exists)/i, "create table if not exists");
    assert.doesNotMatch(SQL, /create index (?!if not exists)/i);
    assert.doesNotMatch(SQL, /create unique index (?!if not exists)/i);
    assert.ok(existsSync(join(root, "docs/lb-emp/migraciones/E01_rollback.sql")));
    const rb = read("docs/lb-emp/migraciones/E01_rollback.sql");
    for (const t of ["hostal_doc_refs", "hostal_reservation_doc_terms", "hostal_company_terms", "hostal_company_doc_groups", "hostal_emp_events", "hostal_company_terms_log"]) assert.match(rb, new RegExp(`drop table if exists public\\.${t}`), t);
    assert.match(rb, /drop trigger if exists hostal_emp_snapshot_ins/);
});

test("el código no fija nombres de empresas ni usa tareas programadas; la configuración es por id", () => {
    const files = [...walk(join(root, "src/lib/docs")), ...walk(join(root, "src/components/docs")), join(root, "src/lib/validators/docs.ts"), ...walk(join(root, "src/app/panel/documentos")), join(root, "src/app/panel/dashboard/DocExitControl.tsx")];
    for (const f of files) {
        const s = readFileSync(f, "utf8");
        assert.doesNotMatch(s, /aquachile|multiexport|\bAQUA\b/i, `${f}: nombre de empresa fijado en el código`);
        assert.doesNotMatch(s, /node-cron|cron\(|vercel\.json/i, `${f}: tareas programadas`);
        // la única actualización periódica es la sencilla del navegador mientras la página está abierta (nada en el servidor)
        if (!/DocControlLive\.tsx$/.test(f)) assert.doesNotMatch(s, /setInterval/i, `${f}: temporizador fuera del componente de actualización`);
    }
    // sin tareas programadas: se admite vercel.json (p. ej. la protección de despliegue de SEG-04), pero sin `crons`
    const vercelPath = join(root, "vercel.json");
    if (existsSync(vercelPath)) {
        const vj = JSON.parse(readFileSync(vercelPath, "utf8"));
        assert.equal("crons" in vj, false, "vercel.json no debe declarar crons");
        assert.equal(vj.git?.deploymentEnabled?.["fix/seg-04-validacion-payloads"], false, "se conserva la protección de despliegue de SEG-04");
    }
    assert.doesNotMatch(SQL, /pg_cron|cron\.schedule/i);
    for (const col of ["company_id"]) assert.match(SQL, new RegExp(`${col}\\s+bigint`));
    assert.doesNotMatch(SQL, /where\s+(c\.)?name\s*(=|ilike|like)|lower\(\s*(c\.)?name\s*\)/i, "ninguna regla consulta empresas por nombre");
});

test("matriz de permisos: configuración sensible solo superadmin; lectura/registro para recepción; housekeeping sin acceso", async () => {
    const { can } = await import("../src/lib/auth/permissions");
    for (const p of ["companies:terms", "docs:adjust"]) { assert.equal(can("superadmin", p), true); assert.equal(can("recepcion", p), false, p); assert.equal(can("housekeeping", p), false, p); }
    for (const p of ["docs:read", "docs:write"]) { assert.equal(can("superadmin", p), true); assert.equal(can("recepcion", p), true, p); assert.equal(can("housekeeping", p), false, p); }
});

test("páginas: /panel/documentos exige docs:read como primera acción; housekeeping no entra; recepción y superadmin sí", async () => {
    const { PAGE_PERMISSIONS, can } = await import("../src/lib/auth/permissions");
    assert.equal((PAGE_PERMISSIONS as Record<string, string>)["/panel/documentos"], "docs:read");
    assert.equal(can("housekeeping", "docs:read"), false);
    assert.equal(can("recepcion", "docs:read"), true);
    assert.equal(can("superadmin", "docs:read"), true);
    const page = read("src/app/panel/documentos/page.tsx");
    const firstAwait = page.indexOf("await ");
    assert.ok(firstAwait > 0 && page.slice(firstAwait, firstAwait + 70).startsWith('await requirePagePermission("/panel/documentos")'), "la autorización es la primera espera de la página");
    // el bloque del dashboard solo se renderiza para quien puede leer documentos (housekeeping tiene su propio inicio)
    assert.match(read("src/app/panel/dashboard/page.tsx"), /can\(role, "docs:read"\) && <DocExitControl \/>/);
    // recepción NO puede quitar una alerta modificando requisitos: la ruta de ajuste exige docs:adjust (solo superadmin)
    assert.match(read("src/app/api/reservations/[id]/documents/terms/route.ts"), /requirePermission\("docs:adjust"\)/);
    assert.match(read("src/app/api/companies/[id]/terms/route.ts"), /requirePermission\("companies:terms"\)/);
});

test("integración mínima y reversible: dashboard, check-out y banderas apagadas por omisión", () => {
    const dash = read("src/app/panel/dashboard/page.tsx");
    assert.match(dash, /can\(role, "docs:read"\) && <DocExitControl \/>/);
    assert.match(read("src/app/panel/dashboard/DocExitControl.tsx"), /if \(!docControlEnabled\(\)\) return null;/);
    for (const [f, marker] of [["src/app/api/reservations/[id]/status/route.tsx", "guardCheckout"], ["src/app/api/reservations/route.ts", "guardCheckout"]] as const) {
        const s = read(f);
        const write = s.search(/\.update\(|await updateReservation\(/);
        assert.ok(s.indexOf(marker + "({") > 0 && write > 0 && s.indexOf(marker + "({") < write, `${f}: la comprobación debe ir ANTES de escribir`);
    }
    const pkg = JSON.parse(read("package.json"));
    for (const t of ["docs-exit-control", "docs-checkout-guard", "docs-routes", "docs-schema-compat"]) assert.match(pkg.scripts.test, new RegExp(`tests/${t}\\.test\\.ts`), `${t} debe correr en npm test`);
    assert.doesNotMatch(read("src/lib/docs/config.ts"), /LB_EMP_DOC_CONTROL\s*(\|\||\?\?)\s*["']1/);
});

test("sin dependencias ocultas: el control documental no importa cotizaciones, aceptación ni conversión (publicable por separado)", () => {
    const mine = [...walk(join(root, "src/lib/docs")), ...walk(join(root, "src/components/docs")), ...walk(join(root, "src/app/panel/documentos")),
        ...walk(join(root, "src/app/api/companies/[id]/terms")), ...walk(join(root, "src/app/api/reservations/[id]/documents")), join(root, "src/app/panel/dashboard/DocExitControl.tsx"), join(root, "src/lib/validators/docs.ts")];
    assert.ok(mine.length >= 20);
    for (const f of mine) assert.doesNotMatch(readFileSync(f, "utf8"), /from\s+["'][^"']*(quotes|acceptance|conversion)[^"']*["']|hostal_quote|quote_id|acceptanceRuntime|conversionRuntime/i, f);
});

test("LB-COT-02 y SEG-03B: el flujo de aceptación electrónica no importa nada de LB-EMP", () => {
    for (const f of walk(join(root, "src/lib/quotes")).concat(walk(join(root, "src/app/api/public")), walk(join(root, "src/app/api/quotes")))) {
        assert.doesNotMatch(readFileSync(f, "utf8"), /lib\/docs\/|hostal_emp_|hostal_doc_refs/, f);
    }
});

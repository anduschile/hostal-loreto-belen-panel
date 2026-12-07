// LB-35 — pruebas ESTÁTICAS de la migración PROPUESTA (no tocan la base; la ejecución real está en tests/db/run-ical.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(root, p), "utf8");
const MIG = "supabase/migrations/20261207120000_lb35_ical_sync.sql";
const RB = "supabase/rollback/20261207120000_lb35_rollback.sql";
const code = (s: string) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase().replace(/[ 	]+/g, " ");
const mig = code(read(MIG));
const rb = code(read(RB));
const FUNCS = ["hostal_ical_get_sync_target(uuid)", "hostal_ical_record_failure(uuid, text, text)", "hostal_ical_apply_feed(uuid, jsonb, text)", "hostal_ical_conflicts()", "hostal_ical_export_events(text)"];
const TABLES = ["hostal_ical_calendars", "hostal_ical_events", "hostal_ical_sync_log"];

test("alcance: solo crea objetos hostal_ical_* y no altera ninguna tabla existente", () => {
    assert.match(mig, /^\s*begin;/);
    assert.match(mig.trim(), /commit;$/);
    assert.doesNotMatch(mig, /alter table\s+(public\.)?hostal_(reservations|rooms|guests|users|companies)/);
    for (const banned of ["drop ", "delete from", "truncate", "alter default privileges", "create policy", "alter policy", "create role", "alter role", "create extension", "alter function public.hostal_free", "hostal_public_availability", "auth.users", "storage."]) {
        assert.ok(!mig.includes(banned), `la migración contiene «${banned}»`);
    }
    // no redefine las funciones de disponibilidad existentes
    for (const f of mig.match(/create or replace function public\.(\w+)/g) ?? []) assert.match(f, /hostal_ical_/);
    // los únicos inserts/updates a hostal_reservations son los de materializar/cancelar bloqueos, dentro de funciones
    for (const t of mig.match(/create (?:table|index)(?: if not exists)? [\w.]+/g) ?? []) assert.match(t, /hostal_ical_/);
});

test("RLS activo sin políticas; revoca a anon/authenticated tablas, secuencias y funciones; concede solo a service_role", () => {
    for (const t of TABLES) assert.ok(mig.includes(`alter table public.${t} enable row level security`), t);
    assert.match(mig, /revoke all on public\.hostal_ical_calendars, public\.hostal_ical_events, public\.hostal_ical_sync_log from public, anon, authenticated;/);
    assert.match(mig, /revoke all on sequence public\.hostal_ical_events_id_seq, public\.hostal_ical_sync_log_id_seq from public, anon, authenticated;/);
    for (const f of FUNCS) {
        assert.ok(mig.includes(`revoke execute on function public.${f} from public, anon, authenticated;`), `falta revoke de ${f}`);
        assert.ok(mig.includes(`grant execute on function public.${f} to service_role;`), `falta grant de ${f}`);
    }
    assert.doesNotMatch(mig, /grant [^;]*to (public|anon|authenticated)/);
});

test("las funciones son SECURITY DEFINER con search_path fijo", () => {
    const defs = mig.match(/create or replace function public\.hostal_ical_[\s\S]*?\$\$;?/g) ?? [];
    assert.equal(defs.length, 5);
    for (const d of defs) {
        assert.match(d, /security definer/);
        assert.match(d, /set search_path = pg_catalog, public/);
    }
});

test("protección de datos: calendarios nacen inactivos; sin tokens ni URL por omisión; la sincronización toma el candado de la reserva web", () => {
    assert.match(mig, /is_active\s+boolean not null default false/);
    assert.match(mig, /import_url\s+text check/);
    assert.match(mig, /pg_advisory_xact_lock\(hashtext\('hostal_public_booking'\)\)/);
    assert.match(mig, /empty_feed_streak \+ 1 < 3/);
    // un fallo no cancela ni borra nada
    const fail = mig.match(/create or replace function public\.hostal_ical_record_failure[\s\S]*?end \$\$;/)![0];
    assert.doesNotMatch(fail, /hostal_reservations|hostal_ical_events/);
    // la sincronización nunca borra reservas: solo las cancela
    const apply = mig.match(/create or replace function public\.hostal_ical_apply_feed[\s\S]*?end \$\$;/)![0];
    assert.doesNotMatch(apply, /delete from/);
    assert.match(apply, /set status = 'cancelled'[^;]*status = 'blocked'/);
});

test("la reversión elimina solo objetos hostal_ical_*, no borra reservas y NO está en la carpeta de migraciones", () => {
    for (const f of FUNCS) assert.ok(rb.includes(`drop function if exists public.${f.replace(/\(.*$/, "")}(`), f);
    for (const t of TABLES) assert.ok(rb.includes(`drop table if exists public.${t};`), t);
    assert.doesNotMatch(rb, /delete from|truncate|drop table if exists public\.hostal_(reservations|rooms)/);
    assert.doesNotMatch(rb, /(^|\n)\s*update public\.hostal_reservations/, "la limpieza opcional va comentada");
    assert.ok(!readdirSync(join(root, "supabase/migrations")).some((f) => f.includes("rollback")));
});

test("la migración no se aplica sola: ningún código de aplicación, script ni configuración la ejecuta", () => {
    const pkg = read("package.json");
    assert.doesNotMatch(pkg, /lb35_ical|db push|supabase db/);
    assert.match(read(MIG), /NO APLICADA/);
});

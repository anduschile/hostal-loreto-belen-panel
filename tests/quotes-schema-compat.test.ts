// LB-COT-02 (preparación de publicación): COMPATIBILIDAD código ↔ esquema. «Apagar banderas» no basta: este test simula una base que
// RECHAZA cualquier tabla o columna que el esquema indicado todavía no tiene, y ejecuta las lecturas reales del listado, el detalle, los
// indicadores y el dashboard. Complementa tests/db/06_compat_flags_off.sql (que prueba las escrituras contra PostgreSQL real).
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";

type Schema = Record<string, string[]>;
const QUOTES_A = ["id", "number", "company_id", "company_name", "company_rut", "contact_name", "contact_email", "check_in", "check_out", "lines", "discount_type", "discount_value", "discount_label", "gross", "discount", "net", "iva", "total", "validity_days", "valid_until", "conditions", "notes", "status", "sent_at", "created_at", "updated_at"];
const QUOTES_02 = [...QUOTES_A, "conversion_status", "first_sent_at", "responded_at", "accepted_via", "rejection_reason"];
const SCHEMAS: Record<string, Schema> = {
    A: { hostal_quotes: QUOTES_A, hostal_quote_rates: ["occupancy", "net_rate"], hostal_quote_settings: ["*"], hostal_reservations: ["id", "code", "room_id", "check_in", "check_out", "status", "total_price"], hostal_rooms: ["id", "code"] },
    C: { hostal_quotes: QUOTES_02, hostal_quote_events: ["type", "actor", "created_at", "detail", "id", "quote_id"], hostal_quote_rates: ["occupancy", "net_rate"], hostal_quote_settings: ["*"], hostal_reservations: ["id", "code", "room_id", "check_in", "check_out", "status", "total_price"], hostal_rooms: ["id", "code"] },
    D: { hostal_quotes: QUOTES_02, hostal_quote_events: ["type", "actor", "created_at", "detail", "id", "quote_id"], hostal_quote_rates: ["occupancy", "net_rate"], hostal_quote_settings: ["*"], hostal_reservations: ["id", "code", "room_id", "check_in", "check_out", "status", "total_price", "quote_id"], hostal_rooms: ["id", "code"] },
};
let schema: Schema = SCHEMAS.A;
const seen: string[] = [];

/** Cliente que valida tablas y columnas contra el esquema simulado y devuelve error de PostgREST si no existen. */
function fakeClient() {
    return {
        from(table: string) {
            const used = new Set<string>(); let bad: string | null = schema[table] ? null : `relation "${table}" does not exist`;
            const touch = (col: string) => { const c = col.trim().split(/[\s:(]/)[0].replace(/^"|"$/g, ""); if (c && c !== "*") used.add(c); };
            const chain: any = {
                select(cols: string) { String(cols).split(",").forEach(touch); return chain; },
                eq(c: string) { touch(c); return chain; }, gte(c: string) { touch(c); return chain; }, lt(c: string) { touch(c); return chain; },
                in(c: string) { touch(c); return chain; }, not(c: string) { touch(c); return chain; }, order(c: string) { touch(c); return chain; },
                or(expr: string) { String(expr).split(/[,()]/).forEach((p) => { const m = p.match(/^(?:and\()?([a-z_]+)\.(?:eq|lt|gte)/); if (m) touch(m[1]); }); return chain; },
                limit() { return chain; }, maybeSingle() { return chain; }, single() { return chain; },
                then(res: any, rej: any) {
                    const cols = schema[table] ?? [];
                    if (!bad && !cols.includes("*")) { const missing = [...used].find((c) => !cols.includes(c)); if (missing) bad = `column ${table}.${missing} does not exist`; }
                    seen.push(`${table}:${[...used].join("|")}${bad ? " ✖ " + bad : ""}`);
                    return Promise.resolve(bad ? { data: null, count: null, error: { message: bad } } : { data: [], count: 0, error: null }).then(res, rej);
                },
            };
            return chain;
        },
    };
}
before(() => { mock.module(new URL("../src/lib/supabase/server.ts", import.meta.url).href, { namedExports: { createClient: fakeClient } }); });

const setEnv = (e: Record<string, string | undefined>) => { for (const k of ["QUOTE_ACCEPTANCE_ENABLED", "QUOTE_TOKEN_PEPPER", "QUOTE_CONVERSION_ENABLED"]) delete process.env[k]; Object.assign(process.env, e); };
const PEPPER = "pimienta-de-prueba-0123456789";

async function exercise() {
    seen.length = 0;
    const t = await import("../src/lib/quotes/trackingRuntime");
    const { listQuotes, countQuotes } = await import("../src/lib/quotes/repository");
    const quote = { id: 1, number: 1, status: "aceptada", lines: [], conversion_status: "pendiente_asignacion", accepted_via: "cliente" } as any;
    await listQuotes(); await countQuotes();               // listado
    await t.quoteSummary();                                  // indicadores
    await t.reservationCounts([1, 2]);                       // columna «reservas vinculadas» del listado
    await t.loadTracked(quote);                              // detalle
    await t.attentionList(8);                                // dashboard
    return seen.filter((s) => s.includes("✖"));
}

test("A · esquema ACTUAL + código nuevo con TODAS las banderas apagadas: listado, detalle, indicadores y dashboard no tocan nada nuevo", async () => {
    schema = SCHEMAS.A; setEnv({});
    assert.deepEqual(await exercise(), []);
    assert.ok(!seen.some((s) => /hostal_quote_events|quote_id|conversion_status|accepted_via|responded_at/.test(s)), "no se consulta ninguna tabla/columna nueva: " + seen.join(" ; "));
});

test("la bandera de aceptación SIN pepper válido sigue siendo «apagada» (no activa consultas nuevas por accidente)", async () => {
    schema = SCHEMAS.A; setEnv({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: "corto" });
    assert.deepEqual(await exercise(), []);
});

test("C · esquema 01+02, aceptación ACTIVA y conversión APAGADA: nada consulta hostal_reservations.quote_id (columna de la migración 03)", async () => {
    schema = SCHEMAS.C; setEnv({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: PEPPER });
    assert.deepEqual(await exercise(), []);
    assert.ok(seen.some((s) => s.startsWith("hostal_quote_events")), "con la aceptación activa sí lee el historial (migración 02)");
    assert.ok(!seen.some((s) => s.includes("quote_id") && s.startsWith("hostal_reservations")), "sin conversión no se leen reservas vinculadas");
});

test("control: con el esquema C y la conversión ENCENDIDA (configuración inválida: falta la migración 03) la lectura falla de forma visible", async () => {
    schema = SCHEMAS.C; setEnv({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: PEPPER, QUOTE_CONVERSION_ENABLED: "1" });
    await assert.rejects(() => exercise(), /quote_id|does not exist/, "encender la conversión exige la migración 03");
});

test("D/E · esquema completo: aceptación y conversión activas leen reservas vinculadas, historial y atención sin errores", async () => {
    schema = SCHEMAS.D; setEnv({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: PEPPER, QUOTE_CONVERSION_ENABLED: "1" });
    assert.deepEqual(await exercise(), []);
    assert.ok(seen.some((s) => s.startsWith("hostal_reservations:") && s.includes("quote_id")));
});

test("D · esquema completo con la conversión APAGADA: igual que C (sin leer reservas vinculadas)", async () => {
    schema = SCHEMAS.D; setEnv({ QUOTE_ACCEPTANCE_ENABLED: "1", QUOTE_TOKEN_PEPPER: PEPPER });
    assert.deepEqual(await exercise(), []);
    assert.ok(!seen.some((s) => s.startsWith("hostal_reservations") && s.includes("quote_id")));
    setEnv({});
});

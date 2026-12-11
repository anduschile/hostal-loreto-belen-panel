// LB-35 — el código REAL del servidor (syncCalendar/syncMany + parser + builder) contra la base aislada con la migración aplicada.
// Lo lanza tests/db/run-ical.mjs (nunca apunta a Supabase). La base se adapta a la interfaz `Db` con psql como service_role.
// Calendarios y fechas FICTICIOS: no se hace ninguna petición de red (fetchText simulado), no se crean reservas reales ni se envían correos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { syncCalendar, syncMany, type Db, type SyncOutcome } from "../../src/lib/ical/sync";
import { parseIcs, addDays } from "../../src/lib/ical/parser";
import { buildIcs } from "../../src/lib/ical/builder";
import { IcalFetchError } from "../../src/lib/ical/ssrf";

const url = process.env.LB_TEST_DB_URL!;
const psql = process.env.LB_PSQL || "psql";
assert.ok(url && /127\.0\.0\.1|localhost/.test(url) && /lbtest_ical_/.test(url), "solo base local aislada");

function run(sql: string): { out: string; err: string; ok: boolean } {
    const r = spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", url], { input: sql, encoding: "utf8", env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
    return { out: r.stdout.trim(), err: r.stderr.trim(), ok: r.status === 0 };
}
const q = (sql: string) => { const r = run(sql); assert.ok(r.ok, r.err); return r.out; };
const lit = (v: unknown): string => v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v)
    : typeof v === "string" ? `'${v.replace(/'/g, "''")}'` : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const TABLE_FNS = new Set(["hostal_ical_get_sync_target", "hostal_ical_conflicts"]);

/** Db real sobre psql. `failApply`: simula que la aplicación en la base falla. */
function pgDb(opts: { failApply?: boolean } = {}): Db {
    return {
        rpc: async (fn, args = {}) => {
            if (opts.failApply && fn === "hostal_ical_apply_feed") return { data: null, error: { message: "fallo simulado de la base" } };
            const params = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
            const call = `public.${fn}(${params})`;
            const r = run(TABLE_FNS.has(fn) ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from ${call} t;` : `select ${call};`);
            if (!r.ok) return { data: null, error: { message: r.err } };
            return { data: r.out ? JSON.parse(r.out) : null, error: null };
        },
    };
}

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; console.log(`  ok  - ${msg}`); };

(async () => {
// ---------- fechas y feeds ficticios ----------
const today = q("select (now() at time zone 'America/Punta_Arenas')::date");
const d = (k: number) => addDays(today, k);
const ymd = (iso: string) => iso.replace(/-/g, "");
const vevent = (uid: string, s: number, e: number, summary = "CLOSED - Not available", extra: string[] = []) =>
    ["BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:20260101T000000Z`, `DTSTART;VALUE=DATE:${ymd(d(s))}`, `DTEND;VALUE=DATE:${ymd(d(e))}`, `SUMMARY:${summary}`, ...extra, "END:VEVENT"].join("\r\n");
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Canal Ficticio//ES", ...events, "END:VCALENDAR"].join("\r\n") + "\r\n";
const feed = (text: string) => async () => text;
const SECRET = "SECRETO-TOKEN-FICTICIO-123";

let extra = 0;
const newRoom = (): number => Number(q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('X${++extra}', 'Hab X${extra}', 'doble', 'disponible', 2, 1, ${90 + extra}) returning id;`).split("\n")[0]);
const calId = (room: number, channel: string, active = true, withUrl = true) =>
    q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${room}, '${channel}', ${active}, ${withUrl ? `'https://ical.example-canal.invalid/export?t=${SECRET}-${room}-${channel}'` : "NULL"}) returning id;`).split("\n")[0];
const blocks = (id: string, status = "blocked") => Number(q(`select count(*) from hostal_reservations r join hostal_ical_events e on e.reservation_id = r.id where e.calendar_id = '${id}' and r.status = '${status}'`));
const sync = (id: string, text: string | (() => Promise<string>), env: Record<string, string | undefined> = { LB_ICAL_SYNC: "1" }, trigger: "manual" | "cron" = "manual", db: Db = pgDb()): Promise<SyncOutcome> =>
    syncCalendar(db, id, { env, trigger, fetchText: typeof text === "string" ? feed(text) : text });

const ownHash = () => q("select coalesce(md5(string_agg(r::text, '|' order by r.id)), '-') from hostal_reservations r where r.source is null or r.source not like 'ical:%'");
const ownBefore = ownHash();
const ownCount = Number(q("select count(*) from hostal_reservations where source is null or source not like 'ical:%'"));
console.log("— activación");
const B = calId(5, "booking");
const A = calId(5, "airbnb");
{
    const before = Number(q("select count(*) from hostal_reservations"));
    const r = await sync(B, cal(vevent("b1", 10, 12)), {});
    ok(r.status === "skipped" && /no está activa/.test(r.error ?? ""), "con la bandera apagada la sincronización no hace nada (skipped)");
    ok(Number(q("select count(*) from hostal_reservations")) === before && Number(q(`select count(*) from hostal_ical_sync_log where calendar_id='${B}'`)) === 0, "con la bandera apagada no se escribe ni en reservas ni en el historial");
}

console.log("— importación y sincronización repetida");
const feed1 = cal(vevent("bk-1", 10, 12), vevent("bk-2", 20, 23), vevent("bk-3", 30, 31));
{
    const r = await sync(B, feed1);
    ok(r.status === "ok" && r.counts?.inserted === 3, "primera sincronización: 3 ocupaciones importadas");
    ok(blocks(B) === 3, "las 3 quedan como reservas bloqueadas de la habitación 5");
    ok(Number(q(`select count(*) from hostal_free_rooms('${d(10)}', '${d(12)}') where id = 5`)) === 0, "la disponibilidad existente (hostal_free_rooms) ya excluye la habitación");
    const r2 = await sync(B, feed1);
    ok(r2.counts?.inserted === 0 && r2.counts?.unchanged === 3, "segunda sincronización idéntica: sin altas, 3 sin cambios");
    for (let i = 0; i < 3; i++) await sync(B, feed1, undefined, "cron");
    ok(blocks(B) === 3 && Number(q(`select count(*) from hostal_ical_events where calendar_id='${B}'`)) === 3, "cinco sincronizaciones seguidas (manual y programada): sin duplicados");
    ok(Number(q(`select count(*) from hostal_ical_sync_log where calendar_id='${B}' and trigger='cron'`)) === 3, "el historial distingue manual y programada");
}

console.log("— modificación y cancelación");
{
    const r = await sync(B, cal(vevent("bk-1", 10, 13), vevent("bk-2", 20, 23)));   // bk-1 cambia, bk-3 desaparece
    ok(r.counts?.updated === 1 && r.counts?.cancelled === 1 && r.counts?.inserted === 0, "feed modificado: 1 actualizada, 1 cancelada, 0 altas");
    ok(blocks(B) === 2 && blocks(B, "cancelled") === 1, "quedan 2 bloqueadas y 1 cancelada (historial conservado)");
    ok(Number(q(`select count(*) from hostal_free_rooms('${d(30)}', '${d(31)}') where id = 5`)) === 1, "las fechas de la cancelada vuelven a estar libres");
    const r2 = await sync(B, feed1);
    ok(r2.counts?.revived === 1 && r2.counts?.updated === 1 && blocks(B) === 3, "un evento que reaparece se revive sin duplicar (y se restauran fechas)");
}

console.log("— fallos de red y de validación: nunca liberan ocupación");
{
    const before = blocks(B);
    const timeout = await sync(B, async () => { throw new IcalFetchError("Tiempo de espera agotado", "timeout"); });
    ok(timeout.status === "error" && blocks(B) === before, "tiempo de espera agotado: error registrado y las 3 ocupaciones siguen");
    const http = await sync(B, async () => { throw new IcalFetchError("El canal respondió HTTP 503", "http"); });
    ok(http.status === "error" && blocks(B) === before, "HTTP 503: error registrado y las ocupaciones siguen");
    const html = await sync(B, "<!doctype html><html><body>Inicie sesión</body></html>");
    ok(html.status === "error" && /no es un calendario/.test(html.error ?? "") && blocks(B) === before, "respuesta HTML (login/error con HTTP 200): rechazada, las ocupaciones siguen");
    const trunc = await sync(B, cal(vevent("bk-1", 10, 12)).replace("END:VCALENDAR\r\n", ""));
    ok(trunc.status === "error" && /incompleto/.test(trunc.error ?? "") && blocks(B) === before, "descarga truncada: rechazada, las ocupaciones siguen");
    const half = await sync(B, cal(vevent("bk-1", 10, 12)).replace("END:VEVENT\r\n", ""));
    ok(half.status === "error" && blocks(B) === before, "evento sin cerrar: rechazado, las ocupaciones siguen");
    const bad = await sync(B, cal(vevent("bk-1", 10, 12)), { LB_ICAL_SYNC: "1" }, "manual", pgDb({ failApply: true }));
    ok(bad.status === "error" && blocks(B) === before, "fallo al aplicar en la base: error registrado y las ocupaciones siguen");
    ok(Number(q(`select consecutive_failures from hostal_ical_calendars where id='${B}'`)) === 6, "cada fallo suma al contador de fallos consecutivos");
    const row = q(`select last_status || '|' || coalesce(last_error,'') from hostal_ical_calendars where id='${B}'`);
    ok(row.startsWith("error|"), "el estado visible del calendario es «error»");
    const okAgain = await sync(B, feed1);
    ok(okAgain.status === "ok" && Number(q(`select consecutive_failures from hostal_ical_calendars where id='${B}'`)) === 0, "la siguiente sincronización exitosa limpia el contador y el error");
}

console.log("— la URL privada no se filtra");
{
    const all = q(`select coalesce(string_agg(coalesce(last_error,'') || coalesce(last_counts::text,''), ' '),'') || (select coalesce(string_agg(coalesce(error,'') || coalesce(counts::text,''), ' '),'') from hostal_ical_sync_log) from hostal_ical_calendars`);
    ok(!all.includes(SECRET) && !/example-canal/.test(all), "ni el estado de los calendarios ni el historial contienen la URL ni su token");
    const blocksText = q("select coalesce(string_agg(coalesce(channel_note,'') || coalesce(notes,'') || coalesce(source_reference,''), ' '),'') from hostal_reservations where source like 'ical:%'");
    ok(!blocksText.includes(SECRET), "las reservas importadas tampoco");
}

console.log("— marcadores de Airbnb, conflictos y UID repetidos");
{
    const air = cal(
        vevent("ab-1@airbnb.com", 11, 13, "Reserved", ["DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMXXXX\\nPhone Number (Last 4 Digits): 1234"]),
        vevent("ab-win", 100, 400, "Airbnb (Not available)"),
        vevent("ab-2@airbnb.com", 50, 52, "Reserved"),
        vevent("ab-2@airbnb.com", 52, 54, "Reserved"), // mismo UID, otras fechas
    );
    const r = await sync(A, air);
    ok(r.status === "ok" && r.counts?.inserted === 3, "Airbnb: 3 reservas (el marcador «Not available» no se importa) incluyendo el UID repetido con otras fechas");
    ok(Number(q(`select count(*) from hostal_ical_events where calendar_id='${A}' and uid like 'ab-2@airbnb.com#%'`)) === 2, "UID repetido: se distinguen por fechas (clave estable)");
    ok((r.counts?.conflicts ?? 0) >= 1, "se detecta el cruce Booking vs Airbnb (bk-1 10→13 con ab-1 11→13) y se informa en la sincronización");
    const conf = (await pgDb().rpc("hostal_ical_conflicts")).data as { kind: string; room_code: string }[];
    ok(conf.some((c) => c.kind === "ical_vs_ical" && c.room_code === "301"), "el conflicto aparece en hostal_ical_conflicts como ical_vs_ical");
    const r2 = await sync(A, air);
    ok(r2.counts?.inserted === 0 && r2.counts?.unchanged === 3, "Airbnb repetido: estable (los UID compuestos no generan duplicados)");
    const texts = q("select coalesce(string_agg(coalesce(channel_note,'') || coalesce(notes,''), ' '),'') from hostal_reservations where source = 'ical:airbnb'");
    ok(!/1234|Phone|HMXXXX|airbnb\.com\/hosting/.test(texts), "ningún dato de DESCRIPTION (teléfono, enlaces) llega a la base");
}

console.log("— ciclo exportar → importar");
{
    const tok = q(`select export_token from hostal_ical_calendars where id='${B}'`);
    const exp = (await pgDb().rpc("hostal_ical_export_events", { p_token: tok })).data as { events: { id: number; check_in: string; check_out: string }[] };
    const ics = buildIcs(exp.events);
    ok(exp.events.length >= 1 && ics.includes("BEGIN:VEVENT"), "la exportación hacia Booking trae las ocupaciones de Airbnb");
    ok(!ics.includes(SECRET) && !/RESERVA|Huesped|Ficticio/i.test(ics), "el calendario exportado no contiene datos personales");
    const before = blocks(B);
    // Un canal que nos devolviera tal cual lo exportado (peor caso): todo se reconoce como propio y se descarta.
    const loop = await sync(B, ics);
    ok(parseIcs(ics, { channel: "booking" }).stats.own === exp.events.length, "todos los eventos exportados se reconocen como propios al reimportar");
    ok(loop.status === "held" || loop.status === "ok", "reimportar lo exportado no falla");
    ok(blocks(B) === before || loop.counts?.held_empty_feed === true, "reimportar lo exportado NO crea ocupaciones nuevas (sin ciclo)");
    ok(Number(q(`select count(*) from hostal_reservations where source = 'ical:booking' and room_id = 5 and check_in = '${d(11)}'`)) === 0, "los bloqueos de Airbnb no reaparecen como bloqueos de Booking");
}

console.log("— estados no sincronizables");
{
    const off = calId(newRoom(), "booking", false);
    const rOff = await sync(off, cal(vevent("x", 5, 6)));
    ok(rOff.status === "skipped" && blocks(off) === 0, "calendario inactivo: omitido, sin escribir");
    const noUrl = calId(newRoom(), "airbnb", true, false);
    const rNo = await sync(noUrl, cal(vevent("x", 5, 6)));
    ok(rNo.status === "skipped" && /URL/.test(rNo.error ?? ""), "calendario sin URL de importación: omitido");
    const rMissing = await sync("00000000-0000-4000-8000-0000000000aa", cal(vevent("x", 5, 6)));
    ok(rMissing.status === "error", "calendario inexistente: error");
}

console.log("— varias sincronizaciones: un fallo no detiene a las demás; presupuesto de tiempo");
{
    const C1 = calId(newRoom(), "booking"); const C2 = calId(newRoom(), "booking"); const C3 = calId(newRoom(), "booking");
    const byId: Record<string, string | Error> = { [C1]: cal(vevent("m-1", 5, 6)), [C2]: new IcalFetchError("Error de red (ECONNRESET)", "network") as Error, [C3]: cal(vevent("m-3", 7, 9)) };
    const db = pgDb();
    const res = await syncMany(db, [C1, C2, C3], { env: { LB_ICAL_SYNC: "1" }, trigger: "cron", fetchText: async () => { throw new Error("se sobreescribe"); } , fetchDeps: undefined });
    ok(res.length === 3 && res.every((r) => r.status === "error"), "syncMany captura excepciones inesperadas por calendario (3 resultados)");
    ok(res.every((r) => !/se sobreescribe/.test(r.error ?? "")), "el mensaje de una excepción inesperada no se filtra");
    const mk = (id: string) => async () => { const v = byId[id]; if (v instanceof Error) throw v; return v; };
    const out: SyncOutcome[] = [];
    for (const id of [C1, C2, C3]) out.push(await syncCalendar(db, id, { env: { LB_ICAL_SYNC: "1" }, fetchText: mk(id) }));
    ok(out[0].status === "ok" && out[1].status === "error" && out[2].status === "ok", "un calendario con error de red no impide sincronizar los demás");
    ok(blocks(C1) === 1 && blocks(C3) === 1 && blocks(C2) === 0, "las ocupaciones de los calendarios sanos se importaron");
    let clock = 0;
    const slow = await syncMany(db, [C1, C2, C3], { env: { LB_ICAL_SYNC: "1" }, budgetMs: 100, now: () => (clock += 60), fetchText: mk(C1) });
    ok(slow.filter((r) => r.status === "skipped" && /Presupuesto/.test(r.error ?? "")).length >= 1, "presupuesto de tiempo agotado: los restantes quedan «skipped» para la próxima corrida");
}

console.log("— feed vacío legítimo: se acepta tras 3 repeticiones");
{
    const E = calId(newRoom(), "booking");
    await sync(E, cal(vevent("e-1", 5, 7), vevent("e-2", 9, 10)));
    const e1 = await sync(E, cal()); const e2 = await sync(E, cal());
    ok(e1.status === "held" && e2.status === "held" && blocks(E) === 2, "dos feeds vacíos seguidos: retenidos, las 2 ocupaciones siguen");
    const e3 = await sync(E, cal());
    ok(e3.status === "ok" && e3.counts?.cancelled === 2 && blocks(E) === 0, "el tercero consecutivo se acepta: se cancelan las 2 (la última reserva realmente se canceló)");
}

console.log("— reservas propias intactas");
ok(ownCount > 0 && ownHash() === ownBefore, `las ${ownCount} reservas propias (no iCal) quedaron idénticas campo a campo tras todas las sincronizaciones`);
console.log(`\nintegración: ${n} comprobaciones`);
})().catch((e) => { console.error(e); process.exit(1); });

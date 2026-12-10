// LB-37 — el código REAL del servidor (moveService + sync.ts + parser + builder) contra la base aislada con LB-35 y LB-36 aplicadas.
// Lo lanza tests/db/run-lb37.mjs (nunca apunta a Supabase). Datos ficticios; sin red; sin correos.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { syncCalendar, type Db } from "../../src/lib/ical/sync";
import { addDays } from "../../src/lib/ical/parser";
import { buildIcs } from "../../src/lib/ical/builder";
import { findOverlaps } from "../../src/lib/reservations/overlap";
import { getMoveOptions, moveReservation, type MoveDeps } from "../../src/lib/reservations/moveService";

const url = process.env.LB_TEST_DB_URL!;
const psql = process.env.LB_PSQL || "psql";
assert.ok(url && /127\.0\.0\.1|localhost/.test(url) && /lbtest_lb37_/.test(url), "solo base local aislada");
const u = new URL(url); const pw = decodeURIComponent(u.password); u.password = ""; const connUrl = u.toString();

function run(sql: string): { out: string; err: string; ok: boolean } {
    const r = spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", connUrl], { input: sql, encoding: "utf8", env: { ...process.env, PGPASSWORD: pw, PGCLIENTENCODING: "UTF8" } });
    return { out: r.stdout.split(String.fromCharCode(13)).join("").trim(), err: r.stderr.trim(), ok: r.status === 0 };
}
const q = (sql: string) => { const r = run(sql); assert.ok(r.ok, r.err); return r.out; };
const rows = (sql: string) => JSON.parse(q(`select coalesce(jsonb_agg(t), '[]'::jsonb) from (${sql}) t;`) || "[]");
const lit = (v: unknown): string => v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v)
    : typeof v === "string" ? `'${v.replace(/'/g, "''")}'` : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const TABLE_FNS = new Set(["hostal_ical_get_sync_target", "hostal_ical_conflicts"]);

const icalDb: Db = {
    rpc: async (fn, args = {}) => {
        const params = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
        const call = `public.${fn}(${params})`;
        const r = run(TABLE_FNS.has(fn) ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from ${call} t;` : `select ${call};`);
        if (!r.ok) return { data: null, error: { message: r.err } };
        return { data: r.out ? JSON.parse(r.out) : null, error: null };
    },
};

/** MoveDeps reales sobre psql: lecturas con las mismas columnas que defaultMoveDeps y escritura por el RPC real. */
const deps: MoveDeps = {
    async getReservation(id) { return rows(`select id, code, room_id, fulfillment_type, status, source, check_in::text, check_out::text, adults, children, notes from hostal_reservations where id = ${id}`)[0] ?? null; },
    async getRooms() { return rows("select id, name, status, is_archived, capacity_adults, capacity_children from hostal_rooms order by sort_order, id"); },
    async findConflicts(qq) {
        const cand = rows(`select id, code, status, check_in::text, check_out::text, fulfillment_type, hold_expires_at, room_id from hostal_reservations where room_id = ${qq.room_id} and fulfillment_type = 'INTERNAL'`);
        return findOverlaps(cand, { room_id: qq.room_id, check_in: qq.check_in, check_out: qq.check_out, exclude_id: qq.exclude_id }).map((r: any) => ({ id: r.id, code: r.code, status: r.status, check_in: r.check_in, check_out: r.check_out, guest_name: null }));
    },
    async atomicReschedule() { throw new Error("PANEL-54: se prueba en el script de Supabase gestionado"); },
    async atomicMove(a) {
        const r = run(`select public.hostal_move_reservation(${a.id}, ${a.toRoomId}, ${lit(a.expected.room_id)}, ${lit(a.expected.check_in)}, ${lit(a.expected.check_out)}, ${lit(a.note)});`);
        if (!r.ok) throw new Error(`hostal_move_reservation: ${r.err}`);
        const jj = JSON.parse(r.out);
        return jj.ok ? { ok: true } : { ok: false, error: jj.error, reason: jj.reason, conflicts: jj.conflicts };
    },
};

let n = 0;
const ok = (cond: boolean, msg: string) => { assert.ok(cond, msg); n++; console.log(`  ok  - ${msg}`); };

(async () => {
const today = q("select (now() at time zone 'America/Punta_Arenas')::date");
const d = (k: number) => addDays(today, k);
const ymd = (iso: string) => iso.replace(/-/g, "");
const cal = (...ev: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Canal Ficticio//ES", ...ev, "END:VCALENDAR"].join("\r\n") + "\r\n";
const vevent = (uid: string, s: number, e: number) => ["BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260101T000000Z", `DTSTART;VALUE=DATE:${ymd(d(s))}`, `DTEND;VALUE=DATE:${ymd(d(e))}`, "SUMMARY:CLOSED - Not available", "END:VEVENT"].join("\r\n");
const newRoom = (code: string, type = "doble", ca = 2, cc = 1) => Number(q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('${code}', 'Hab ${code}', '${type}', 'disponible', ${ca}, ${cc}, 900) returning id;`).split("\n")[0]);
const newRes = (code: string, room: number, a: number, b: number, extra = "") => Number(q(`insert into hostal_reservations (code, status, source, check_in, check_out, nights, adults, children, room_id, total_price, fulfillment_type, guest_name, notes) values ('${code}','confirmed','web',${lit(d(a))},${lit(d(b))},${b - a},2,0,${room},90000,'INTERNAL','Huésped ${code}','nota ${code}') returning id;`).split("\n")[0]);
const calendar = (room: number, channel: string) => q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${room}, '${channel}', true, 'https://ical.example.invalid/x-${room}-${channel}') returning id;`).split("\n")[0];
const exportToken = (id: string) => q(`select export_token from hostal_ical_calendars where id = '${id}'`);
const exportIds = (id: string): number[] => (JSON.parse(q(`select public.hostal_ical_export_events('${exportToken(id)}')`)).events as { id: number }[]).map((e) => e.id);
const sync = (id: string, text: string) => syncCalendar(icalDb, id, { env: { LB_ICAL_SYNC: "1" }, trigger: "manual", fetchText: async () => text });

// Escenario: dos habitaciones A y B con calendarios Booking; una reserva manual/web en A.
const A = newRoom("IA"), B = newRoom("IB"), C = newRoom("IC");
const calA = calendar(A, "booking"), calB = calendar(B, "booking"), calC = calendar(C, "airbnb");
const res = newRes("INT1", A, 10, 13);
const NOW = new Date("2026-12-08T15:30:00Z");

// 1. traslado real a través de moveService con el RPC real
const mv = await moveReservation({ id: res, toRoomId: B, actor: "Recepción [abcd1234]", expected: { room_id: A, check_in: d(10), check_out: d(13) }, now: NOW }, deps);
ok(mv.ok === true, "moveService + RPC real: traslado de la reserva A → B");
ok(q(`select room_id from hostal_reservations where id = ${res}`) === String(B) && q(`select notes from hostal_reservations where id = ${res}`).includes("Traslado de habitación: Hab IA → Hab IB por Recepción [abcd1234] el 08/12/2026 12:30"), "la reserva quedó en B y la nota de auditoría trae habitaciones, actor y hora de Santiago");
ok(q(`select notes from hostal_reservations where id = ${res}`).startsWith("nota INT1\n"), "la nota previa se conserva");

// 2. exportación iCal refleja el traslado (incluida la salida real por buildIcs)
ok(!exportIds(calA).includes(res) && exportIds(calB).includes(res), "exportación iCal: la reserva sale del calendario de A y entra al de B");
const ics = buildIcs((JSON.parse(q(`select public.hostal_ical_export_events('${exportToken(calB)}')`)).events), NOW);
ok(/BEGIN:VEVENT/.test(ics) && !/Huésped|nota INT1|Traslado/.test(ics), "el .ics generado contiene el evento y no filtra nombres ni notas");

// 3. una importación iCal posterior sobre A (ya libre) no genera cruce, y sobre B (ocupada) lo registra sin tocar la reserva
const s1 = await sync(calA, cal(vevent("ev-a", 10, 13)));
ok(s1.status === "ok" && (s1.counts as any).conflicts === 0, "importación iCal en la habitación origen: sin conflicto (el traslado la había liberado)");
const s2 = await sync(calB, cal(vevent("ev-b", 11, 12)));
ok(s2.status === "ok" && (s2.counts as any).conflicts === 1, "importación iCal que cae sobre la reserva trasladada: conflicto REGISTRADO");
ok(q(`select room_id from hostal_reservations where id = ${res}`) === String(B) && q(`select status from hostal_reservations where id = ${res}`) === "confirmed", "la importación NO mueve, cancela ni pisa la reserva");

// 4. opciones del calendario con bloqueos externos
const opts: any = await getMoveOptions(res, deps);
const by = Object.fromEntries(opts.options.map((o: any) => [o.room_id, o]));
ok(opts.movable === true && by[A].ok === false && by[A].reason === "occupied", "opciones: la habitación A queda «ocupada» por el bloqueo importado de Booking");
ok(by[C].ok === true, "opciones: una habitación sin bloqueo sigue disponible");
const toA = await moveReservation({ id: res, toRoomId: A, actor: "x", now: NOW }, deps);
ok(toA.ok === false && (toA as any).status === 409 && (toA as any).error === "habitacion_ocupada", "traslado hacia una habitación con bloqueo externo: 409 habitacion_ocupada");

// 5. el bloqueo externo vinculado a una unidad física NO se traslada
const blockId = Number(q(`select id from hostal_reservations where room_id = ${A} and source = 'ical:booking' limit 1`));
const mvBlock: any = await moveReservation({ id: blockId, toRoomId: C, actor: "x", now: NOW }, deps);
ok(mvBlock.ok === false && mvBlock.status === 422 && mvBlock.reason === "imported_channel", "bloqueo importado: el servicio responde 422 imported_channel");
ok(q(`select room_id from hostal_reservations where id = ${blockId}`) === String(A) && q(`select count(*) from hostal_ical_events where reservation_id = ${blockId} and state = 'active'`) === "1", "el bloqueo conserva su habitación y su vínculo con el evento del canal");
const bo: any = await getMoveOptions(blockId, deps);
ok(bo.movable === false && bo.options.every((o: any) => !o.ok && o.reason === "imported_channel"), "opciones del bloqueo: ninguna habitación disponible");

// 6. el feed sigue siendo la fuente de verdad: si el canal cancela, la ocupación se libera y el traslado vuelve a ser posible
const s3 = await sync(calA, cal());
ok(s3.status === "held", "feed vacío con bloqueos vigentes: se retiene (protección existente de LB-35 intacta)");
await sync(calA, cal(vevent("otro", 50, 52))); // el feed ya no trae ev-a → se cancela
ok(q(`select status from hostal_reservations where id = ${blockId}`) === "cancelled", "el bloqueo desaparecido del feed se cancela (LB-35 sin cambios)");
const back: any = await moveReservation({ id: res, toRoomId: A, actor: "x", now: NOW }, deps);
ok(back.ok === true, "liberada la fecha por el canal, el traslado a A ahora se acepta");

// 7. traslado a habitación archivada
q(`update hostal_rooms set is_archived = true where id = ${C}`);
const toC: any = await moveReservation({ id: res, toRoomId: C, actor: "x", now: NOW }, deps);
ok(toC.ok === false && toC.reason === "room_archived", "habitación archivada (is_archived): excluida como destino");
const ob2: any = await getMoveOptions(res, deps);
ok(ob2.options.find((o: any) => o.room_id === C).reason === "room_archived", "las opciones marcan la habitación archivada para que el selector la oculte");

// 8. migración LB-36 ausente → falla cerrado, sin escribir
const noFn: MoveDeps = { ...deps, atomicMove: async () => { throw new Error("hostal_move_reservation: Could not find the function public.hostal_move_reservation in the schema cache"); } };
const before503 = q(`select room_id from hostal_reservations where id = ${res}`);
const r503: any = await moveReservation({ id: res, toRoomId: B, actor: "x", now: NOW }, noFn);
ok(r503.status === 503 && r503.error === "traslado_no_disponible" && q(`select room_id from hostal_reservations where id = ${res}`) === before503, "sin la migración LB-36: 503 traslado_no_disponible y no se escribe nada");

console.log(`\n${n} comprobaciones de integración correctas`);
})().catch((e) => { console.error(e); process.exit(1); });

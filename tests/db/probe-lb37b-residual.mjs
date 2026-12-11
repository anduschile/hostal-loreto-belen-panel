// Sondeo del interbloqueo residual teórico de LB-37B: dos importaciones del MISMO calendario + edición manual de un bloqueo recién creado.
import { spawn, spawnSync } from "node:child_process";
const psql = process.env.LB_PSQL; const raw = process.env.LB_TEST_DB_URL; const u = new URL(raw); const db = u.pathname.slice(1);
process.env.PGPASSWORD = decodeURIComponent(u.password); process.env.PGOPTIONS = "-c lc_messages=C"; process.env.PGCLIENTENCODING = "UTF8";
const conn = () => { const x = new URL(raw); x.password = ""; return x.toString(); };
const q = (sql) => spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn()], { input: sql, encoding: "utf8" }).stdout.trim();
const ses = (sql, delay = 0) => new Promise((res) => setTimeout(() => { const p = spawn(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", conn()]); let o = "", e = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (e += d)); p.on("close", (c) => res({ code: c, out: o, err: e })); p.stdin.end(sql); }, delay));
const D = (k) => `(((now() at time zone 'America/Punta_Arenas')::date) + ${k})`;
let dead = 0, other = 0; const N = Number(process.argv[2] || 10);
for (let i = 0; i < N; i++) {
    const room = q(`insert into hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('RS${Date.now() % 100000}${i}','RS','doble','disponible',4,1,80) returning id;`).split("\n")[0];
    const cal = q(`insert into hostal_ical_calendars (room_id, channel, is_active, import_url) values (${room}, 'booking', true, 'https://ical.example.invalid/rs${Date.now()}${i}') returning id;`).split("\n")[0];
    const b = 6000 + i * 20;
    const f = (u, a, c) => `jsonb_build_object('uid','${u}','start_date',${D(a)},'end_date',${D(c)})`;
    const s1 = `select hostal_ical_apply_feed('${cal}', jsonb_build_array(${f("u2", b, b + 4)}), 'cron');`;           // sync2: crea u2 y retiene el candado
    const s2 = `select hostal_ical_apply_feed('${cal}', jsonb_build_array(${f("u2", b, b + 5)}), 'cron');`;           // sync1: cambia las fechas de u2
    const code = `(select 'IC' || upper(substr(md5('${cal}' || ':u2'), 1, 12)))`;
    const edit = `do $$ declare v bigint; begin loop select id into v from hostal_reservations where code = ${code}; exit when v is not null; perform pg_sleep(0.002); end loop;
        perform 1 from hostal_reservations where id = v for update; perform pg_sleep(0.3);
        update hostal_reservations set check_in = ${D(b + 8)}, check_out = ${D(b + 10)} where id = v; end $$;`;
    const [a, c, e] = await Promise.all([ses(`begin; ${s1} select pg_sleep(1.0); commit;`, 0), ses(s2, 300), ses(edit, 350)]);
    const dl = /deadlock/i.test(a.err + c.err + e.err); if (dl) dead++; else if (a.code || c.code || e.code) other++;
    console.log(`intento ${i + 1}: sync2=${a.code} sync1=${c.code} edición=${e.code} ${dl ? "INTERBLOQUEO" : ""}`);
}
console.log(`interbloqueos=${dead}/${N} otros errores=${other}`);

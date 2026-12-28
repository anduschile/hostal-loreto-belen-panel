// LB-COORD-28 — un feed con eventos ilegibles no se aplica: omitirlos equivaldría a cancelarlos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncCalendar, type Db } from "../src/lib/ical/sync";

const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR", ""].join("\r\n");
const event = (uid: string, start: string, end: string) => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;VALUE=DATE:${start}\r\nDTEND;VALUE=DATE:${end}\r\nEND:VEVENT`;
async function run(text: string) {
    const calls: string[] = [];
    const db: Db = { async rpc(fn) {
        calls.push(fn);
        if (fn === "hostal_ical_review_ready") return { data: true, error: null };
        if (fn === "hostal_ical_get_sync_target") return { data: [{ id: "c", channel: "airbnb", import_url: "https://www.airbnb.com/ficticio", is_active: true, last_sync_at: null }], error: null };
        return { data: { held_empty_feed: false }, error: null };
    } };
    return { out: await syncCalendar(db, "c", { env: { LB_ICAL_SYNC: "1" }, fetchText: async () => text }), calls };
}

test("feed completo se aplica; con un evento ilegible o truncado no se aplica nada y se registra el fallo", async () => {
    const good = await run(cal(event("a", "20270301", "20270303")));
    assert.equal(good.out.status, "ok");
    assert.ok(good.calls.includes("hostal_ical_apply_feed"));
    for (const text of [cal(event("a", "20270301", "20270303"), event("b", "2027XX01", "20270305")), cal(event("a", "20270301", "20270303"), event("b", "20270305", "20270305")),
        cal(event("a", "20270301", "20270303")).replace("END:VCALENDAR", ""), "<html>error</html>", ""]) {
        const bad = await run(text);
        assert.equal(bad.out.status, "error");
        assert.equal(bad.out.counts, undefined);
        assert.ok(!bad.calls.includes("hostal_ical_apply_feed"));
        assert.ok(bad.calls.includes("hostal_ical_record_failure"));
    }
});

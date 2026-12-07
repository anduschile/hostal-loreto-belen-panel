// LB-35 — iCal de exportación: formato RFC 5545 y privacidad (solo fechas).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIcs, foldLine } from "../src/lib/ical/builder";
import { parseIcs } from "../src/lib/ical/parser";
import { EXPORT_SUMMARY, OWN_UID_DOMAIN } from "../src/lib/ical/config";

const NOW = new Date(Date.UTC(2026, 11, 7, 15, 30, 0));

test("estructura: VCALENDAR/VEVENT, CRLF y CRLF final, fechas DATE con DTEND exclusivo", () => {
    const ics = buildIcs([{ id: 12, check_in: "2026-12-10", check_out: "2026-12-12" }], NOW);
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
    assert.ok(!/[^\r]\n/.test(ics), "todos los saltos son CRLF");
    assert.match(ics, /DTSTART;VALUE=DATE:20261210\r\n/);
    assert.match(ics, /DTEND;VALUE=DATE:20261212\r\n/);
    assert.match(ics, new RegExp(`UID:lb-res-12@${OWN_UID_DOMAIN.replace(/\./g, "\\.")}\r\n`));
    assert.match(ics, /DTSTAMP:20261207T153000Z\r\n/);
    assert.match(ics, new RegExp(`SUMMARY:${EXPORT_SUMMARY}\r\n`));
    assert.match(ics, /VERSION:2\.0/);
});

test("sin eventos sigue siendo un calendario válido", () => {
    const ics = buildIcs([], NOW);
    assert.equal(parseIcs(ics, { channel: "booking" }).events.length, 0);
    assert.ok(!ics.includes("BEGIN:VEVENT"));
});

test("privacidad: aunque el objeto traiga más campos (nombre, teléfono, notas, importe) nada de eso se publica", () => {
    const hostile = { id: 5, check_in: "2026-12-10", check_out: "2026-12-12", guest_name: "Nombre Ficticio", phone: "+56 9 5555 0100", notes: "nota privada", total_price: 123456, code: "R-SECRETO", email: "x@ejemplo.invalid" };
    const ics = buildIcs([hostile as never], NOW);
    assert.ok(!/Nombre|5555|privada|123456|SECRETO|ejemplo/i.test(ics));
    assert.ok(/SUMMARY:No disponible/.test(ics));
});

test("inyección: fechas o ids con saltos de línea o formato inválido se descartan, no se escriben", () => {
    const ics = buildIcs([
        { id: 1, check_in: "2026-12-10\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nSUMMARY:Hack", check_out: "2026-12-12" },
        { id: -3, check_in: "2026-12-10", check_out: "2026-12-12" },
        { id: 2.5, check_in: "2026-12-10", check_out: "2026-12-12" },
        { id: 4, check_in: "2026-12-12", check_out: "2026-12-10" },
        { id: 9, check_in: "2026-12-14", check_out: "2026-12-15" },
    ], NOW);
    assert.equal((ics.match(/BEGIN:VEVENT/g) ?? []).length, 1);
    assert.ok(!ics.includes("Hack"));
    assert.match(ics, /lb-res-9@/);
});

test("plegado: ninguna línea supera 75 octetos y el desplegado recompone el original (incluye UTF-8)", () => {
    const long = "X-LARGA:" + "ñandú-".repeat(40);
    const folded = foldLine(long);
    for (const l of folded.split("\r\n")) assert.ok(new TextEncoder().encode(l).length <= 75, `línea de ${new TextEncoder().encode(l).length} octetos`);
    assert.equal(folded.replace(/\r\n /g, ""), long);
    assert.equal(foldLine("corta"), "corta");
    for (const l of buildIcs([{ id: 1, check_in: "2026-12-10", check_out: "2026-12-12" }], NOW).split("\r\n")) assert.ok(l.length <= 75);
});

test("round-trip: lo exportado es un calendario válido y se reconoce entero como propio (sin ciclo)", () => {
    const events = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, check_in: "2026-12-10", check_out: "2026-12-11" }));
    const r = parseIcs(buildIcs(events, NOW), { channel: "airbnb" });
    assert.equal(r.events.length, 0);
    assert.equal(r.stats.own, 40);
    assert.equal(r.stats.total, 40);
});

// LB-35 — lector de iCal: Booking/Airbnb con datos FICTICIOS. Módulo puro: sin red ni base.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseIcs, IcalParseError, addDays, diffDays } from "../src/lib/ical/parser";
import { buildIcs } from "../src/lib/ical/builder";
import { OWN_UID_DOMAIN } from "../src/lib/ical/config";

const ev = (lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Ficticio//ES", ...events, "END:VCALENDAR", ""].join("\r\n");
const dateEv = (uid: string, s: string, e: string, summary = "CLOSED - Not available", extra: string[] = []) =>
    ev([`UID:${uid}`, `DTSTART;VALUE=DATE:${s}`, `DTEND;VALUE=DATE:${e}`, `SUMMARY:${summary}`, ...extra]);
const P = (text: string, channel: "booking" | "airbnb" = "booking") => parseIcs(text, { channel });

test("Booking: evento de día completo; DTEND es exclusivo (la noche de salida queda libre)", () => {
    const r = P(cal(dateEv("b-1", "20261210", "20261212")));
    assert.deepEqual(r.events, [{ uid: "b-1", start_date: "2026-12-10", end_date: "2026-12-12" }]);
    assert.equal(r.stats.imported, 1);
});

test("fechas límite: fin de mes, fin de año y 29 de febrero bisiesto", () => {
    assert.deepEqual(P(cal(dateEv("m", "20261231", "20270102"))).events[0], { uid: "m", start_date: "2026-12-31", end_date: "2027-01-02" });
    assert.deepEqual(P(cal(dateEv("l", "20280228", "20280301"))).events[0], { uid: "l", start_date: "2028-02-28", end_date: "2028-03-01" });
    assert.equal(P(cal(dateEv("l2", "20280229", "20280301"))).events.length, 1);
    assert.equal(P(cal(dateEv("nl", "20270229", "20270301"))).events.length, 0, "29 de febrero de un año no bisiesto es inválido");
    assert.equal(P(cal(dateEv("nl", "20270229", "20270301"))).stats.invalid, 1);
    assert.equal(addDays("2026-12-31", 1), "2027-01-01");
    assert.equal(diffDays("2026-12-10", "2026-12-13"), 3);
});

test("fechas inválidas se omiten con aviso, sin romper el resto", () => {
    const r = P(cal(dateEv("ok", "20261210", "20261212"), dateEv("mes13", "20261310", "20261312"), dateEv("fin<ini", "20261212", "20261210"), dateEv("igual", "20261210", "20261210"), dateEv("viejo", "19990101", "19990103"), dateEv("lejano", "20261201", "20301201")));
    assert.deepEqual(r.events.map((e) => e.uid), ["ok"]);
    assert.equal(r.stats.invalid, 5);
    assert.ok(r.warnings.length >= 5);
});

test("sin DTEND (DATE) dura 1 día; DURATION de días/semanas; DURATION no soportada se omite", () => {
    assert.equal(P(cal(ev(["UID:a", "DTSTART;VALUE=DATE:20261210"]))).events[0].end_date, "2026-12-11");
    assert.equal(P(cal(ev(["UID:a", "DTSTART;VALUE=DATE:20261210", "DURATION:P3D"]))).events[0].end_date, "2026-12-13");
    assert.equal(P(cal(ev(["UID:a", "DTSTART;VALUE=DATE:20261210", "DURATION:P1W"]))).events[0].end_date, "2026-12-17");
    assert.equal(P(cal(ev(["UID:a", "DTSTART;VALUE=DATE:20261210", "DURATION:PT5H"]))).events.length, 0);
});

test("eventos con hora: se usa el día; UTC cercano a medianoche se convierte a la hora de Magallanes (UTC-3)", () => {
    const r = P(cal(ev(["UID:t1", "DTSTART:20261210T150000", "DTEND:20261212T110000"])));
    assert.deepEqual(r.events[0], { uid: "t1", start_date: "2026-12-10", end_date: "2026-12-12" });
    // 02:00Z del 10 = 23:00 del 9 en el hostal
    const z = P(cal(ev(["UID:t2", "DTSTART:20261210T020000Z", "DTEND:20261212T140000Z"])));
    assert.deepEqual(z.events[0], { uid: "t2", start_date: "2026-12-09", end_date: "2026-12-12" });
    // mismo día con hora: ocupa al menos ese día
    assert.deepEqual(P(cal(ev(["UID:t3", "DTSTART:20261210T100000", "DTEND:20261210T180000"]))).events[0], { uid: "t3", start_date: "2026-12-10", end_date: "2026-12-11" });
});

test("líneas plegadas, saltos CRLF/LF/CR, BOM y parámetros con comillas", () => {
    const folded = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:muy-larg\n o-uid\nDTSTART;VALUE=DATE:20261210\nDTEND;VALUE=DATE:20261211\nSUMMARY;LANGUAGE=\"es:CL\":Reserved\nEND:VEVENT\nEND:VCALENDAR\n";
    for (const text of [folded, folded.replace(/\n/g, "\r\n"), folded.replace(/\n/g, "\r"), "\uFEFF" + folded]) {
        const r = P(text);
        assert.equal(r.events.length, 1);
        assert.equal(r.events[0].uid, "muy-largo-uid");
    }
});

test("STATUS:CANCELLED y TRANSP:TRANSPARENT no ocupan", () => {
    const r = P(cal(dateEv("c", "20261210", "20261212", "x", ["STATUS:CANCELLED"]), dateEv("t", "20261214", "20261215", "x", ["TRANSP:TRANSPARENT"]), dateEv("v", "20261220", "20261221", "x", ["STATUS:CONFIRMED"])));
    assert.deepEqual(r.events.map((e) => e.uid), ["v"]);
    assert.equal(r.stats.cancelledInFeed, 1);
    assert.equal(r.stats.transparent, 1);
});

test("marcador genérico de Airbnb: solo se omite en Airbnb; «CLOSED - Not available» de Booking SÍ es una reserva", () => {
    const air = cal(dateEv("a1", "20261210", "20261212", "Reserved"), dateEv("a2", "20261301", "20261302", "x"), dateEv("w", "20270101", "20270601", "Airbnb (Not available)"));
    const a = P(air, "airbnb");
    assert.deepEqual(a.events.map((e) => e.uid), ["a1"]);
    assert.equal(a.stats.placeholders, 1);
    // En Booking el mismo texto de resumen NO se descarta (Booking publica sus reservas como «CLOSED - Not available»)
    const b = P(cal(dateEv("b1", "20261210", "20261212", "CLOSED - Not available"), dateEv("b2", "20270101", "20270102", "Airbnb (Not available)")), "booking");
    assert.deepEqual(b.events.map((e) => e.uid), ["b1", "b2"]);
});

test("UID: ausente → clave por fechas; repetido idéntico → uno; repetido con otras fechas → claves compuestas estables", () => {
    const noUid = P(cal(ev(["DTSTART;VALUE=DATE:20261210", "DTEND;VALUE=DATE:20261212"])));
    assert.equal(noUid.events[0].uid, "nouid:2026-12-10_2026-12-12");
    assert.equal(P(cal(dateEv("d", "20261210", "20261212"), dateEv("d", "20261210", "20261212"))).events.length, 1);
    const a = P(cal(dateEv("d", "20261210", "20261212"), dateEv("d", "20261215", "20261217")));
    const b = P(cal(dateEv("d", "20261215", "20261217"), dateEv("d", "20261210", "20261212")));
    assert.deepEqual(a.events.map((e) => e.uid).sort(), ["d#2026-12-10_2026-12-12", "d#2026-12-15_2026-12-17"]);
    assert.deepEqual(a.events.map((e) => e.uid).sort(), b.events.map((e) => e.uid).sort(), "la clave no depende del orden del feed");
});

test("recurrentes: se importa la primera ocurrencia con aviso; las excepciones (RECURRENCE-ID) se ignoran", () => {
    const r = P(cal(dateEv("r", "20261210", "20261211", "x", ["RRULE:FREQ=WEEKLY;COUNT=4"]), dateEv("r", "20261217", "20261218", "x", ["RECURRENCE-ID;VALUE=DATE:20261217"])));
    assert.equal(r.events.length, 1);
    assert.equal(r.stats.recurring, 1);
    assert.equal(r.stats.overrides, 1);
    assert.ok(r.warnings.some((w) => /recurrente/.test(w)));
});

test("la salida solo contiene uid y fechas: DESCRIPTION, teléfonos y enlaces jamás se leen", () => {
    const r = P(cal(dateEv("p", "20261210", "20261212", "Reserved", ["DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMABC\\nPhone Number (Last 4 Digits): 4321", "ATTENDEE;CN=Persona Ficticia:mailto:persona@example.invalid", "LOCATION:Casa ficticia"])), "airbnb");
    assert.deepEqual(Object.keys(r.events[0]).sort(), ["end_date", "start_date", "uid"]);
    assert.ok(!JSON.stringify(r).match(/4321|HMABC|persona|ficticia|airbnb\.com/i));
});

test("rechaza lo que no es un calendario completo (nunca se interpreta como «sin reservas»)", () => {
    for (const bad of ["", "   ", "<!doctype html><html><body>Error</body></html>", "{\"error\":\"forbidden\"}", "BEGIN:VEVENT\nUID:x\nEND:VEVENT"]) {
        assert.throws(() => P(bad), IcalParseError, bad.slice(0, 20));
    }
    const full = cal(dateEv("a", "20261210", "20261211"));
    assert.throws(() => P(full.replace("END:VCALENDAR\r\n", "")), /incompleto/, "falta END:VCALENDAR (descarga cortada)");
    assert.throws(() => P(full.replace("END:VEVENT\r\n", "")), /incompleto/, "evento sin cerrar");
    assert.deepEqual(P(cal()).events, [], "un calendario completo sin eventos sí es un feed vacío válido");
});

test("límite de eventos y feed grande", () => {
    const many = Array.from({ length: 1500 }, (_, i) => dateEv(`u${i}`, "20261210", "20261211"));
    const t0 = Date.now();
    assert.equal(P(cal(...many)).events.length, 1500);
    assert.ok(Date.now() - t0 < 2000, "1500 eventos se leen en menos de 2 s");
    assert.throws(() => P(cal(...Array.from({ length: 5001 }, (_, i) => dateEv(`u${i}`, "20261210", "20261211")))), /demasiados/);
});

test("los eventos que publicamos nosotros se ignoran (anti-ciclo), en cualquier capitalización", () => {
    const own = buildIcs([{ id: 7, check_in: "2026-12-10", check_out: "2026-12-12" }, { id: 8, check_in: "2026-12-20", check_out: "2026-12-21" }]);
    const r = P(own);
    assert.deepEqual(r.events, []);
    assert.equal(r.stats.own, 2);
    assert.equal(P(cal(dateEv(`LB-RES-1@${OWN_UID_DOMAIN.toUpperCase()}`, "20261210", "20261211"))).stats.own, 1);
    // un UID ajeno que solo se parece no se descarta
    assert.equal(P(cal(dateEv(`x@no-${OWN_UID_DOMAIN}.otro.com`, "20261210", "20261211"))).events.length, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import ReservationBlock from "../src/app/panel/calendario/ReservationBlock";
import { reservationTooltipFacts } from "../src/lib/reservations/tooltipFacts";

const base = {
    id: 10, code: "PRB-010", room_id: 1, guest_id: 5, guest_name: "Persona Ficticia Cinco",
    check_in: "2026-12-19", check_out: "2026-12-22", status: "confirmed" as const,
    total_price: 1000, adults: 4, children: 0,
};

test("LB-CAL-03: todos los nombres registrados, titular y ocupación conservados; no deducir pasajeros", () => {
    const facts = reservationTooltipFacts({ ...base, companions_json: [
        { name: "Persona Ficticia Dos", document: "PRIVATE-DOCUMENT", guest_id: 2 },
        { name: "Persona Ficticia Tres", email: "private@example.invalid" },
        { name: "Acompañante Pendiente Tres Ficticio", phone: "PRIVATE-PHONE" },
    ] });
    assert.equal(facts.guest, base.guest_name);
    assert.equal(facts.guests, "4 adultos · 0 niños");
    assert.deepEqual(facts.companionNames, ["Persona Ficticia Dos", "Persona Ficticia Tres", "Acompañante Pendiente Tres Ficticio"]);
    assert.equal(facts.unnamedCompanions, 0);
    assert.ok(!JSON.stringify(facts).includes("PRIVATE"));
    assert.ok(!JSON.stringify(facts).includes("private@example"));
});

test("LB-CAL-03: formatos existentes name/full_name/string, espacios y entradas sin nombre", () => {
    const facts = reservationTooltipFacts({ ...base, companions_json: [
        " Nombre Uno ", { full_name: " Nombre Dos " }, { name: " ", full_name: "Nombre Tres" },
        { name: 123, guest_id: 8 }, null, {}, " ",
    ] });
    assert.deepEqual(facts.companionNames, ["Nombre Uno", "Nombre Dos", "Nombre Tres"]);
    assert.equal(facts.unnamedCompanions, 4);
});

test("LB-CAL-03: ausencia o dato no interpretable no inventa identidades a partir de adultos/niños/notas", () => {
    for (const value of [undefined, null, [], {}, "not JSON", '[{"name":"No es un array guardado"}]']) {
        const facts = reservationTooltipFacts({ ...base, adults: 3, children: 2, companions_json: value });
        assert.deepEqual(facts.companionNames, []);
        assert.equal(facts.unnamedCompanions, 0);
        assert.equal(facts.guests, "3 adultos · 2 niños");
    }
});

test("LB-CAL-03: conserva todos los registros, incluso nombres coincidentes y texto largo", () => {
    const names = ["Ana Ficticia", "Ana Ficticia", "Nombre largo ".repeat(15) + "Final"];
    assert.deepEqual(reservationTooltipFacts({ ...base, companions_json: names }).companionNames, names);
});

test("LB-CAL-03: +N permanece en barras compactas semana/mes; no expone nombres/documentos antes del hover", () => {
    for (const viewMode of ["week", "month"] as const) {
        const html = renderToString(createElement(ReservationBlock, {
            reservation: { ...base, companions_json: [{ name: "PRIVADO Uno", document: "DOC-PRIVATE" }, { name: "PRIVADO Dos" }] },
            viewMode, onClick: () => {},
        }));
        assert.ok(html.replace(/<!--.*?-->/g, "").includes("+2"));
        assert.ok(html.includes(base.guest_name));
        assert.ok(!html.includes("PRIVADO"));
        assert.ok(!html.includes("DOC-PRIVATE"));
    }
});

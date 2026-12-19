// PANEL-57A/57B: tooltip del calendario en un portal, compacto, con retardo, y sin romper el arrastre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import ReservationBlock, { TOOLTIP_DELAY_MS } from "../src/app/panel/calendario/ReservationBlock";
import { reservationTooltipFacts } from "../src/lib/reservations/tooltipFacts";

const src = readFileSync(new URL("../src/app/panel/calendario/ReservationBlock.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const base: any = { id: 1, room_id: 1, guest_id: 1, guest_name: "Ana Prueba", check_in: "2027-03-02", check_out: "2027-03-05", status: "confirmed", total_price: 1000, adults: 2, children: 0, code: "PRB-1" };

test("el tooltip se renderiza con createPortal sobre document.body (no dentro del bloque con overflow-hidden)", () => {
    assert.match(src, /import \{ createPortal \} from "react-dom"/);
    assert.match(src, /createPortal\(/);
    assert.match(src, /document\.body/);
    assert.match(src, /data-testid="reservation-tooltip"/);
});

test("PANEL-57B: tooltip compacto, ancho máximo 300 px, sin eventos de puntero", () => {
    assert.match(src, /max-w-\[300px\]/);
    assert.match(src, /pointer-events-none/);
    for (const k of ["tooltip-codigo", "tooltip-huesped", "tooltip-estado", "tooltip-habitacion", "tooltip-importe"]) assert.ok(src.includes(k), k);
    const tooltip = src.split('data-testid="reservation-tooltip"')[1];
    for (const prohibido of ["notes", "companions_json", "billing", "paymentMethod", "email", "phone"]) assert.ok(!tooltip.includes(prohibido), `el tooltip no debe usar ${prohibido}`);
});

test("PANEL-57B: aparece tras ~500 ms de hover estable y no durante un arrastre", () => {
    assert.equal(TOOLTIP_DELAY_MS, 500);
    assert.match(src, /setTimeout\([\s\S]{0,80}TOOLTIP_DELAY_MS/);
    assert.match(src, /e\.buttons !== 0 \|\| isDragging/);
    assert.match(src, /tipVisible && !isDragging/);
});

test("PANEL-57B: se cancela al presionar, arrastrar, hacer clic, abrir traslado y salir", () => {
    assert.match(src, /onMouseDown=\{cancelTip\}/);
    assert.match(src, /onDragStart=[\s\S]{0,300}cancelTip\(\)/);
    assert.match(src, /cancelTip\(\);[\s\S]{0,60}onClick\(reservation\)/);
    assert.match(src, /cancelTip\(\);[\s\S]{0,60}onMoveClick\(reservation\)/);
    assert.match(src, /onMouseLeave=[\s\S]{0,120}cancelTip\(\)/);
});

test("PANEL-57B (causa raíz): el bloque arrastrable NO usa user-select:none (Chrome dejaría de entregar 'drop'); la selección se evita con selectstart", () => {
    const antesDelTooltip = src.split('data-testid="reservation-tooltip"')[0];
    assert.ok(!/select-none/.test(antesDelTooltip), "select-none en el bloque arrastrable rompe el arrastre");
    assert.ok(!/userSelect/.test(src), "no tocar document.body.style.userSelect");
    assert.match(src, /addEventListener\("selectstart"/);
});

test("PANEL-57B: datos del tooltip (solo lo esencial)", () => {
    const f = reservationTooltipFacts({ ...base, company_name: " ACME ", notes: "NOTA", companions: [1] } as any, "Hab 101");
    assert.deepEqual(Object.keys(f).sort(), ["amount", "checkIn", "checkOut", "code", "companionNames", "company", "guest", "guests", "room", "status", "unnamedCompanions"]);
    assert.equal(f.status, "Confirmada");
    assert.equal(f.company, "ACME");
    assert.equal(f.room, "Hab 101");
    assert.equal(f.guests, "2 adultos · 0 niños");
    assert.equal(f.checkIn, "2027-03-02");
    assert.ok(!JSON.stringify(f).includes("NOTA"));
    assert.equal(reservationTooltipFacts({ ...base, adults: 1, children: 1, guest_name: " " } as any).guests, "1 adulto · 1 niño");
    assert.equal(reservationTooltipFacts({ ...base, guest_name: "" } as any).guest, "Sin huésped");
});

test("el bloque se renderiza sin tooltip hasta que hay hover (SSR) y con la etiqueta de habitación opcional", () => {
    const html = renderToString(createElement(ReservationBlock, { reservation: base, onClick: () => {}, viewMode: "week", roomLabel: "Hab 101" } as any));
    assert.ok(html.includes("Ana Prueba"));
    assert.ok(!html.includes("reservation-tooltip"));
    const sin = renderToString(createElement(ReservationBlock, { reservation: base, onClick: () => {}, viewMode: "month" } as any));
    assert.ok(sin.includes("Ana Prueba"));
});

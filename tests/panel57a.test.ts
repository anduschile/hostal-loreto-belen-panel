// PANEL-57A: el tooltip del calendario se dibuja en un portal (fuera del bloque, que recorta con overflow-hidden).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import ReservationBlock from "../src/app/panel/calendario/ReservationBlock";

const src = readFileSync(new URL("../src/app/panel/calendario/ReservationBlock.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const base: any = { id: 1, room_id: 1, guest_id: 1, guest_name: "Ana Prueba", check_in: "2027-03-02", check_out: "2027-03-05", status: "confirmed", total_price: 1000, adults: 2, children: 0, code: "PRB-1" };

test("el tooltip se renderiza con createPortal sobre document.body (no dentro del bloque con overflow-hidden)", () => {
    assert.match(src, /import \{ createPortal \} from "react-dom"/);
    assert.match(src, /createPortal\(/);
    assert.match(src, /document\.body/);
    assert.match(src, /data-testid="reservation-tooltip"/);
});

test("el tooltip incluye código, huésped, estado traducido, habitación y fechas", () => {
    for (const k of ["tooltip-codigo", "tooltip-huesped", "tooltip-habitacion", "reservationStatusLabel(reservation.status)", "Entrada", "Salida"]) assert.ok(src.includes(k), k);
});

test("se oculta al iniciar un arrastre, al abrir el formulario y al abrir el traslado", () => {
    assert.match(src, /hover && !isDragging/);
    assert.match(src, /onDragStart=[\s\S]{0,200}setHover\(false\)/);
    assert.match(src, /e\.stopPropagation\(\);\s*setHover\(false\);\s*onClick\(reservation\)/);
    assert.match(src, /setHover\(false\); onMoveClick\(reservation\)/);
});

test("el bloque se renderiza sin tooltip hasta que hay hover (SSR) y con la etiqueta de habitación opcional", () => {
    const html = renderToString(createElement(ReservationBlock, { reservation: base, onClick: () => {}, viewMode: "week", roomLabel: "Hab 101" } as any));
    assert.ok(html.includes("Ana Prueba"));
    assert.ok(!html.includes("reservation-tooltip"));
    const sin = renderToString(createElement(ReservationBlock, { reservation: base, onClick: () => {}, viewMode: "month" } as any));
    assert.ok(sin.includes("Ana Prueba"));
});

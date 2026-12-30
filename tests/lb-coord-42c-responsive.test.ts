// LB-COORD-42C: ajuste responsivo del Libro del Día (tablet) — comprobaciones de código fuente.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p: string) => fs.readFileSync(p, "utf8");
const daybook = read("src/app/panel/libro-dia/DaybookClient.tsx");
const sidebar = read("src/components/layout/Sidebar.tsx");
const layout = read("src/layouts/PanelLayout.tsx");

test("menu lateral plegable hasta 1024px (tablet) y fijo desde lg", () => {
    assert.match(sidebar, /lg:hidden fixed top-4 left-4/);
    assert.match(sidebar, /fixed lg:translate-x-0/);
    assert.doesNotMatch(sidebar, /md:translate-x-0|md:hidden/);
    assert.match(layout, /lg:ml-64/);
    assert.doesNotMatch(layout, /md:ml-64">/);
});

test("nombres de titulares y listas no se truncan", () => {
    assert.doesNotMatch(daybook, /line-clamp-1/);
    assert.doesNotMatch(daybook, /className="truncate"/);
    assert.match(daybook, /font-bold text-gray-900 break-words/);
});

test("rejilla por ancho minimo de tarjeta, sin forzar dos columnas", () => {
    assert.match(daybook, /grid-cols-\[repeat\(auto-fill,minmax\(min\(100%,22rem\),1fr\)\)\]/);
    assert.doesNotMatch(daybook, /md:grid-cols-2 xl:grid-cols-3/);
});

test("botones y logica de check-in/out se conservan", () => {
    assert.equal((daybook.match(/fetch\(/g) ?? []).length, 3);
});

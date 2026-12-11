// PANEL-57: código visible, búsqueda por código y estados en español (sin tocar los valores internos).
import { test, mock, before } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { reservationStatusLabel } from "../src/lib/reservations/statusLabel";
import { parseBuscarParam, rangeForCodeSearch, escapeLike } from "../src/lib/reservations/codeSearch";

test("statusLabel: estados conocidos en español; PENDING → «Pendiente de confirmación»", () => {
    assert.equal(reservationStatusLabel("pending"), "Pendiente de confirmación");
    assert.equal(reservationStatusLabel("confirmed"), "Confirmada");
    assert.equal(reservationStatusLabel("rechazada"), "Rechazada");
    assert.equal(reservationStatusLabel("checked_in"), "Check-in realizado");
    assert.equal(reservationStatusLabel("checked_out"), "Check-out realizado");
    assert.equal(reservationStatusLabel("cancelled"), "Cancelada");
    assert.equal(reservationStatusLabel("blocked"), "Bloqueada");
});

test("statusLabel: estado desconocido se muestra tal cual; vacío => «Sin estado»; no muta nada", () => {
    assert.equal(reservationStatusLabel("algo_nuevo"), "algo_nuevo");
    assert.equal(reservationStatusLabel(null), "Sin estado");
    assert.equal(reservationStatusLabel(undefined), "Sin estado");
    assert.equal(reservationStatusLabel("  "), "Sin estado");
});

test("buscar: parámetro vacío, múltiple o demasiado largo", () => {
    assert.equal(parseBuscarParam(undefined), null);
    assert.equal(parseBuscarParam("   "), null);
    assert.equal(parseBuscarParam(" PRB-007 "), "PRB-007");
    assert.equal(parseBuscarParam(["A", "B"]), "A");
    assert.equal(parseBuscarParam("x".repeat(65)), null);
});

test("buscar: los comodines LIKE se escapan (el texto se busca literalmente)", () => {
    assert.equal(escapeLike("W%_\\1"), "W\\%\\_\\\\1");
    assert.equal(escapeLike("PRB-007"), "PRB-007");
});

const fb = { from: "2026-12-01", to: "2026-12-01" };
const target = (status: string, source = "manual") => ({ code: "PRB-007", check_in: "2026-12-05", check_out: "2026-12-09", status, source });

test("rangeForCodeSearch: cualquier estado y origen => estadía + resaltado", () => {
    for (const st of ["pending", "confirmed", "checked_in", "checked_out", "rechazada", "cancelled"]) {
        assert.deepEqual(rangeForCodeSearch(target(st), undefined, undefined, fb), { from: "2026-12-05", to: "2026-12-09", highlightCode: "PRB-007" }, st);
    }
});

test("rangeForCodeSearch: sin resultado no cambia el rango; un rango propio en la URL se respeta", () => {
    assert.deepEqual(rangeForCodeSearch(null, undefined, undefined, fb), { ...fb, highlightCode: null });
    const own = { from: "2026-11-01", to: "2026-12-31" };
    assert.deepEqual(rangeForCodeSearch(target("confirmed"), own.from, own.to, own), { ...own, highlightCode: "PRB-007" });
});

before(() => {
    mock.module("next/navigation", { namedExports: { useRouter: () => ({ push() {}, refresh() {}, replace() {} }) } });
    mock.module(new URL("../src/components/reservations/ReservationFormModal.tsx", import.meta.url).href, { defaultExport: () => null });
});

const res = (id: number, code: string, status: string) => ({
    id, code, status, source: "web", check_in: "2026-12-10", check_out: "2026-12-12", hold_expires_at: null, total_price: null,
    hostal_rooms: { name: "Doble 1" }, hostal_guests: { full_name: `Huésped ${id}` },
});
async function render(extra: Record<string, unknown>, list: any[]) {
    const { default: ReservasList } = await import("../src/app/panel/reservas/ReservasList");
    return renderToString(createElement(ReservasList, { initialReservations: list, today: "2026-11-25", from: "2026-12-01", to: "2026-12-31", rooms: [], guests: [], ...extra } as any));
}

test("lista: muestra el código de cada reserva y el estado en español (el valor interno queda en data-status)", async () => {
    const html = await render({}, [res(1, "W1", "pending"), res(2, "W2", "confirmed"), res(3, "W3", "rechazada")]);
    for (const c of ["W1", "W2", "W3"]) assert.match(html, new RegExp(`Código: (<!-- -->)?${c}`));
    assert.match(html, /Estado: (<!-- -->)?Pendiente de confirmación/);
    assert.match(html, /Estado: (<!-- -->)?Confirmada/);
    assert.match(html, /Estado: (<!-- -->)?Rechazada/);
    assert.ok(!/Estado: (<!-- -->)?(pending|confirmed|rechazada)\b/.test(html), "ningún estado en inglés/crudo");
    assert.match(html, /data-status="pending"/);
    assert.match(html, /data-status="confirmed"/);
});

test("lista: el buscador por código existe, con el texto buscado, y los botones de solicitud web pendiente siguen", async () => {
    const html = await render({ searchedCode: "W1" }, [res(1, "W1", "pending")]);
    assert.match(html, /data-testid="reservas-buscador"/);
    assert.match(html, /name="buscar"/);
    assert.match(html, /value="W1"/);
    assert.match(html, />Confirmar</);
    assert.match(html, />Rechazar</);
});

test("lista: búsqueda de una reserva confirmada la resalta; el enlace del correo (sin búsqueda) sigue sin resaltarla", async () => {
    const con = await render({ highlightCode: "W2", searchedCode: "W2" }, [res(1, "W1", "pending"), res(2, "W2", "confirmed")]);
    assert.match(con, /id="reserva-2"[^>]*data-highlighted="true"/);
    const sin = await render({ highlightCode: "W2" }, [res(1, "W1", "pending"), res(2, "W2", "confirmed")]);
    assert.ok(!sin.includes("data-highlighted"));
});

test("lista: búsqueda sin resultado muestra un mensaje claro y no falla", async () => {
    const html = await render({ searchedCode: "NOEXISTE", searchNotFound: true }, [res(1, "W1", "pending")]);
    assert.match(html, /data-testid="reservas-buscar-sin-resultado"/);
    assert.match(html, /NOEXISTE/);
    const ok = await render({ searchedCode: "W1", searchNotFound: false }, [res(1, "W1", "pending")]);
    assert.ok(!ok.includes("reservas-buscar-sin-resultado"));
});

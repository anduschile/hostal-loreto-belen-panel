// LB-COT-02: máquina de estados comercial y de conversión (pura, datos ficticios).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    transitionCommercial, validateManualStatusChange, transitionConversion, canGenerateReservations,
    effectiveStatus, isExpired, todayInChile, MANUAL_STATUS_TARGETS,
} from "../src/lib/quotes/stateMachine";
import { QUOTE_STATUSES } from "../src/lib/quotes/calc";

const D = (iso: string) => new Date(iso);
const vig = "2026-12-10";

test("vigencia: el día valid_until sigue vigente (hora de Chile) y al día siguiente vence", () => {
    assert.equal(isExpired(vig, D("2026-12-10T23:30:00-03:00")), false);
    assert.equal(isExpired(vig, D("2026-12-11T00:01:00-03:00")), true);
    assert.equal(isExpired(null, D("2030-01-01T00:00:00Z")), false); // sin fecha: nunca vence
    // 01:00 UTC del 11 aún es 10 en Chile
    assert.equal(todayInChile(D("2026-12-11T01:00:00Z")), "2026-12-10");
    assert.equal(isExpired(vig, D("2026-12-11T01:00:00Z")), false);
});

test("estado efectivo: «enviada» vencida se ve «vencida»; el resto no cambia", () => {
    assert.equal(effectiveStatus({ status: "enviada", valid_until: vig }, D("2026-12-20T12:00:00Z")), "vencida");
    assert.equal(effectiveStatus({ status: "enviada", valid_until: vig }, D("2026-12-05T12:00:00Z")), "enviada");
    assert.equal(effectiveStatus({ status: "aceptada", valid_until: vig }, D("2026-12-20T12:00:00Z")), "aceptada");
});

test("flujo normal: borrador → enviada → aceptada / rechazada / vencida", () => {
    const now = D("2026-12-05T12:00:00Z");
    assert.deepEqual(transitionCommercial({ status: "borrador" }, { type: "enviar" }, now), { ok: true, next: "enviada" });
    for (const [ev, next] of [["aceptar", "aceptada"], ["rechazar", "rechazada"]] as const)
        for (const actor of ["cliente", "recepcion"] as const)
            assert.deepEqual(transitionCommercial({ status: "enviada", valid_until: vig }, { type: ev, actor }, now), { ok: true, next });
    assert.deepEqual(transitionCommercial({ status: "enviada", valid_until: vig }, { type: "vencer" }, now), { ok: true, next: "vencida" });
    assert.deepEqual(transitionCommercial({ status: "enviada", valid_until: vig }, { type: "reenviar" }, now), { ok: true, next: "enviada" });
});

test("no se acepta ni rechaza un borrador (no se salta el envío)", () => {
    for (const ev of [{ type: "aceptar", actor: "recepcion" }, { type: "aceptar", actor: "cliente" }, { type: "rechazar", actor: "recepcion" }, { type: "vencer" }] as const)
        assert.equal(transitionCommercial({ status: "borrador" }, ev).ok, false);
});

test("estados terminales no se reabren por ningún evento", () => {
    for (const status of ["aceptada", "rechazada", "vencida"] as const)
        for (const ev of [{ type: "enviar" }, { type: "reenviar" }, { type: "aceptar", actor: "cliente" }, { type: "rechazar", actor: "recepcion" }, { type: "vencer" }] as const)
            assert.equal(transitionCommercial({ status, valid_until: vig }, ev, D("2026-12-05T12:00:00Z")).ok, false, `${status} + ${ev.type}`);
});

test("una enviada con vigencia pasada no se acepta ni se reenvía", () => {
    const late = D("2026-12-20T12:00:00Z");
    assert.equal(transitionCommercial({ status: "enviada", valid_until: vig }, { type: "aceptar", actor: "cliente" }, late).ok, false);
    assert.equal(transitionCommercial({ status: "enviada", valid_until: vig }, { type: "reenviar" }, late).ok, false);
    assert.equal(transitionCommercial({ status: "enviada", valid_until: vig }, { type: "vencer" }, late).ok, true); // marcarla vencida sí
});

test("PATCH manual: solo enviada → aceptada/rechazada/vencida; todo lo demás se rechaza", () => {
    const now = D("2026-12-05T12:00:00Z");
    for (const from of QUOTE_STATUSES) for (const to of QUOTE_STATUSES) {
        const r = validateManualStatusChange({ status: from, valid_until: vig }, to, now);
        const allowed = MANUAL_STATUS_TARGETS[from].includes(to);
        assert.equal(r.ok, allowed, `${from} → ${to}`);
    }
    assert.equal(validateManualStatusChange({ status: "borrador" }, "aceptada", now).ok, false);
    assert.equal(validateManualStatusChange({ status: "rechazada", valid_until: vig }, "enviada", now).ok, false);
});

test("conversión: solo desde aceptada con aceptación del flujo nuevo; nunca retroactiva", () => {
    const base = { status: "aceptada" as const, conversion_status: "sin_reservas" as const };
    assert.equal(transitionConversion({ ...base, accepted_via: null }, { type: "solicitar" }).ok, false); // antigua
    assert.equal(transitionConversion({ ...base, accepted_via: undefined }, { type: "solicitar" }).ok, false);
    assert.equal(transitionConversion({ status: "enviada", conversion_status: "sin_reservas", accepted_via: "cliente" }, { type: "solicitar" }).ok, false);
    const p = transitionConversion({ ...base, accepted_via: "cliente" }, { type: "solicitar" });
    assert.deepEqual(p, { ok: true, next: "pendiente_asignacion" });
});

test("conversión: pendiente → conflicto → pendiente → generadas; generadas es final", () => {
    const q = (c: any) => ({ status: "aceptada" as const, conversion_status: c, accepted_via: "recepcion" as const });
    assert.deepEqual(transitionConversion(q("pendiente_asignacion"), { type: "conflicto" }), { ok: true, next: "conflicto_disponibilidad" });
    assert.deepEqual(transitionConversion(q("conflicto_disponibilidad"), { type: "resolver" }), { ok: true, next: "pendiente_asignacion" });
    assert.deepEqual(transitionConversion(q("pendiente_asignacion"), { type: "completar" }), { ok: true, next: "reservas_generadas" });
    for (const ev of ["solicitar", "conflicto", "resolver", "completar"] as const) assert.equal(transitionConversion(q("reservas_generadas"), { type: ev }).ok, false);
    assert.equal(transitionConversion(q("sin_reservas"), { type: "completar" }).ok, false); // no se salta la asignación
});

test("«Generar reservas» solo se ofrece cuando corresponde", () => {
    assert.equal(canGenerateReservations({ status: "aceptada", conversion_status: "pendiente_asignacion", accepted_via: "cliente" }), true);
    assert.equal(canGenerateReservations({ status: "aceptada", conversion_status: "conflicto_disponibilidad", accepted_via: "cliente" }), true);
    assert.equal(canGenerateReservations({ status: "aceptada", conversion_status: "reservas_generadas", accepted_via: "cliente" }), false);
    assert.equal(canGenerateReservations({ status: "aceptada", conversion_status: "pendiente_asignacion", accepted_via: null }), false);
    assert.equal(canGenerateReservations({ status: "enviada", conversion_status: "sin_reservas", accepted_via: "cliente" }), false);
});

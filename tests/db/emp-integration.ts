// LB-EMP — COMPATIBILIDAD C: el código REAL del servidor (repositorio, guarda de check-out, tablero) contra la base aislada con E01,
// con la bandera LB_EMP_DOC_CONTROL=1 encendida SOLO en este proceso. Lo lanza tests/db/run-emp.mjs (nunca apunta a Supabase).
// La base se adapta a la interfaz `Db` con psql como service_role; los datos son ficticios.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { guardCheckout, type DocPendingBody } from "../../src/lib/docs/checkoutGuard";
import { docControlEnabled, checkoutTime, HOSTAL_TZ } from "../../src/lib/docs/config";
import { addDocRef, adjustTerms, getCoverage, recordHistoricalEntry, DocError, getMissing, getReservationTerms, incorporateCurrent, incorporateHistorical, incorporationScope, invalidateDocRef, listRefs, loadControl, resolveCompanyChange, setCompanyTerms, verifyPending, type Db } from "../../src/lib/docs/repository";
import { addDays, horizonDay, localDay, summarize, zonedInstant } from "../../src/lib/docs/exitControl";

const url = process.env.LB_TEST_DB_URL!;
const psql = process.env.LB_PSQL || "psql";
assert.ok(url && /127\.0\.0\.1|localhost/.test(url) && /lbcot_test/.test(url), "solo base local aislada");
assert.equal(docControlEnabled(), true, "la bandera está encendida en este proceso aislado");

function run(sql: string): { out: string; err: string; ok: boolean } {
    const r = spawnSync(psql, ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", url], { input: sql, encoding: "utf8", env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
    return { out: r.stdout.trim(), err: r.stderr.trim(), ok: r.status === 0 };
}
const admin = (sql: string) => { const r = run(sql); assert.ok(r.ok, r.err); return r.out; };
const lit = (v: unknown): string => v === null || v === undefined ? "NULL" : typeof v === "number" || typeof v === "boolean" ? String(v)
    : typeof v === "string" ? `'${v.replace(/'/g, "''")}'` : `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const TABLE_FNS = new Set(["hostal_emp_doc_control", "hostal_emp_pending_verifications", "hostal_emp_incorporation_scope"]);

/** Db real sobre psql, como service_role. `failOn`: RPC que deben fallar (para simular un fallo técnico). */
function pgDb(failOn: string[] = []): Db {
    return {
        rpc: async (fn, args = {}) => {
            if (failOn.includes(fn)) return { data: null, error: { message: `fallo simulado en ${fn}` } };
            const params = Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ");
            const call = `${fn}(${params})`;
            const sql = TABLE_FNS.has(fn)
                ? `set role service_role; select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from ${call} t`
                : `set role service_role; select to_jsonb(${call})`;
            const r = run(sql);
            if (!r.ok) return { data: null, error: { message: r.err.replace(/^ERROR:\s+/m, "").split("\n")[0] } };
            const line = r.out.split("\n").filter((l) => l && !/^SET$/.test(l)).pop() ?? "null";
            return { data: JSON.parse(line), error: null };
        },
        from: (table: string) => {
            const where: string[] = []; let order = "";
            const b: any = {
                select: () => b,
                eq: (c: string, v: unknown) => { where.push(`${c} = ${lit(v)}`); return b; },
                order: (c: string, o?: { ascending?: boolean }) => { order = ` order by ${c} ${o?.ascending === false ? "desc" : "asc"}`; return b; },
                maybeSingle: async () => { const rows = fetch(); return { data: rows[0] ?? null, error: null }; },
                then: (res: any, rej: any) => Promise.resolve({ data: fetch(), error: null }).then(res, rej),
            };
            const fetch = () => {
                const r = run(`set role service_role; select to_jsonb(t) from public.${table} t${where.length ? " where " + where.join(" and ") : ""}${order}`);
                assert.ok(r.ok, r.err);
                return r.out.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
            };
            return b;
        },
    };
}

let n = 0;
const ok = (msg: string) => { n++; console.log(`  ok  - ${msg}`); };

const today = localDay(new Date());
const clock = (hhmm = "09:00") => zonedInstant(today, hhmm);   // «ahora» sintético: hoy 09:00 en Magallanes
const CHECKOUT = checkoutTime();
assert.equal(CHECKOUT, "11:00");
assert.equal(HOSTAL_TZ, "America/Punta_Arenas");

// ---- datos ficticios (insertados como superusuario, igual que lo haría el flujo antiguo) ----
const company = (name: string) => Number(admin(`insert into public.hostal_companies (name) values ('${name}') returning id`));
const roomCache = new Map<string, number>();
const room = (code: string) => { if (!roomCache.has(code)) roomCache.set(code, Number(admin(`insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values ('${code}', 'Hab ${code}', 'doble', 'disponible', 2, 1, 900) returning id`))); return roomCache.get(code)!; };
const guest = Number(admin(`select id from public.hostal_guests where document_number = 'FICT-001'`));
const reservation = (code: string, cid: number | null, status: string, inOff: number, outOff: number, roomCode: string) =>
    Number(admin(`insert into public.hostal_reservations (code, status, check_in, check_out, adults, children, room_id, guest_id, company_id, fulfillment_type)
      values ('${code}', '${status}', '${addDays(today, inOff)}', '${addDays(today, outOff)}', 1, 0, ${room(roomCode)}, ${guest}, ${cid ?? "NULL"}, 'INTERNAL') returning id`));
const db = pgDb();
const ACTOR = "Recepción Ficticia [abc12345]";

async function main() {
    // 1. Empresa configurada por id; reservas nuevas reciben sus condiciones; el tablero las clasifica con la zona y hora de salida del hostal
    const c1 = company("Integ Empresa Uno");
    await setCompanyTerms(c1, { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: true, notes: null, groups: [["oc", "hes"]] }, "Superadmin Ficticio", db);
    const load = async () => { const { rows, pending, coverage } = await loadControl(horizonDay(clock()), db); return summarize(rows, clock(), CHECKOUT, undefined, pending, coverage); };
    const B = (await load()).counts;   // la base ya trae datos de las pruebas anteriores: se compara contra esta línea base
    const D = (c: typeof B) => ({ u: c.urgentes - B.urgentes, p: c.proximas - B.proximas, r: c.retiradas - B.retiradas, v: c.verificacion - B.verificacion, t: c.total - B.total });
    const r1 = reservation("I-1", c1, "checked_in", -1, 0, "IA1");   // sale hoy
    const r2 = reservation("I-2", c1, "checked_in", -1, 1, "IA2");   // sale mañana
    const r3 = reservation("I-3", c1, "confirmed", 0, 4, "IA3");     // lejana
    const r4 = reservation("I-4", c1, "checked_out", -8, -6, "IA4"); // ya retirada
    for (const id of [r1, r2, r3, r4]) assert.equal((await getReservationTerms(id, db))?.origin, "alta");
    ok("reservas manuales nuevas: cada una recibe su copia de condiciones (origen «alta»)");

    let s = await load();
    assert.deepEqual(D(s.counts), { u: 1, p: 1, r: 1, v: 0, t: 3 });
    assert.ok(s.urgentes.some((x) => x.reservation_id === r1) && s.proximas.some((x) => x.reservation_id === r2) && s.retiradas.some((x) => x.reservation_id === r4));
    assert.ok(!s.urgentes.concat(s.proximas, s.retiradas).some((x) => x.reservation_id === r3), "la salida lejana (4 días) todavía no se alerta");
    assert.equal(s.urgentes[0].exit_at, zonedInstant(today, "11:00").toISOString(), "la salida del día vence a las 11:00 de Magallanes");
    ok("tablero real: 1 urgente, 1 próxima, 1 retirada sin regularizar; la salida lejana no se alerta");

    // 2. Cambio de fecha de salida: la alerta se mueve sola (sin tareas programadas)
    admin(`update public.hostal_reservations set check_out = '${addDays(today, 1)}' where id = ${r3}`);
    s = await load();
    assert.equal(D(s.counts).p, 2);
    admin(`update public.hostal_reservations set check_out = '${addDays(today, 6)}' where id = ${r3}`);
    assert.equal(D((await load()).counts).p, 1);
    ok("cambio de fecha de salida: la alerta aparece y desaparece según la fecha real");

    // 3. Check-out con documentación pendiente: exige revisión + observación; nunca escribe el estado por sí misma
    const base = { prevStatus: "checked_in", nextStatus: "checked_out", actor: ACTOR, db, enabled: true };
    const g1 = await guardCheckout({ ...base, reservationId: r1, review: undefined });
    assert.ok("body" in g1 && g1.status === 409);
    if ("body" in g1) { const b = g1.body as DocPendingBody; assert.deepEqual(b.missing.commercial_missing.map((g) => [...g].sort()), [["hes", "oc"]]); assert.equal(b.missing.tax_pending, true); }
    const g2 = await guardCheckout({ ...base, reservationId: r1, review: { acknowledged: true, justification: "La empresa enviará la OC mañana" } });
    assert.deepEqual(g2, { proceed: true, reviewed: true });
    assert.equal(admin(`select count(*) from public.hostal_emp_events where reservation_id = ${r1} and event = 'checkout_review' and actor_ref = '${ACTOR}'`), "1");
    admin(`update public.hostal_reservations set status = 'checked_out' where id = ${r1}`);
    s = await load();
    assert.ok(s.retiradas.some((x) => x.reservation_id === r1) && s.retiradas.some((x) => x.reservation_id === r4), "tras el check-out la alerta NO desaparece");
    assert.equal(D(s.counts).r, 2);
    ok("check-out: 409 sin revisión; con revisión y observación continúa; la alerta permanece como «retirado»");

    // 4. Documento compartido entre reservas y registro / invalidación con usuario, fecha y motivo
    const a1 = await addDocRef(r2, { kind: "oc", reference: "OC-INT-1" }, ACTOR, db);
    const a2 = await addDocRef(r4, { kind: "oc", reference: "OC-INT-1" }, ACTOR, db);
    const a3 = await addDocRef(r2, { kind: "oc", reference: " oc-int-1 " }, ACTOR, db);
    assert.deepEqual([a1.result, a2.result, a3.result], ["creada", "creada", "duplicada"]);
    s = await load();
    assert.ok(!s.proximas.some((x) => x.reservation_id === r2) && !s.retiradas.some((x) => x.reservation_id === r4), "la OC compartida cubre ambas reservas");
    await invalidateDocRef(a2.id!, "Se registró en la reserva equivocada", ACTOR, db);
    s = await load();
    assert.ok(s.retiradas.some((x) => x.reservation_id === r4) && !s.proximas.some((x) => x.reservation_id === r2), "invalidar en una reserva no afecta a la otra");
    const inv = (await listRefs(r4, db)).find((d) => d.id === a2.id)!;
    assert.deepEqual({ st: inv.status, by: inv.invalidated_by, why: inv.invalid_reason }, { st: "invalidado", by: ACTOR, why: "Se registró en la reserva equivocada" });
    assert.ok(inv.invalidated_at);
    ok("OC compartida entre reservas; duplicado solo dentro de la misma reserva; invalidación con usuario, fecha y motivo");

    // 5. Fallo técnico durante la comprobación: el check-out continúa, pero queda VERIFICACIÓN PENDIENTE (persistida)
    admin(`update public.hostal_reservations set status = 'checked_in' where id = ${r2}`);
    const failing = pgDb(["hostal_emp_checkout_review"]);
    const orig = console.error; console.error = () => {};
    let g3;
    try { g3 = await guardCheckout({ ...base, reservationId: r2, review: undefined, db: failing }); } finally { console.error = orig; }
    assert.deepEqual(g3, { proceed: true, reviewed: false, skipped: "fallo_tecnico", verification: "pendiente" });
    admin(`update public.hostal_reservations set status = 'checked_out' where id = ${r2}`);
    s = await load();
    assert.equal(D(s.counts).v, 1);
    assert.ok(s.verificaciones.some((x) => x.reservation_id === r2));
    const distinct = (x: typeof s) => new Set([...x.urgentes, ...x.proximas, ...x.retiradas, ...x.facturacion, ...x.verificaciones].map((r) => r.reservation_id)).size;
    assert.equal(s.counts.total, distinct(s), "el total cuenta reservas DISTINTAS (una reserva con varias clases de pendiente cuenta una vez): la verificación pendiente suma, no se muestra «0 pendientes»");
    const again = await load();   // «recarga»
    assert.ok(again.verificaciones.some((x) => x.reservation_id === r2), "una recarga no elimina la verificación pendiente");
    ok("fallo técnico: el check-out continúa, queda «verificación pendiente» persistida y sobrevive a la recarga");

    // 6. Si la consulta del tablero falla, NO se muestra cero: la carga lanza (la vista muestra «no se pudo calcular»)
    for (const fn of ["hostal_emp_doc_control", "hostal_emp_pending_verifications"]) {
        await assert.rejects(() => loadControl(horizonDay(clock()), pgDb([fn])), undefined, `${fn} caída => error, no ceros`);
    }
    ok("si cualquiera de las dos consultas del tablero falla, la carga lanza (nunca devuelve ceros)");

    // 7. Recuperación: la comprobación posterior resuelve la pendiente; lo que falte sigue como alerta normal
    const v = await verifyPending(r2, ACTOR, db);
    assert.equal(v.result, "verificada");
    s = await load();
    assert.ok(!s.verificaciones.some((x) => x.reservation_id === r2));
    assert.equal(D(s.counts).v, 0);
    assert.equal((await verifyPending(r2, ACTOR, db)).result, "sin_pendiente");
    ok("recuperación: «Reintentar verificación» la resuelve; repetirla no inventa eventos");

    // 8. Reservas ANTERIORES a la activación: sin alertas masivas; incorporación manual explícita
    const c2 = company("Integ Empresa Dos");
    const old = reservation("I-OLD", c2, "confirmed", -1, 0, "IA5");     // creada ANTES de configurar la empresa
    await setCompanyTerms(c2, { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: true, doc_tracking: true, notes: null, groups: [["oc"]] }, "Superadmin Ficticio", db);
    assert.equal(await getReservationTerms(old, db), null);
    s = await load();
    assert.ok(![...s.urgentes, ...s.proximas, ...s.retiradas].some((x) => x.reservation_id === old), "histórica: sin copia, sin alerta");
    assert.equal((await incorporateHistorical(old, ACTOR, db)).result, "incorporada");
    assert.equal((await getReservationTerms(old, db))?.origin, "revision_historica");
    s = await load();
    assert.ok(s.urgentes.some((x) => x.reservation_id === old));
    ok("reservas anteriores a la activación: no alertan hasta la incorporación manual");

    // 9. Cambio de empresa y condiciones históricas conservadas
    const termsBefore = await getReservationTerms(r4, db);
    await setCompanyTerms(c1, { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: true, doc_tracking: true, notes: null, groups: [["oc"], ["hes"]] }, "Superadmin Ficticio", db);
    const termsAfter = await getReservationTerms(r4, db);
    assert.deepEqual(termsAfter?.required_groups, termsBefore?.required_groups, "cambiar la empresa no reescribe operaciones existentes");
    assert.equal(termsAfter?.ceco_required, false);
    const r5 = reservation("I-5", c1, "confirmed", 0, 5, "IA6");
    assert.deepEqual((await getReservationTerms(r5, db))?.required_groups, [["oc"], ["hes"]], "la operación nueva toma las condiciones nuevas");
    const r6 = reservation("I-6", null, "confirmed", 0, 5, "IA7");
    assert.equal(await getReservationTerms(r6, db), null);
    admin(`update public.hostal_reservations set company_id = ${c2} where id = ${r6}`);
    assert.equal((await getReservationTerms(r6, db))?.origin, "cambio_empresa", "al asignar empresa a una reserva futura se copian sus condiciones");
    ok("cambio de empresa y condiciones históricas: las operaciones existentes no se reescriben");

    // 10. Ajuste excepcional de requisitos: queda con motivo y usuario
    await adjustTerms(r5, { tracking: true, ceco_required: false, groups: [["oc"]], reason: "Acuerdo comercial puntual con la empresa" }, "Superadmin Ficticio", db);
    const adj = await getReservationTerms(r5, db);
    assert.deepEqual({ g: adj?.required_groups, why: adj?.adjust_reason }, { g: [["oc"]], why: "Acuerdo comercial puntual con la empresa" });
    assert.ok(adj?.adjusted_at);
    ok("ajuste excepcional de requisitos: queda con fecha, motivo y usuario");

    // 12. Cambio de empresa con documentos: aislamiento (la OC de una empresa no satisface a la otra) y resolución explícita
    const c3 = company("Integ Empresa Tres");
    await setCompanyTerms(c3, { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: true, notes: null, groups: [["oc"]] }, "Superadmin Ficticio", db);
    const r7 = reservation("I-7", c2, "confirmed", 0, 1, "IA8");
    await addDocRef(r7, { kind: "oc", reference: "OC-EMPRESA-DOS" }, ACTOR, db);
    admin(`update public.hostal_reservations set company_id = ${c3} where id = ${r7}`);
    const m7 = await getMissing(r7, db);
    assert.equal(m7.company_review, true, "revisión de cambio de empresa pendiente");
    assert.ok(m7.commercial_missing.length > 0, "la OC de la empresa anterior no satisface a la actual");
    await assert.rejects(() => addDocRef(r7, { kind: "oc", reference: "OC-NUEVA" }, ACTOR, db), (e: unknown) => e instanceof DocError && e.code === "REVISION_EMPRESA_PENDIENTE" && e.status === 409);
    assert.equal((await listRefs(r7, db)).filter((d) => d.status === "vigente").length, 1, "el documento histórico se conserva");
    const g7 = await guardCheckout({ ...base, reservationId: r7, review: undefined });
    assert.ok("body" in g7 && g7.status === 409 && (g7.body as any).missing?.company_review === true, "el check-out exige revisión explícita mientras la revisión de empresa siga pendiente");
    s = await load();
    assert.ok([...s.urgentes, ...s.proximas, ...s.retiradas].every((x) => x.reservation_id !== r7) || s.counts.revision_empresa >= 1, "el tablero la cuenta como revisión de empresa");
    const inRows = (await loadControl(horizonDay(clock()), db)).rows.find((x) => x.reservation_id === r7);
    assert.equal(inRows?.company_review, true);
    assert.deepEqual((await resolveCompanyChange(r7, "nuevas_condiciones", "Cambio de empresa confirmado por recepción", ACTOR, db)).result, "resuelto");
    assert.equal((await getMissing(r7, db)).company_review, false);
    assert.equal((await addDocRef(r7, { kind: "oc", reference: "OC-EMPRESA-TRES" }, ACTOR, db)).result, "creada");
    assert.equal(((await getMissing(r7, db)).commercial_missing).length, 0, "con la OC de la empresa actual queda cubierta");
    ok("cambio de empresa: aislamiento documental, revisión pendiente en el tablero y en el check-out, resolución explícita con historial");

    // 13. Incorporación supervisada de una estadía vigente creada ANTES de E01/configuración
    const c4 = company("Integ Empresa Cuatro");
    const pre = reservation("I-PRE", c4, "checked_in", -1, 0, "IA9");   // alojada hoy, creada antes de configurar la empresa
    const hist = reservation("I-HIST", c4, "checked_out", -10, -8, "IA10");
    await setCompanyTerms(c4, { internal_quote: false, send_quote_to_client: false, direct_booking: false, pending_roster_allowed: false, ceco_required: false, doc_tracking: true, notes: null, groups: [["oc"]] }, "Superadmin Ficticio", db);
    s = await load();
    assert.ok(![...s.urgentes, ...s.proximas, ...s.retiradas, ...s.facturacion].some((x) => x.reservation_id === pre || x.reservation_id === hist), "antes de incorporar no hay alertas masivas");
    const sc = await incorporationScope(c4, db);
    assert.deepEqual(sc.map((x) => x.reservation_id), [pre], "el alcance previo muestra solo la estadía vigente; la historia finalizada queda fuera");
    await assert.rejects(() => incorporateCurrent(c4, 3, ACTOR, db), (e: unknown) => e instanceof DocError && e.code === "ALCANCE_CAMBIO");
    assert.equal((await incorporateCurrent(c4, 1, ACTOR, db)).count, 1);
    assert.equal(await getReservationTerms(hist, db), null);
    assert.equal((await getReservationTerms(pre, db))?.origin, "incorporacion_vigente");
    assert.equal((await listRefs(pre, db)).length, 0, "no se marcó ningún documento como recibido");
    s = await load();
    assert.ok(s.urgentes.some((x) => x.reservation_id === pre), "la estadía vigente anterior a E01 aparece en el dashboard tras incorporarse");
    ok("incorporación supervisada: la estadía vigente creada antes de E01 aparece en el dashboard; la historia finalizada no");

    // 14. Facturación: seguimiento independiente (no modifica invoice_status; sale cuando el módulo financiero la marca facturada)
    const bill = reservation("I-BILL", c4, "checked_out", -4, -2, "IA11");
    await addDocRef(bill, { kind: "oc", reference: "OC-BILL-1" }, ACTOR, db);
    await addDocRef(bill, { kind: "factura", reference: "F-1234" }, ACTOR, db);
    assert.equal(admin(`select invoice_status from public.hostal_reservations where id = ${bill}`), "pending", "registrar la factura no cambia invoice_status");
    s = await load();
    assert.ok(s.facturacion.some((x) => x.reservation_id === bill) && !s.retiradas.some((x) => x.reservation_id === bill), "documentos completos y facturación pendiente: solo en facturación");
    admin(`update public.hostal_reservations set invoice_status = 'invoiced' where id = ${bill}`);
    s = await load();
    assert.ok(!s.facturacion.some((x) => x.reservation_id === bill));
    ok("facturación pendiente: seguimiento independiente; sale solo cuando el módulo financiero la marca facturada");

    // 15. Prompt 27: cobertura real, ingreso histórico y CECO por pasajeros declarados (doble con un solo pasajero identificado)
    const cov = await getCoverage(db);
    assert.ok(cov.companies_tracking >= 1 && cov.reservations_open >= 1 && cov.reservations_total >= cov.reservations_open, "la cobertura cuenta empresas y reservas bajo seguimiento");
    s = await load();
    assert.deepEqual(s.coverage, cov, "el resumen del dashboard lleva la cobertura");
    const hres = reservation("I-HIST27", c4, "checked_out", -40, -38, "IA12");
    assert.deepEqual(await recordHistoricalEntry(hres, "Estadía anterior al sistema, regularizada", ACTOR, db), { result: "registrado" });
    await assert.rejects(() => recordHistoricalEntry(hres, "corto", ACTOR, db), "el motivo es obligatorio (mínimo 10 caracteres)");
    assert.equal(admin(`select count(*) from public.hostal_emp_events where reservation_id = ${hres} and event = 'historical_entry'`), "1");
    ok("cobertura real en el resumen; ingreso histórico explícito con motivo y usuario en el historial");

    // 11. Bandera apagada: la guarda no toca la base
    const off = await guardCheckout({ ...base, reservationId: r5, review: undefined, db: pgDb(["hostal_emp_checkout_review", "hostal_emp_mark_verification_pending"]), enabled: false });
    assert.deepEqual(off, { proceed: true, reviewed: false, skipped: "apagado" });
    ok("bandera apagada: comportamiento anterior sin consultar nada");
}
main().then(() => { console.log(`  (${n} grupos de comprobaciones de integración)`); }).catch((e) => { console.error(e); process.exit(1); });

"use client";

import VerifyButton from "@/components/docs/VerifyButton";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { CATEGORY_LABEL, DOC_KINDS, KIND_LABEL, KIND_SHORT, ORIGIN_LABEL, REQUIRABLE_KINDS, defaultOrigin, describeGroups, describeMissing, type DocCategory, type DocKind, type DocOrigin } from "@/lib/docs/kinds";

// LB-EMP-02A — Gestión documental de UNA reserva: condiciones acordadas, documentos registrados (múltiples, sin duplicar) y pendientes.
type Passenger = { guest_id: number; name: string; titular: boolean };
type Ref = { id: number; kind: DocKind; category: DocCategory; reference: string; doc_date: string | null; origin: DocOrigin; status: "vigente" | "invalidado"; guest_id: number | null; notes: string | null; created_by: string | null; invalid_reason: string | null; invalidated_by: string | null };
type Data = {
    reservation: { id: number; code: string | null; status: string; check_in: string; check_out: string; company_id: number | null; company_name: string | null; guest_name: string | null; room_code: string | null; invoice_status: string | null; passengers: Passenger[] };
    terms: null | { origin: string; tracking: boolean; ceco_required: boolean; ceco_mode: "reserva" | "pasajero"; company_id: number; required_groups: string[][]; snapshot_at: string; adjusted_at: string | null; adjust_reason: string | null; company_terms_version: number | null };
    missing: { tracked: boolean; commercial_missing: string[][]; ceco_missing: boolean; tax_pending: boolean; company_review: boolean; ceco_mode: "reserva" | "pasajero"; ceco_missing_guests: number[]; ceco_unidentified: number; ceco_orphan_refs: number };
    refs: Ref[];
    can: { adjust: boolean };   // lo decide el servidor según el rol (la ruta lo vuelve a exigir)
    verification_pending: boolean;
};
const ORIGIN_NAME: Record<string, string> = { alta: "alta de la reserva", cambio_empresa: "cambio de empresa", revision_historica: "revisión histórica", incorporacion_vigente: "incorporación supervisada de estadías vigentes" };

async function api(url: string, method: string, body?: unknown) {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.ok === false) throw new Error(typeof json.error === "string" ? json.error : "No se pudo completar la operación");
    return json;
}

export default function DocManager({ reservationId }: { reservationId: number }) {
    const router = useRouter();
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [kind, setKind] = useState<DocKind>("oc");
    const [reference, setReference] = useState("");
    const [docDate, setDocDate] = useState("");
    const [guestId, setGuestId] = useState("");
    const [notes, setNotes] = useState("");
    const [invalidating, setInvalidating] = useState<number | null>(null);
    const [reason, setReason] = useState("");
    const [showAdjust, setShowAdjust] = useState(false);
    const [adj, setAdj] = useState({ tracking: true, ceco: false, cecoMode: "reserva" as "reserva" | "pasajero", groups: "", reason: "" });
    const [chReason, setChReason] = useState("");

    const load = useCallback(async () => {
        try { setError(null); setData((await api(`/api/reservations/${reservationId}/documents`, "GET")).data); }
        catch (e: any) { setError(e.message); setData(null); }
    }, [reservationId]);
    useEffect(() => { void load(); }, [load]);

    const run = async (fn: () => Promise<unknown>, ok: string) => {
        setBusy(true);
        try { await fn(); toast.success(ok); await load(); router.refresh(); }
        catch (e: any) { toast.error(e.message); }
        finally { setBusy(false); }
    };

    if (error) return <section className="rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900">{error}</section>;
    if (!data) return <section className="rounded border p-4 text-sm text-slate-500">Cargando documentos de la reserva…</section>;
    const { reservation: r, terms, missing, refs } = data;
    const canAdjust = data.can?.adjust === true;
    const live = refs.filter((x) => x.status === "vigente");
    const nameOf = (gid: number | null) => (gid ? r.passengers.find((p) => p.guest_id === gid)?.name ?? `Pasajero ${gid}` : "Toda la reserva");

    return (
        <section aria-label="Documentos de la reserva" className="rounded-lg border border-slate-300 bg-white p-4 space-y-4">
            <header className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold">Reserva {r.code} · {r.company_name ?? "Sin empresa"}</h2>
                <p className="text-sm text-slate-600">{r.guest_name ?? "Sin titular"} · Hab. {r.room_code ?? "—"} · {r.check_in} → {r.check_out} · {r.status}</p>
            </header>

            {data.verification_pending && (
                <div role="alert" className="rounded border border-purple-300 bg-purple-50 p-3 text-sm text-purple-950 flex flex-wrap items-center gap-3" data-testid="verif-banner">
                    <span className="flex-1 min-w-48"><strong>Verificación documental pendiente:</strong> al registrar el check-out no se pudo comprobar la documentación (fallo técnico). Esto no significa que esté completa.</span>
                    <VerifyButton reservationId={r.id} />
                </div>
            )}

            {missing.company_review && (
                <div role="alert" className="rounded border border-indigo-300 bg-indigo-50 p-3 text-sm text-indigo-950 space-y-2" data-testid="company-review-banner">
                    <p><strong>Cambio de empresa: revisión pendiente.</strong> Esta reserva ya tenía documentos registrados para otra empresa. Esos documentos se conservan con su empresa original, pero <b>no satisfacen</b> los requisitos de la empresa actual
                        ({r.company_name ?? "sin empresa"}) y no se pueden registrar documentos nuevos hasta resolverlo.</p>
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="flex-1 min-w-56">Motivo (mínimo 10 caracteres)
                            <input value={chReason} onChange={(e) => setChReason(e.target.value)} maxLength={300} className="mt-1 w-full border rounded px-2 py-1.5 bg-white" />
                        </label>
                        <button disabled={busy || chReason.trim().length < 10 || !r.company_id} onClick={() => run(async () => { await api(`/api/reservations/${reservationId}/documents/company-change`, "POST", { action: "nuevas_condiciones", reason: chReason.trim() }); setChReason(""); }, "Cambio de empresa resuelto: rige la empresa actual")}
                            className="rounded border border-indigo-500 bg-white px-3 py-1.5 text-indigo-900 hover:bg-indigo-100 disabled:opacity-50">Aplicar las condiciones de la empresa actual</button>
                        {canAdjust && <button disabled={busy || chReason.trim().length < 10} onClick={() => run(async () => { await api(`/api/reservations/${reservationId}/documents/company-change`, "POST", { action: "sin_seguimiento", reason: chReason.trim() }); setChReason(""); }, "Operación sin seguimiento documental")}
                            className="rounded border border-amber-600 bg-white px-3 py-1.5 text-amber-900 hover:bg-amber-100 disabled:opacity-50">Retirar el seguimiento (solo superadmin)</button>}
                    </div>
                </div>
            )}

            <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded border border-slate-200 p-3 text-sm">
                    <p className="font-medium mb-1">Condiciones acordadas para esta operación</p>
                    {!terms ? (
                        <>
                            <p className="text-slate-600">Sin condiciones documentales registradas (reserva anterior a la activación, o empresa sin seguimiento).</p>
                            <button disabled={busy} onClick={() => run(async () => {
                                const j = await api(`/api/reservations/${reservationId}/documents/historical`, "POST");
                                if (j.result === "empresa_sin_seguimiento") throw new Error("La empresa no tiene seguimiento documental activo.");
                            }, "Reserva incorporada al control documental")}
                                className="mt-2 rounded border border-blue-400 bg-blue-50 px-3 py-1.5 text-blue-900 hover:bg-blue-100 disabled:opacity-50">Incorporar al control (revisión histórica)</button>
                        </>
                    ) : (
                        <ul className="space-y-0.5 text-slate-700">
                            <li>Seguimiento de salida: <b>{terms.tracking ? "activo" : "desactivado"}</b></li>
                            <li>Documentos requeridos: <b>{describeGroups(terms.required_groups)}</b></li>
                            <li>CECO: <b>{terms.ceco_required ? (terms.ceco_mode === "pasajero" ? "requerido por cada pasajero" : "requerido (uno para la reserva)") : "no requerido"}</b></li>
                            <li className="text-xs text-slate-500">Copiadas de la empresa por {ORIGIN_NAME[terms.origin] ?? terms.origin} (versión {terms.company_terms_version ?? "—"}); un cambio posterior en la empresa no las altera.</li>
                            {terms.adjusted_at && <li className="text-xs text-amber-800">Ajustadas con justificación: «{terms.adjust_reason}»</li>}
                        </ul>
                    )}
                </div>
                <div className="rounded border border-slate-200 p-3 text-sm">
                    <p className="font-medium mb-1">Estado documental</p>
                    {!missing.tracked ? <p className="text-slate-600">Sin seguimiento documental.</p> : (
                        (missing.commercial_missing.length || missing.ceco_missing || missing.company_review)
                            ? <p className="text-red-800" data-testid="faltan">Falta: <b>{describeMissing(missing.commercial_missing, missing.ceco_missing, { companyReview: missing.company_review, cecoGuests: missing.ceco_missing_guests?.length, cecoUnidentified: missing.ceco_unidentified })}</b></p>
                            : <p className="text-emerald-800" data-testid="completo">Documentación comercial completa.</p>
                    )}
                    {missing.tracked && missing.ceco_mode === "pasajero" && (missing.ceco_missing_guests?.length > 0 || missing.ceco_unidentified > 0) && (
                        <ul className="mt-1 text-xs text-red-800 list-disc pl-4" data-testid="ceco-faltantes">
                            {missing.ceco_missing_guests.map((g) => <li key={g}>CECO pendiente: {nameOf(g)}</li>)}
                            {missing.ceco_unidentified > 0 && <li>{missing.ceco_unidentified} acompañante(s) sin identificar: identifíquelos en la reserva para poder asociarles un CECO (no se vincula por nombre).</li>}
                        </ul>
                    )}
                    {missing.tracked && missing.ceco_orphan_refs > 0 && <p className="mt-1 text-xs text-slate-500">{missing.ceco_orphan_refs} CECO de pasajeros que ya no pertenecen a la reserva se conservan, pero no cubren a los actuales.</p>}
                    <p className="mt-2 text-slate-700"><span className="font-medium">Situación tributaria (aparte):</span> {r.invoice_status === "invoiced" ? "facturada" : "pendiente de facturar"}. Registrar documentos aquí no factura ni modifica montos.</p>
                </div>
            </div>

            <div>
                <p className="font-medium text-sm mb-1">Documentos registrados</p>
                {refs.length === 0 ? <p className="text-sm text-slate-500">Ninguno todavía.</p> : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead><tr className="text-left text-xs text-slate-500"><th className="py-1 pr-3">Tipo</th><th className="pr-3">Referencia</th><th className="pr-3">Alcance</th><th className="pr-3">Fecha</th><th className="pr-3">Procedencia</th><th className="pr-3">Categoría</th><th className="pr-3">Estado</th><th /></tr></thead>
                            <tbody>
                                {refs.map((d) => (
                                    <tr key={d.id} className={`border-t border-slate-100 ${d.status === "invalidado" ? "text-slate-400 line-through" : ""}`}>
                                        <td className="py-1 pr-3">{KIND_SHORT[d.kind]}</td><td className="pr-3 font-medium">{d.reference}</td><td className="pr-3">{nameOf(d.guest_id)}</td>
                                        <td className="pr-3">{d.doc_date ?? "—"}</td><td className="pr-3">{ORIGIN_LABEL[d.origin]}</td><td className="pr-3">{CATEGORY_LABEL[d.category]}</td>
                                        <td className="pr-3 no-underline">{d.status === "vigente" ? "Vigente" : `Invalidado (${d.invalid_reason ?? ""})`}</td>
                                        <td>{d.status === "vigente" && (
                                            invalidating === d.id ? (
                                                <span className="flex gap-1 items-center">
                                                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motivo (mín. 5)" maxLength={300} className="border rounded px-2 py-1 text-xs" />
                                                    <button disabled={busy || reason.trim().length < 5} onClick={() => run(async () => { await api(`/api/reservations/${reservationId}/documents`, "PATCH", { ref_id: d.id, reason: reason.trim() }); setInvalidating(null); setReason(""); }, "Documento invalidado")} className="text-xs rounded bg-red-600 text-white px-2 py-1 disabled:opacity-50">Confirmar</button>
                                                    <button onClick={() => { setInvalidating(null); setReason(""); }} className="text-xs underline">Cancelar</button>
                                                </span>
                                            ) : <button onClick={() => setInvalidating(d.id)} className="text-xs text-red-700 underline">Invalidar</button>
                                        )}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            <form className="rounded border border-slate-200 p-3 grid gap-2 md:grid-cols-6 text-sm" onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                    const j = await api(`/api/reservations/${reservationId}/documents`, "POST", {
                        kind, reference: reference.trim(), doc_date: docDate || null, origin: defaultOrigin(kind), guest_id: guestId ? Number(guestId) : null, notes: notes.trim() || null,
                    });
                    if (j.result === "duplicada") throw new Error("Esa referencia ya está registrada para este alcance (no se duplicó).");
                    setReference(""); setNotes(""); setDocDate("");
                }, "Documento registrado");
            }}>
                <label className="md:col-span-2">Tipo
                    <select value={kind} onChange={(e) => setKind(e.target.value as DocKind)} className="mt-1 w-full border rounded px-2 py-1.5">
                        {DOC_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                    </select>
                </label>
                <label className="md:col-span-2">Número o referencia
                    <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} required className="mt-1 w-full border rounded px-2 py-1.5" />
                </label>
                <label>Fecha (emisión/recepción)
                    <input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5" />
                </label>
                <label>Alcance
                    <select value={guestId} onChange={(e) => setGuestId(e.target.value)} className="mt-1 w-full border rounded px-2 py-1.5">
                        <option value="">Toda la reserva</option>
                        {r.passengers.map((p) => <option key={p.guest_id} value={p.guest_id}>{p.name}{p.titular ? " (titular)" : ""}</option>)}
                    </select>
                </label>
                <label className="md:col-span-5">Observaciones
                    <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} className="mt-1 w-full border rounded px-2 py-1.5" />
                </label>
                <div className="flex items-end"><button disabled={busy || !reference.trim() || missing.company_review} className="w-full rounded bg-blue-700 px-3 py-2 font-semibold text-white hover:bg-blue-800 disabled:opacity-50">Registrar</button></div>
                <p className="md:col-span-6 text-xs text-slate-500">Procedencia: {ORIGIN_LABEL[defaultOrigin(kind)]}. Solo se registran referencias (sin archivos). Una cotización no sustituye un documento recibido de la empresa. Guías de despacho: solo referencia externa; este sistema no las emite.</p>
            </form>

            {terms && canAdjust && (
                <div className="text-sm">
                    <button onClick={() => setShowAdjust((v) => !v)} className="underline text-slate-700">{showAdjust ? "Ocultar ajuste" : "Ajustar requisitos de esta operación (solo superadmin, con justificación)"}</button>
                    {showAdjust && (
                        <div className="mt-2 grid gap-2 md:grid-cols-4 rounded border border-amber-300 bg-amber-50 p-3">
                            <label className="flex items-center gap-2"><input type="checkbox" checked={adj.tracking} onChange={(e) => setAdj({ ...adj, tracking: e.target.checked })} /> Seguimiento activo</label>
                            <label className="flex items-center gap-2"><input type="checkbox" checked={adj.ceco} onChange={(e) => setAdj({ ...adj, ceco: e.target.checked })} /> CECO requerido</label>
                            <label>CECO
                                <select value={adj.cecoMode} onChange={(e) => setAdj({ ...adj, cecoMode: e.target.value as "reserva" | "pasajero" })} className="mt-1 w-full border rounded px-2 py-1.5">
                                    <option value="reserva">Uno para la reserva</option>
                                    <option value="pasajero">Uno por pasajero</option>
                                </select>
                            </label>
                            <label className="md:col-span-2">Grupos (ej.: <code>oc,hes;confirmacion_empresa</code> = «OC o HES» y «Confirmación»; vacío = ninguno)
                                <input value={adj.groups} onChange={(e) => setAdj({ ...adj, groups: e.target.value })} className="mt-1 w-full border rounded px-2 py-1.5" />
                            </label>
                            <label className="md:col-span-3">Motivo (mínimo 10 caracteres)
                                <input value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} maxLength={300} className="mt-1 w-full border rounded px-2 py-1.5" />
                            </label>
                            <div className="flex items-end"><button disabled={busy || adj.reason.trim().length < 10} onClick={() => run(async () => {
                                const groups = adj.groups.split(";").map((g) => g.split(",").map((k) => k.trim()).filter(Boolean)).filter((g) => g.length);
                                const bad = groups.flat().find((k) => !(REQUIRABLE_KINDS as readonly string[]).includes(k));
                                if (bad) throw new Error(`Tipo no permitido en un requisito: ${bad}`);
                                await api(`/api/reservations/${reservationId}/documents/terms`, "POST", { tracking: adj.tracking, ceco_required: adj.ceco, ceco_mode: adj.cecoMode, groups, reason: adj.reason.trim() });
                            }, "Requisitos ajustados")} className="w-full rounded bg-amber-700 px-3 py-2 font-semibold text-white disabled:opacity-50">Aplicar ajuste</button></div>
                        </div>
                    )}
                </div>
            )}
            <p className="text-xs text-slate-400">{live.length} documento(s) vigente(s).</p>
        </section>
    );
}

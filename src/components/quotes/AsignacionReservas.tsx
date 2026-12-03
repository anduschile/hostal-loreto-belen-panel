"use client";

// LB-COT-02 — Pantalla de ASIGNACIÓN supervisada: de una cotización aceptada a reservas, una por habitación y tramo.
// Recepción elige huésped EXISTENTE y habitación por reserva; ve disponibilidad por tramo, importes y conflictos antes de generar.
// No inventa huéspedes ni habitaciones. Los importes vienen de la cotización guardada: aquí solo se muestran.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Search, ShieldAlert, Sparkles, UserPlus } from "lucide-react";
import type { AssignmentView, ConvertOutcome, GuestInfo } from "@/lib/quotes/conversionService";
import { suggestRooms } from "@/lib/quotes/conversionService";
import type { Assignments, CompanionInput } from "@/lib/quotes/conversion";

export type AssignmentApi = {
    load(assignments: Assignments): Promise<AssignmentView>;
    searchGuests(text: string): Promise<GuestInfo[]>;
    convert(a: { assignments: Assignments; confirmedEquivalences: string[] }): Promise<ConvertOutcome>;
    /** Crea un huésped nuevo con los mecanismos actuales (POST /api/guests). Solo lo invoca una persona, con datos que ella escribe. */
    createGuest?(g: NewGuestInput): Promise<GuestInfo>;
};
export type NewGuestInput = { full_name: string; document_id?: string; phone?: string; email?: string; country?: string };

/** Alta de un huésped nuevo. Obligatorio: nombre completo (igual que el módulo Huéspedes). Documento, teléfono, correo y país son opcionales. */
function NewGuestForm({ api, initialText, onCreated, onCancel }: { api: AssignmentApi; initialText: string; onCreated: (g: GuestInfo) => void; onCancel: () => void }) {
    const looksLikeDoc = /^[\dkK.\-]{5,}$/.test(initialText.trim());
    const [f, setF] = useState<NewGuestInput>({ full_name: looksLikeDoc ? "" : initialText.trim(), document_id: looksLikeDoc ? initialText.trim() : "", phone: "", email: "", country: "" });
    const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
    const submit = async () => {
        if (busy) return;
        if (!f.full_name.trim()) { setErr("El nombre completo es obligatorio."); return; }
        if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) { setErr("El correo no es válido."); return; }
        setBusy(true); setErr(null);
        try {
            const clean = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, (v ?? "").trim()]).filter(([, v]) => v)) as NewGuestInput;
            onCreated(await api.createGuest!(clean));
        } catch (e: any) { setErr(e?.message || "No se pudo crear el huésped."); } finally { setBusy(false); }
    };
    const input = "w-full px-2 py-1.5 border border-slate-300 rounded-md text-sm";
    return (
        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2" aria-label="Nuevo huésped">
            <p className="text-xs font-medium text-slate-700">Nuevo huésped</p>
            <div className="grid grid-cols-2 gap-2">
                <div className="col-span-2"><label className="text-xs text-slate-600">Nombre completo *</label><input className={input} value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} aria-label="Nombre completo" /></div>
                <div><label className="text-xs text-slate-600">Documento (RUT/pasaporte)</label><input className={input} value={f.document_id ?? ""} onChange={(e) => setF({ ...f, document_id: e.target.value })} aria-label="Documento" /></div>
                <div><label className="text-xs text-slate-600">Teléfono</label><input className={input} value={f.phone ?? ""} onChange={(e) => setF({ ...f, phone: e.target.value })} aria-label="Teléfono" /></div>
                <div><label className="text-xs text-slate-600">Correo</label><input className={input} value={f.email ?? ""} onChange={(e) => setF({ ...f, email: e.target.value })} aria-label="Correo" /></div>
                <div><label className="text-xs text-slate-600">País</label><input className={input} value={f.country ?? ""} onChange={(e) => setF({ ...f, country: e.target.value })} aria-label="País" /></div>
            </div>
            {err && <p role="alert" className="text-xs text-red-700">{err}</p>}
            <div className="flex gap-2"><button onClick={submit} disabled={busy} className="px-3 py-1.5 rounded-md bg-emerald-700 text-white text-xs font-semibold disabled:opacity-60">{busy ? "Creando…" : "Crear y usar"}</button><button onClick={onCancel} className="px-3 py-1.5 rounded-md border border-slate-300 text-xs">Cancelar</button></div>
            <p className="text-[11px] text-slate-500">Se crea un huésped real con lo que escribes aquí. No se inventan datos: si aún no tienes los nombres, deja la cotización pendiente.</p>
        </div>
    );
}

const money = (n: number) => "$" + n.toLocaleString("es-CL");
const d = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("es-CL", { day: "2-digit", month: "short" });

function GuestPicker({ api, value, name, onPick, onClear }: { api: AssignmentApi; value: number | null; name: string | null; onPick: (g: GuestInfo) => void; onClear: () => void }) {
    const [text, setText] = useState(""); const [res, setRes] = useState<GuestInfo[]>([]); const [busy, setBusy] = useState(false); const [creating, setCreating] = useState(false);
    useEffect(() => {
        if (text.trim().length < 2) { setRes([]); return; }
        let live = true; setBusy(true);
        const t = setTimeout(() => api.searchGuests(text).then((r) => live && setRes(r)).finally(() => live && setBusy(false)), 250);
        return () => { live = false; clearTimeout(t); };
    }, [text, api]);
    if (value) return <div className="flex items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm"><span><strong>{name ?? `Huésped #${value}`}</strong></span><button onClick={onClear} className="text-xs text-slate-500 underline">Cambiar</button></div>;
    if (creating && api.createGuest) return <NewGuestForm api={api} initialText={text} onCancel={() => setCreating(false)} onCreated={(g) => { setCreating(false); setText(""); setRes([]); onPick(g); }} />;
    return (
        <div className="space-y-1">
            <div className="relative"><Search size={14} className="absolute left-2.5 top-3 text-slate-400" />
                <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Buscar huésped por documento o nombre" aria-label="Buscar huésped" className="w-full pl-8 pr-2 py-2 border border-slate-300 rounded-md text-sm" /></div>
            {busy && <p className="text-xs text-slate-400">Buscando…</p>}
            {res.length > 0 && <ul className="border border-slate-200 rounded-md divide-y divide-slate-100 bg-white max-h-40 overflow-auto">{res.map((g) => <li key={g.id}><button onClick={() => { onPick(g); setText(""); setRes([]); }} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50">{g.full_name}{g.document_number && <span className="text-slate-400"> · {g.document_number}</span>}</button></li>)}</ul>}
            {text.trim().length >= 2 && !busy && res.length === 0 && (
                <p className="text-xs text-slate-500 flex items-start gap-1.5"><UserPlus size={13} className="mt-0.5" />
                    {api.createGuest
                        ? <span>No hay huéspedes con ese dato. <button onClick={() => setCreating(true)} className="underline text-emerald-700 font-medium">Crear huésped nuevo</button> (tú escribes sus datos; aquí no se infiere nada).</span>
                        : <span>No hay huéspedes con ese dato. Créalo primero en <strong>Huéspedes</strong> y vuelve: aquí no se crean ni se infieren datos.</span>}</p>
            )}
            {api.createGuest && text.trim().length < 2 && <button onClick={() => setCreating(true)} className="text-xs underline text-slate-500">¿Huésped nuevo? Crear</button>}
        </div>
    );
}

export default function AsignacionReservas({ api, onDone }: { api: AssignmentApi; onDone?: (o: ConvertOutcome) => void }) {
    const [view, setView] = useState<AssignmentView | null>(null);
    const [asg, setAsg] = useState<Assignments>({});
    const [names, setNames] = useState<Record<number, string>>({});
    const [confirmEq, setConfirmEq] = useState<Record<string, boolean>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [dialog, setDialog] = useState(false);
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<ConvertOutcome | null>(null);
    const seq = useRef(0);

    const load = useCallback(async (a: Assignments) => {
        const n = ++seq.current;
        try { const v = await api.load(a); if (n === seq.current) { setView(v); setError(null); } } catch { if (n === seq.current) setError("No se pudo cargar la asignación."); } finally { if (n === seq.current) setLoading(false); }
    }, [api]);
    useEffect(() => { void load({}); }, [load]);

    const set = (key: string, patch: { guest_id?: number | null; room_id?: number | null; companions?: CompanionInput[] }) => {
        const next = { ...asg, [key]: { ...(asg[key] ?? {}), ...patch } };
        setAsg(next); setOutcome(null); void load(next);
    };
    const roomOf = (key: string, it: AssignmentView["items"][number]) => asg[key]?.room_id ?? it.room_id;
    const guestOf = (key: string, it: AssignmentView["items"][number]) => asg[key]?.guest_id ?? it.guest_id;
    const equivNeeded = useMemo(() => (view?.items ?? []).filter((it) => { const r = roomOf(it.key, it); return r != null && it.other_room_ids.includes(r); }).map((it) => it.key), [view, asg]); // eslint-disable-line react-hooks/exhaustive-deps

    if (loading) return <div className="p-10 text-center text-slate-500"><Loader2 className="animate-spin inline mr-2" size={18} />Cargando…</div>;
    if (error || !view) return <div className="p-6 text-red-700">{error ?? "Cotización no encontrada."}</div>;

    const unconfirmed = equivNeeded.filter((k) => !confirmEq[k]);
    const blocked = view.plan.items.filter((i) => i.issues.length > 0).length;
    const ready = view.convertible && view.plan.ready && view.conflicts.length === 0 && unconfirmed.length === 0;

    const run = async () => {
        if (busy) return; setBusy(true);
        try {
            const o = await api.convert({ assignments: asg, confirmedEquivalences: equivNeeded.filter((k) => confirmEq[k]) });
            setOutcome(o); setDialog(false); onDone?.(o); void load(asg);
        } catch { setOutcome({ result: "invalido", error: "No se pudieron generar las reservas; no se creó ninguna." }); setDialog(false); } finally { setBusy(false); }
    };

    return (
        <div className="space-y-5">
            <div>
                <h1 className="text-2xl font-bold text-slate-800">Asignar reservas · {view.quote.code}</h1>
                <p className="text-sm text-slate-500">{view.quote.company_name} · total aceptado {money(view.quote.total)} (IVA incluido) · {view.items.length} reserva(s) a generar</p>
            </div>

            {!view.convertible && <div className="rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-sm px-4 py-3 flex gap-2"><ShieldAlert size={18} className="shrink-0" />{view.reasons.join(" ")}</div>}

            {view.convertible && (
                <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">¿La empresa aceptó pero aún no entrega los nombres de las personas? <strong>Deja esta cotización pendiente</strong>: sigue aceptada y aparece en el panel como «pendiente de asignación». No se crean huéspedes ficticios ni reservas sin titular; las reservas se generan juntas cuando estén todos los datos.</p>
            )}

            <div className="flex flex-wrap gap-2 items-center">
                <button onClick={() => { const s = suggestRooms(view, asg); setAsg(s); void load(s); }} className="px-3 py-2 text-sm border border-slate-300 rounded-md inline-flex items-center gap-2 hover:bg-slate-50"><Sparkles size={15} /> Preseleccionar habitaciones</button>
                <span className="text-xs text-slate-500">Una preselección es solo una propuesta: no bloquea ni garantiza disponibilidad.</span>
            </div>

            <div className="grid lg:grid-cols-[1fr_300px] gap-5 items-start">
                <div className="space-y-4">
                    {view.items.map((it) => {
                        const room = roomOf(it.key, it); const guest = guestOf(it.key, it);
                        const conflict = view.conflicts.find((c) => c.key === it.key);
                        const roomsById = new Map(view.rooms.map((r) => [r.id, r] as const));
                        const opt = (id: number) => { const r = roomsById.get(id)!; const busyR = it.occupied_room_ids.includes(id); return <option key={id} value={id}>{`Hab. ${r.code} (${r.room_type}, hasta ${r.capacity_adults + r.capacity_children}) — ${busyR ? "OCUPADA en este tramo" : "libre"}`}</option>; };
                        return (
                            <section key={it.key} className={`bg-white rounded-lg border p-4 space-y-3 ${conflict ? "border-red-300" : "border-slate-200"}`} aria-label={`Reserva ${it.key}`}>
                                <div className="flex flex-wrap justify-between gap-2">
                                    <div><h2 className="font-semibold text-slate-800 capitalize">Línea {it.line_index + 1} · {it.occupancy} · habitación {it.room_index + 1}{it.segments_in_room > 1 ? ` · tramo ${it.segment_index + 1}/${it.segments_in_room}` : ""}</h2>
                                        <p className="text-sm text-slate-500">{d(it.check_in)} → {d(it.check_out)} · {it.nights} noche(s) · {it.adults} adulto(s)</p>
                                        {it.passenger_label && <p className="text-xs text-slate-600 mt-0.5"><span className="font-medium">Pasajeros / acompañantes indicados en la cotización:</span> {it.passenger_label} <span className="text-slate-400">(referencia: no crea huéspedes; el titular se elige abajo)</span></p>}</div>
                                    <div className="text-right text-sm"><div className="font-semibold">{money(it.price_total)}</div><div className="text-xs text-slate-400">neto {money(it.price_net)} + IVA {money(it.price_iva)}</div></div>
                                </div>
                                <div className="grid md:grid-cols-2 gap-3">
                                    <div><label className="text-xs font-medium text-slate-600">Huésped (existente)</label>
                                        <GuestPicker api={api} value={guest} name={guest ? (names[guest] ?? view.guests.find((g) => g.id === guest)?.full_name ?? null) : null}
                                            onPick={(g) => { setNames((n) => ({ ...n, [g.id]: g.full_name })); set(it.key, { guest_id: g.id }); }} onClear={() => set(it.key, { guest_id: null })} /></div>
                                    <div><label htmlFor={`room-${it.key}`} className="text-xs font-medium text-slate-600">Habitación</label>
                                        <select id={`room-${it.key}`} value={room ?? ""} onChange={(e) => set(it.key, { room_id: e.target.value ? Number(e.target.value) : null })} className="w-full px-2 py-2 border border-slate-300 rounded-md text-sm">
                                            <option value="">Elegir habitación…</option>
                                            {it.compatible_room_ids.length > 0 && <optgroup label={`Compatibles con «${it.occupancy}»`}>{it.compatible_room_ids.map(opt)}</optgroup>}
                                            {it.other_room_ids.length > 0 && <optgroup label="Otro tipo (requiere confirmar equivalencia)">{it.other_room_ids.map(opt)}</optgroup>}
                                        </select></div>
                                </div>
                                {room != null && it.other_room_ids.includes(room) && (
                                    <label className="flex items-start gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-md p-2"><input type="checkbox" checked={!!confirmEq[it.key]} onChange={(e) => setConfirmEq((c) => ({ ...c, [it.key]: e.target.checked }))} className="mt-0.5" />
                                        <span>Confirmo que esta habitación (otro tipo) es equivalente a «{it.occupancy}» para esta cotización. Queda anotado en la reserva.</span></label>
                                )}
                                {it.adults > 1 && (() => {
                                    const comps: CompanionInput[] = asg[it.key]?.companions ?? it.companions ?? [];
                                    const slots = Array.from({ length: it.adults - 1 }, (_, i) => comps[i] ?? {});
                                    const update = (i: number, c: CompanionInput) => set(it.key, { companions: slots.map((s, j) => (j === i ? c : s)) });
                                    return (
                                        <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2" aria-label={`Acompañantes ${it.key}`}>
                                            <p className="text-xs font-medium text-slate-700">Acompañantes ({it.adults - 1}) — la reserva lleva al titular y a {it.adults - 1} acompañante(s) identificado(s)</p>
                                            {slots.map((c, i) => (
                                                <div key={i} className="grid md:grid-cols-[1fr_160px_auto] gap-2 items-center">
                                                    {c.guest_id ? <div className="md:col-span-2 text-sm rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2"><strong>{names[c.guest_id] ?? view.guests.find((g) => g.id === c.guest_id)?.full_name ?? `Huésped #${c.guest_id}`}</strong> <span className="text-xs text-slate-500">(huésped existente, vinculado por usted)</span></div> : (<>
                                                        <input defaultValue={c.name ?? ""} onBlur={(e) => update(i, { ...c, name: e.target.value })} placeholder={`Nombre del acompañante ${i + 1} *`} aria-label={`Nombre del acompañante ${i + 1}`} className="px-2 py-2 border border-slate-300 rounded-md text-sm" />
                                                        <input defaultValue={c.document ?? ""} onBlur={(e) => update(i, { ...c, document: e.target.value })} placeholder="Documento (opcional)" aria-label={`Documento del acompañante ${i + 1}`} className="px-2 py-2 border border-slate-300 rounded-md text-sm" />
                                                    </>)}
                                                    {c.guest_id ? <button type="button" onClick={() => update(i, {})} className="text-xs text-slate-500 underline">Quitar vínculo</button>
                                                        : <GuestPicker api={api} value={null} name={null} onPick={(g) => { setNames((n) => ({ ...n, [g.id]: g.full_name })); update(i, { guest_id: g.id, name: g.full_name, document: g.document_number ?? "" }); }} onClear={() => undefined} />}
                                                </div>
                                            ))}
                                            <p className="text-[11px] text-slate-500">Se vincula a un huésped existente solo si usted lo elige; el nombre escrito a mano NO se busca ni se vincula solo.{it.companions_missing > 0 && <strong className="text-amber-800"> Falta identificar {it.companions_missing} acompañante(s).</strong>}</p>
                                        </div>
                                    );
                                })()}
                                {conflict && <p className="text-sm text-red-700 flex items-center gap-2"><AlertTriangle size={15} /> La habitación está ocupada en este tramo (reserva #{conflict.with.join(", #")}). Elige otra antes de generar.</p>}
                                {it.issues.length > 0 && !conflict && <p className="text-xs text-slate-500">Falta: {[it.issues.includes("falta_huesped") && "huésped", it.issues.includes("falta_habitacion") && "habitación", it.issues.includes("falta_acompanante") && `${it.companions_missing} acompañante(s)`, it.issues.includes("acompanantes_de_mas") && "(hay más acompañantes que adultos)", it.issues.includes("acompanante_repetido") && "(acompañante repetido o igual al titular)", it.issues.includes("solape_en_plan") && "(habitación repetida en fechas cruzadas)"].filter(Boolean).join(" y ")}.</p>}
                            </section>
                        );
                    })}
                </div>

                <aside className="bg-white rounded-lg border border-slate-200 p-4 space-y-3 lg:sticky lg:top-4">
                    <h2 className="font-semibold text-slate-800">Resumen</h2>
                    <dl className="text-sm space-y-1">
                        <div className="flex justify-between"><dt className="text-slate-500">Neto</dt><dd>{money(view.plan.totals.net)}</dd></div>
                        <div className="flex justify-between"><dt className="text-slate-500">IVA</dt><dd>{money(view.plan.totals.iva)}</dd></div>
                        <div className="flex justify-between font-semibold border-t border-slate-100 pt-1"><dt>Total</dt><dd>{money(view.plan.totals.total)}</dd></div>
                        <div className="flex justify-between text-xs"><dt className="text-slate-500">Σ reservas</dt><dd>{money(view.plan.items.reduce((s, i) => s + i.price_total, 0))}</dd></div>
                    </dl>
                    <p className={`text-xs rounded-md px-2 py-1 inline-flex items-center gap-1 ${view.plan.reconciles ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"}`}><CheckCircle2 size={12} /> {view.plan.reconciles ? "Cuadra exacto con la cotización" : "No cuadra con la cotización"}</p>
                    <ul className="text-xs text-slate-600 space-y-1">
                        <li>{blocked === 0 ? "✓ Todas las reservas tienen huésped y habitación" : `• ${blocked} reserva(s) incompleta(s)`}</li>
                        <li>{view.conflicts.length === 0 ? "✓ Sin conflictos de disponibilidad" : `• ${view.conflicts.length} conflicto(s) de disponibilidad`}</li>
                        {unconfirmed.length > 0 && <li>• {unconfirmed.length} equivalencia(s) por confirmar</li>}
                    </ul>
                    <button disabled={!ready || busy} onClick={() => setDialog(true)} className="w-full px-4 py-2.5 rounded-md text-sm font-semibold bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-40">Generar reservas</button>
                    <p className="text-[11px] text-slate-400">Las reservas nacen «pendientes», sin pagos. Todo o nada: si algo falla no se crea ninguna.</p>
                </aside>
            </div>

            {outcome && <Outcome o={outcome} />}

            {dialog && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" onClick={() => !busy && setDialog(false)}>
                    <div role="dialog" aria-modal="true" aria-labelledby="gen-title" className="bg-white rounded-xl max-w-md w-full p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
                        <h2 id="gen-title" className="text-lg font-bold">Generar {view.items.length} reserva(s)</h2>
                        <p className="text-sm text-slate-700">Se crearán reservas <strong>pendientes</strong> por {money(view.plan.totals.total)} (IVA incluido) vinculadas a {view.quote.code}. No se registran pagos. La disponibilidad se vuelve a comprobar al generar.</p>
                        <div className="flex justify-end gap-2">
                            <button onClick={() => setDialog(false)} disabled={busy} className="px-4 py-2 rounded-md border border-slate-300 text-sm">Volver</button>
                            <button onClick={run} disabled={busy} className="px-4 py-2 rounded-md bg-emerald-700 text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60">{busy && <Loader2 size={14} className="animate-spin" />}Sí, generar</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

function Outcome({ o }: { o: ConvertOutcome }) {
    const box = (tone: string, title: string, body: React.ReactNode) => <div role="status" className={`rounded-lg border p-4 ${tone}`}><p className="font-semibold">{title}</p><div className="text-sm mt-1">{body}</div></div>;
    switch (o.result) {
        case "generadas": return box("bg-emerald-50 border-emerald-200 text-emerald-900", "Reservas generadas", `Se crearon ${o.reservation_ids.length} reserva(s) pendientes vinculadas a la cotización. Aún no hay pagos registrados.`);
        case "ya_generadas": return box("bg-slate-50 border-slate-200 text-slate-800", "Ya estaban generadas", `La cotización ya tenía ${o.reservation_ids.length} reserva(s); no se creó nada nuevo.`);
        case "conflicto": return box("bg-red-50 border-red-200 text-red-900", "Conflicto de disponibilidad", "No se creó NINGUNA reserva. Elige otras habitaciones para los tramos marcados y reintenta.");
        case "incompleto": return box("bg-amber-50 border-amber-200 text-amber-900", "Faltan datos", "Cada reserva necesita un titular (huésped existente), sus acompañantes identificados y una habitación. No se creó nada.");
        default: return box("bg-red-50 border-red-200 text-red-900", "No se generaron reservas", o.error);
    }
}

"use client";

// Revisión pública de una cotización (LB-COT-02). Sin cuenta de usuario. Datos ficticios por ahora:
// la decisión se SIMULA en el navegador (no hay red ni escritura). Al conectarse, `submit` hará un POST
// con el token en el CUERPO (nunca en la URL de la petición, ni en logs ni analítica).

import { useEffect, useRef, useState } from "react";
import { CalendarDays, CheckCircle2, Circle, Clock, Download, Info, Loader2, Mail, Phone, ShieldAlert, XCircle } from "lucide-react";
import type { DecisionOutcome, PublicDecision, PublicQuoteView } from "@/lib/quotes/publicQuote";
import { simulateDecision, type DemoScenario } from "@/lib/quotes/demoFixtures";

const money = (n: number) => "$" + n.toLocaleString("es-CL");
// Noches sin saltos (cada una es el día siguiente de la anterior): se describen como rango; si no, se listan una a una.
const isContinuous = (d: string[]) => d.every((x, i) => i === 0 || Date.parse(x + "T00:00:00Z") - Date.parse(d[i - 1] + "T00:00:00Z") === 86400000);
const nightLabel = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("es-CL", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function Notice({ tone, icon, title, children }: { tone: "ok" | "warn" | "info" | "bad"; icon: React.ReactNode; title: string; children: React.ReactNode }) {
    const tones = { ok: "border-emerald-200 bg-emerald-50 text-emerald-900", warn: "border-amber-200 bg-amber-50 text-amber-900", info: "border-slate-200 bg-slate-50 text-slate-800", bad: "border-red-200 bg-red-50 text-red-900" } as const;
    return (
        <div role="status" className={`rounded-lg border p-4 flex gap-3 ${tones[tone]}`}>
            <div className="shrink-0 mt-0.5">{icon}</div>
            <div><p className="font-semibold">{title}</p><div className="text-sm mt-1 leading-relaxed">{children}</div></div>
        </div>
    );
}

/** Tres cosas distintas: cotización aceptada · alojamiento asignado · reserva confirmada. Nada se promete antes de tiempo. */
function Stage({ lodging }: { lodging: NonNullable<PublicQuoteView["lodging"]> }) {
    const steps: { label: string; done: boolean; hint: string }[] = [
        { label: "Cotización aceptada", done: true, hint: "Su conformidad comercial quedó registrada." },
        { label: "Alojamiento asignado", done: lodging !== "pendiente_asignacion", hint: lodging === "pendiente_asignacion" ? "Pendiente: el hostal debe asignar las habitaciones." : "Las habitaciones ya fueron asignadas." },
        { label: "Reserva confirmada", done: lodging === "confirmado", hint: lodging === "confirmado" ? "Su reserva está confirmada." : "Aún no: se le avisará cuando el hostal la confirme." },
    ];
    return (
        <ol className="grid sm:grid-cols-3 gap-3" aria-label="Etapas de su solicitud">
            {steps.map((st) => (
                <li key={st.label} className={`rounded-lg border p-3 text-sm ${st.done ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-white text-slate-600"}`}>
                    <p className="font-semibold flex items-center gap-2">{st.done ? <CheckCircle2 size={16} /> : <Circle size={16} />} {st.label}</p>
                    <p className="mt-1 text-xs leading-relaxed">{st.hint}</p>
                </li>
            ))}
        </ol>
    );
}

function OutcomePanel({ outcome, view }: { outcome: DecisionOutcome; view: PublicQuoteView }) {
    switch (outcome.result) {
        case "registrada":
            return outcome.decision === "aceptar"
                ? <Notice tone="ok" icon={<CheckCircle2 size={22} />} title="Aceptación registrada">{view.acceptance_note}</Notice>
                : <Notice tone="info" icon={<XCircle size={22} />} title="Respuesta registrada">Registramos que no desea continuar con esta cotización. Gracias por avisarnos; si cambian sus fechas o necesidades, con gusto le preparamos una nueva.</Notice>;
        case "ya_respondida":
            return <Notice tone="info" icon={<Info size={22} />} title="Esta cotización ya fue respondida">
                {outcome.decision === "aceptar"
                    ? (view.lodging === "confirmado" ? "Su reserva está confirmada. " : view.lodging === "asignado" ? "Ya registramos su aceptación y el hostal asignó su alojamiento; falta la confirmación final de la reserva. " : "Ya registramos su aceptación comercial; el alojamiento aún está pendiente de asignación. ")
                    : "Ya registramos que no desea continuar. "}No es necesario volver a responder. Si necesita cambios, escríbanos respondiendo el correo de la cotización.</Notice>;
        case "vencida":
            return <Notice tone="warn" icon={<Clock size={22} />} title="La cotización venció">Su vigencia terminó{view.valid_until_label ? ` el ${view.valid_until_label}` : ""}. Escríbanos respondiendo el correo y le enviamos una cotización vigente.</Notice>;
        case "conflicto":
            return <Notice tone="warn" icon={<ShieldAlert size={22} />} title="No pudimos registrar su respuesta">Esta cotización fue actualizada o retirada. Por favor contáctenos respondiendo el correo para enviarle la versión vigente.</Notice>;
        case "limitada":
            return <Notice tone="warn" icon={<Clock size={22} />} title="Demasiados intentos">Espere unos minutos e inténtelo nuevamente.</Notice>;
        default:
            return <Notice tone="bad" icon={<ShieldAlert size={22} />} title="Enlace no válido">Este enlace no es válido o ya no está disponible. Respondiendo el correo de la cotización podemos enviarle uno nuevo.</Notice>;
    }
}

/** `demoScenario`: datos ficticios sin red. `liveToken`: modo real; la decisión es un POST con el token en el CUERPO (nunca en la URL). */
export default function QuoteReview({ view, demoScenario, liveToken, contact }: { view: PublicQuoteView; demoScenario?: DemoScenario; liveToken?: string; contact?: { email: string; phone?: string | null } }) {
    const [pending, setPending] = useState<PublicDecision | null>(null); // diálogo de confirmación abierto
    const [reason, setReason] = useState("");
    const [busy, setBusy] = useState(false);
    const [outcome, setOutcome] = useState<DecisionOutcome | null>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!pending) return;
        cancelRef.current?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) setPending(null); };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [pending, busy]);

    const submit = async () => {
        if (!pending || busy) return; // evita doble envío
        setBusy(true);
        if (liveToken) {
            try {
                const res = await fetch("/api/public/quote-decision", {
                    method: "POST", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ token: liveToken, decision: pending, ...(pending === "rechazar" && reason.trim() ? { reason: reason.trim() } : {}) }),
                });
                const body = await res.json().catch(() => ({}));
                const r = body?.result;
                setOutcome(
                    r === "registrada" ? { result: "registrada", decision: pending, conversion: pending === "aceptar" ? "pendiente_asignacion" : "sin_reservas" }
                    : r === "ya_respondida" ? { result: "ya_respondida", decision: body.decision === "rechazar" ? "rechazar" : "aceptar" }
                    : r === "vencida" ? { result: "vencida" } : r === "conflicto" ? { result: "conflicto" } : r === "limitada" ? { result: "limitada" } : { result: "invalida" },
                );
            } catch { setOutcome({ result: "limitada" }); } // sin conexión: se pide reintentar; no se asume nada
        } else {
            await new Promise((r) => setTimeout(r, 700)); // DEMO: sin red
            setOutcome(simulateDecision(demoScenario!, pending));
        }
        setBusy(false);
        setPending(null);
    };

    // Estado a mostrar: si hay resultado de una decisión, ese; si no, el estado de la propia cotización.
    const staticOutcome: DecisionOutcome | null =
        view.state === "aceptada" ? { result: "ya_respondida", decision: "aceptar" }
        : view.state === "rechazada" ? { result: "ya_respondida", decision: "rechazar" }
        : view.state === "vencida" ? { result: "vencida" }
        : view.state === "no_disponible" ? { result: "invalida" } : null;
    const shown = outcome ?? staticOutcome;
    const canDecide = view.state === "pendiente" && !outcome;

    return (
        <div className="min-h-screen bg-slate-50 text-slate-900">
            {!liveToken && <div className="bg-amber-100 text-amber-900 text-xs text-center py-1.5 px-3">DATOS FICTICIOS DE DEMOSTRACIÓN — no se registra nada</div>}
            <header className="bg-slate-900 text-white">
                <div className="max-w-3xl mx-auto px-4 py-5 flex items-center gap-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/logo-pagina.png" alt="" className="h-12 w-12 rounded bg-white/90 object-contain p-1" />
                    <div>
                        <p className="text-lg font-semibold leading-tight">Hostal Loreto Belén</p>
                        <p className="text-sm text-slate-300">Puerto Natales, Chile</p>
                    </div>
                </div>
            </header>

            <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
                <section className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                    <div className="p-5 flex flex-wrap items-start justify-between gap-3">
                        <div>
                            <p className="text-xs uppercase tracking-wide text-slate-500">Cotización</p>
                            <h1 className="text-2xl font-bold">{view.code}</h1>
                            <p className="text-slate-700 mt-1">Para <strong>{view.company_name}</strong></p>
                        </div>
                        <div className="sm:text-right">
                            <p className="text-xs uppercase tracking-wide text-slate-500">Total (IVA incluido)</p>
                            <p className="text-3xl font-bold text-slate-900" aria-label={`Total ${money(view.total)}`}>{money(view.total)}</p>
                        </div>
                    </div>
                    <div className={`px-5 py-3 text-sm flex flex-wrap items-center justify-between gap-2 border-t ${view.state === "vencida" ? "bg-amber-50 border-amber-200 text-amber-900" : "bg-emerald-50 border-emerald-100 text-emerald-900"}`}>
                        {view.valid_until_label
                            ? <span className="inline-flex items-center gap-1.5 font-medium"><Clock size={16} /> {view.state === "vencida" ? "Venció" : "Válida hasta"} el {view.valid_until_label} (inclusive)</span>
                            : <span />}
                        {view.state === "pendiente" && <span className="text-xs">Responda antes de esa fecha para mantener estos valores.</span>}
                    </div>
                    {view.stay && <p className="px-5 py-4 text-sm text-slate-700 flex gap-2 border-t border-slate-100"><CalendarDays size={18} className="shrink-0 text-slate-500" /> {view.stay}</p>}
                </section>

                {(view.state === "aceptada" && view.lodging) && <Stage lodging={view.lodging} />}
                {outcome?.result === "registrada" && outcome.decision === "aceptar" && <Stage lodging="pendiente_asignacion" />}

                <section className="bg-white rounded-xl border border-slate-200 p-5">
                    <h2 className="font-semibold mb-3">Habitaciones</h2>
                    <ul className="divide-y divide-slate-100">
                        {view.lines.map((l, i) => (
                            <li key={i} className="py-3 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1">
                                <div>
                                    <p className="font-medium">{l.rooms} × {l.occupancy} <span className="text-slate-500 font-normal">· {l.nights} {l.nights === 1 ? "noche" : "noches"}</span></p>
                                    <p className="text-sm text-slate-600">{l.when}</p>
                                    {l.dates.length > 1 && !isContinuous(l.dates) && (
                                        <details className="mt-1 text-xs text-slate-500">
                                            <summary className="cursor-pointer select-none underline decoration-dotted">Ver las {l.dates.length} noches una por una</summary>
                                            <p className="mt-1 leading-relaxed">{l.dates.map(nightLabel).join(" · ")}</p>
                                        </details>
                                    )}
                                </div>
                                <p className="text-sm text-slate-700 sm:text-right whitespace-nowrap">{money(l.subtotal)} <span className="text-slate-500">neto</span></p>
                            </li>
                        ))}
                    </ul>
                    <dl className="mt-4 ml-auto max-w-xs text-sm space-y-1">
                        {view.discount && (<>
                            <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(view.gross)}</dd></div>
                            <div className="flex justify-between text-emerald-700"><dt>{view.discount.label}</dt><dd>-{money(view.discount.amount)}</dd></div>
                        </>)}
                        <div className="flex justify-between"><dt>Neto</dt><dd>{money(view.net)}</dd></div>
                        <div className="flex justify-between"><dt>IVA (19%)</dt><dd>{money(view.iva)}</dd></div>
                        <div className="flex justify-between border-t border-slate-200 pt-2 text-lg font-bold"><dt>Total</dt><dd>{money(view.total)}</dd></div>
                    </dl>
                </section>

                {view.conditions.length > 0 && (
                    <section className="bg-white rounded-xl border border-slate-200 p-5 text-sm">
                        <h2 className="font-semibold mb-2">Condiciones</h2>
                        <ul className="list-disc pl-5 space-y-1 text-slate-700">{view.conditions.map((c, i) => <li key={i}>{c}</li>)}</ul>
                    </section>
                )}

                {shown && <OutcomePanel outcome={shown} view={view} />}

                {canDecide && (
                    <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
                        <h2 className="font-semibold">¿Desea continuar?</h2>
                        <p className="text-sm text-slate-600">Aceptar la cotización registra su conformidad comercial. No genera una reserva: nuestro equipo asigna las habitaciones y luego le confirma el alojamiento.</p>
                        <div className="flex flex-col sm:flex-row gap-3">
                            <button onClick={() => { setReason(""); setPending("aceptar"); }} className="flex-1 sm:flex-none px-6 py-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold">Aceptar cotización</button>
                            <button onClick={() => { setReason(""); setPending("rechazar"); }} className="flex-1 sm:flex-none px-6 py-3 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold">Rechazar</button>
                        </div>
                    </section>
                )}

                <section className="bg-white rounded-xl border border-slate-200 p-5 grid sm:grid-cols-2 gap-4 text-sm" aria-label="Documento y contacto">
                    <div>
                        <h2 className="font-semibold mb-2">Documento</h2>
                        {liveToken ? (
                            // POST de formulario: el token va en el cuerpo (no en la URL). Lectura sin efectos: no consume el enlace.
                            <form method="POST" action="/api/public/quote-pdf">
                                <input type="hidden" name="token" value={liveToken} />
                                <button type="submit" className="px-4 py-2.5 rounded-lg border border-slate-300 hover:bg-slate-50 font-medium inline-flex items-center gap-2"><Download size={16} /> Descargar PDF de la cotización</button>
                            </form>
                        ) : <button disabled className="px-4 py-2.5 rounded-lg border border-slate-200 text-slate-400 inline-flex items-center gap-2 cursor-not-allowed"><Download size={16} /> Descargar PDF (no disponible en la demostración)</button>}
                        <p className="text-xs text-slate-500 mt-2">Es la misma versión y los mismos importes que ve en esta página.</p>
                    </div>
                    <div>
                        <h2 className="font-semibold mb-2">¿Dudas o cambios?</h2>
                        <ul className="space-y-1.5 text-slate-700">
                            <li className="flex items-center gap-2"><Mail size={16} className="text-slate-500" /> <a className="underline" href={`mailto:${contact?.email ?? "reservas@loretobelen.cl"}`}>{contact?.email ?? "reservas@loretobelen.cl"}</a></li>
                            {contact?.phone && <li className="flex items-center gap-2"><Phone size={16} className="text-slate-500" /> <a className="underline" href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}>{contact.phone}</a></li>}
                        </ul>
                        <p className="text-xs text-slate-500 mt-2">También puede responder el correo con que recibió la cotización.</p>
                    </div>
                </section>

                <p className="text-xs text-slate-500 text-center pt-2">Hostal Loreto Belén · Puerto Natales, Chile</p>
            </main>

            {pending && (
                <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setPending(null)}>
                    <div role="dialog" aria-modal="true" aria-labelledby="dlg-title" className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
                        <h2 id="dlg-title" className="text-lg font-bold">{pending === "aceptar" ? "Confirmar aceptación" : "Confirmar rechazo"}</h2>
                        {pending === "aceptar" ? (
                            <p className="text-sm text-slate-700">Va a aceptar la cotización <strong>{view.code}</strong> por <strong>{money(view.total)}</strong> (IVA incluido). Esto <strong>no</strong> es todavía una reserva confirmada: el hostal asignará las habitaciones y se pondrá en contacto.</p>
                        ) : (
                            <div className="space-y-2">
                                <p className="text-sm text-slate-700">Va a rechazar la cotización <strong>{view.code}</strong>.</p>
                                <label htmlFor="reason" className="text-sm text-slate-600">Motivo (opcional)</label>
                                <textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 500))} rows={3} className="w-full border border-slate-300 rounded-md p-2 text-sm" placeholder="Nos ayuda a mejorar" />
                                <p className="text-xs text-slate-400">No incluya datos personales ni de pago.</p>
                            </div>
                        )}
                        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                            <button ref={cancelRef} disabled={busy} onClick={() => setPending(null)} className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 disabled:opacity-50">Volver</button>
                            <button disabled={busy} onClick={submit} className={`px-4 py-2.5 rounded-lg text-white font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-60 ${pending === "aceptar" ? "bg-emerald-700 hover:bg-emerald-800" : "bg-slate-800 hover:bg-slate-900"}`}>
                                {busy && <Loader2 size={16} className="animate-spin" />} {pending === "aceptar" ? "Sí, aceptar" : "Sí, rechazar"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

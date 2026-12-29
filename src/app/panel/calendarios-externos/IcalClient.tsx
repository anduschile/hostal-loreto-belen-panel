"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Clock, Copy, RefreshCw, XCircle, PauseCircle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { can } from "@/lib/auth/permissions";

type Room = { id: number; code: string; name: string; room_type: string };
type Counts = { inserted: number; updated: number; unchanged: number; cancelled: number; revived: number; conflicts: number; held_empty_feed?: boolean } | null;
type Cal = {
    id: string; room_id: number; channel: "booking" | "airbnb"; has_import_url: boolean; import_url_masked: string | null; is_active: boolean;
    last_sync_at: string | null; last_success_at: string | null; last_status: "never" | "ok" | "error" | "held"; last_error: string | null;
    consecutive_failures: number; last_counts: Counts; active_blocks: number; export_url: string | null;
};
type ReviewEvent = {
    id: number; room_code: string; channel: string; start_date: string; end_date: string; state: string;
    resolution: string; issue: string | null; version: number; linked_reservation_id: number | null; copy_of_event_id: number | null;
    reservation_candidates: { id: number; code: string; start: string; end: string; exact: boolean; confirmable: boolean }[];
    event_candidates: { id: number; channel: string; exact: boolean; resolution: string }[];
    history: { at: string; actor: string | null; action: string }[];
};
type Conflict = {
    room_id: number; room_code: string; block_reservation_id: number; block_channel: string; block_start: string; block_end: string;
    other_reservation_id: number; other_code: string; other_status: string; other_source: string | null; other_start: string; other_end: string; kind: string;
};

const CHANNELS = [{ key: "booking", label: "Booking.com" }, { key: "airbnb", label: "Airbnb" }] as const;
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-CL", { timeZone: "America/Punta_Arenas", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const fmtDay = (d: string) => d.split("-").reverse().join("/");
const errMsg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function StatusChip({ c }: { c: Cal }) {
    if (!c.is_active) return <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600"><PauseCircle size={12} />Inactivo</span>;
    const map = {
        never: ["bg-amber-50 text-amber-800", <Clock key="i" size={12} />, "Sin sincronizar"],
        ok: ["bg-emerald-50 text-emerald-800", <CheckCircle2 key="i" size={12} />, "Sincronizado"],
        held: ["bg-amber-50 text-amber-800", <AlertTriangle key="i" size={12} />, "Feed vacío retenido"],
        error: ["bg-red-50 text-red-800", <XCircle key="i" size={12} />, "Error"],
    } as const;
    const [cls, icon, label] = map[c.last_status];
    return <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${cls}`}>{icon}{label}</span>;
}

export default function IcalClient() {
    const { role } = useAuth();
    const isAdmin = role === "superadmin";
    const canSync = can(role, "ical:sync"); // LB-COORD-36: la interfaz refleja el permiso; la barrera real está en el servidor
    const [rooms, setRooms] = useState<Room[]>([]);
    const [cals, setCals] = useState<Cal[]>([]);
    const [conflicts, setConflicts] = useState<Conflict[]>([]);
    const [reviews, setReviews] = useState<ReviewEvent[]>([]);
    const [reviewAvailable, setReviewAvailable] = useState(false);
    const [cron, setCron] = useState<boolean | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState<string | null>(null);
    const [editUrl, setEditUrl] = useState<Record<string, string>>({});

    const fetchData = useCallback(async () => {
        const [a, b, review] = await Promise.all([fetch("/api/ical/calendars", { cache: "no-store" }), fetch("/api/ical/conflicts", { cache: "no-store" }), fetch("/api/ical/review", { cache: "no-store" })]);
        const ja = await a.json().catch(() => null);
        if (!a.ok || !ja?.ok) throw new Error(ja?.error || "No se pudieron leer los calendarios");
        const jb = await b.json().catch(() => null);
        const jr = await review.json().catch(() => null);
        return { reviews: (review.ok && jr?.ok && Array.isArray(jr.data) ? jr.data : []) as ReviewEvent[], reviewAvailable: review.ok && jr?.ok === true, rooms: ja.data.rooms as Room[], cals: ja.data.calendars as Cal[], cron: !!ja.cron_configured, conflicts: (b.ok && jb?.ok ? jb.data : []) as Conflict[] };
    }, []);
    const apply = useCallback((d: Awaited<ReturnType<typeof fetchData>>) => { setReviews(d.reviews); setReviewAvailable(d.reviewAvailable); setRooms(d.rooms); setCals(d.cals); setCron(d.cron); setConflicts(d.conflicts); }, []);
    const load = useCallback(async () => {
        try { apply(await fetchData()); } catch (e) { toast.error(errMsg(e, "Error al cargar")); } finally { setLoading(false); }
    }, [fetchData, apply]);
    useEffect(() => {
        let alive = true;
        fetchData().then((d) => { if (alive) { apply(d); setLoading(false); } }).catch((e) => { if (alive) { toast.error(errMsg(e, "Error al cargar")); setLoading(false); } });
        return () => { alive = false; };
    }, [fetchData, apply]);

    async function call(key: string, url: string, method: string, body?: unknown, okMsg?: string) {
        setBusy(key);
        try {
            const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
            const j = await res.json().catch(() => null);
            if (!res.ok || j?.ok === false) throw new Error(j?.error || j?.outcome?.error || "No se pudo completar la acción");
            if (okMsg) toast.success(okMsg);
            await load();
            return j;
        } catch (e) { toast.error(errMsg(e, "No se pudo completar la acción")); await load(); return null; } finally { setBusy(null); }
    }

    const reviewEvent = async (event: ReviewEvent, action: string, targetId?: number) => {
        const messages: Record<string, string> = {
            link: "Confirmar que es la misma reserva. Se retirará solo el bloqueo duplicado; la reserva administrativa se conservará.",
            copy: "Confirmar que es una copia del evento seleccionado. Su ocupación dependerá del origen y no se reexportará.",
            independent: "Confirmar que es una ocupación independiente, rechazando las coincidencias sugeridas. Seguirá bloqueada en el PANEL y en el otro canal.",
            reopen: "Reabrir la revisión. Las fechas siguen bloqueadas en el PANEL y en el otro canal.",
            release: "Liberar el bloqueo retenido de este evento desaparecido del feed. La reserva administrativa no se modificará.",
        };
        if (!confirm(messages[action])) return;
        await call(`review-${event.id}`, "/api/ical/review", "POST", { event_id: event.id, action, target_id: targetId ?? null, expected_version: event.version }, "Revisión registrada");
    };

    const create = (room: Room, channel: string) => call(`new-${room.id}-${channel}`, "/api/ical/calendars", "POST", { room_id: room.id, channel }, "Calendario creado (inactivo)");
    const sync = async (c: Cal) => {
        const j = await call(`sync-${c.id}`, `/api/ical/calendars/${c.id}/sync`, "POST");
        const o = j?.outcome;
        if (o?.status === "ok") toast.success(`Sincronizado: ${o.counts.inserted} nuevas, ${o.counts.updated} modificadas, ${o.counts.cancelled} canceladas`);
        else if (o?.status === "held") toast.warning("Feed vacío: no se canceló nada (se confirmará si se repite)");
        else if (o?.status === "skipped") toast.info(o.error);
    };
    const toggle = (c: Cal) => {
        if (c.is_active && !confirm("Desactivar no libera las ocupaciones ya importadas: seguirán bloqueando la habitación. ¿Continuar?")) return;
        void call(`act-${c.id}`, `/api/ical/calendars/${c.id}`, "PATCH", { is_active: !c.is_active }, c.is_active ? "Calendario desactivado" : "Calendario activado");
    };
    const saveUrl = async (c: Cal) => {
        const v = (editUrl[c.id] ?? "").trim();
        const j = await call(`url-${c.id}`, `/api/ical/calendars/${c.id}`, "PATCH", { import_url: v === "" ? null : v }, v === "" ? "URL eliminada" : "URL guardada");
        if (j) setEditUrl((s) => { const n = { ...s }; delete n[c.id]; return n; });
    };
    const regenerate = (c: Cal) => {
        if (!confirm("El enlace actual dejará de funcionar y habrá que pegar el nuevo en Booking/Airbnb. ¿Regenerar?")) return;
        void call(`tok-${c.id}`, `/api/ical/calendars/${c.id}`, "PATCH", { regenerate_token: true }, "Enlace de exportación regenerado");
    };
    const copy = async (t: string) => { try { await navigator.clipboard.writeText(t); toast.success("Enlace copiado"); } catch { toast.error("No se pudo copiar"); } };

    if (loading) return <div className="p-6 text-sm text-slate-500">Cargando…</div>;
    const nActive = cals.filter((c) => c.is_active).length;

    return (
        <div className="p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold">Calendarios externos (Booking y Airbnb)</h1>
                    <p className="text-sm text-slate-600 mt-1">Una conexión por habitación y canal. {nActive} activa(s) de {cals.length} configurada(s).</p>
                </div>
                <div className="flex gap-2">
                    <button onClick={() => void load()} className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50"><RefreshCw size={14} />Actualizar</button>
                    {canSync && <button disabled={!reviewAvailable || busy !== null || cals.filter((c) => c.is_active && c.has_import_url).length === 0}
                        onClick={async () => { const j = await call("all", "/api/ical/sync", "POST"); if (j) toast.success("Sincronización completa terminada"); }}
                        className="inline-flex items-center gap-1.5 rounded bg-slate-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"><RefreshCw size={14} className={busy === "all" ? "animate-spin" : ""} />Sincronizar todo</button>}
                </div>
            </div>

            {conflicts.length > 0 ? (
                <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4">
                    <div className="flex items-center gap-2 font-semibold text-red-900"><AlertTriangle size={18} />{conflicts.length} conflicto(s) de ocupación: una reserva de un canal se cruza con otra de la misma habitación</div>
                    <p className="mt-1 text-sm text-red-900">Hay que resolverlos en el canal o en el panel (posible sobreventa). La sincronización no cancela reservas propias.</p>
                    <ul className="mt-2 space-y-1 text-sm text-red-950">
                        {conflicts.map((c) => (
                            <li key={`${c.block_reservation_id}-${c.other_reservation_id}`} className="rounded bg-white/70 px-2 py-1">
                                <b>Hab. {c.room_code}</b>: bloqueo {c.block_channel === "booking" ? "Booking" : "Airbnb"} {fmtDay(c.block_start)} → {fmtDay(c.block_end)} se cruza con{" "}
                                {c.kind === "ical_vs_ical" ? `bloqueo ${c.other_source?.replace("ical:", "")}` : `reserva ${c.other_code} (${c.other_status})`} {fmtDay(c.other_start)} → {fmtDay(c.other_end)}
                            </li>
                        ))}
                    </ul>
                </div>
            ) : (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900 flex items-center gap-2"><CheckCircle2 size={16} />Sin conflictos de ocupación entre canales y reservas propias.</div>
            )}

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                <p><b>Importante:</b> iCal no es instantáneo. Booking y Airbnb leen nuestro enlace cuando ellos quieren (suele ser cada varias horas) y nosotros leemos los suyos cada vez que se sincroniza ({cron ? "programada configurada" : "la sincronización programada NO está configurada: solo funciona el botón"}).
                    Una reserva nueva en un canal puede tardar horas en bloquear el otro: no hay garantía de actualización inmediata y existe riesgo de doble reserva en esa ventana.</p>
                <p>Si falla una descarga, se conservan las ocupaciones que ya estaban bloqueadas; nunca se liberan por un error de red.</p>
            </div>

            <section aria-labelledby="ical-review-heading" className="rounded-lg border border-slate-300 bg-white p-4 space-y-3">
                <h2 id="ical-review-heading" className="text-lg font-semibold">Conciliación e incidencias</h2>
                <p className="text-sm text-slate-600">Las fechas solo sugieren coincidencias. Cada evento nuevo bloquea sus fechas en el PANEL y en el otro canal; clasificarlo confirma a qué reserva corresponde. Esto no acredita que los canales comerciales estén sincronizados.</p>
                {!reviewAvailable ? <p role="alert" className="text-sm text-amber-800">La revisión todavía no está disponible en este entorno. La sincronización queda suspendida.</p> : reviews.length === 0 ? <p className="text-sm text-slate-500">Sin eventos para revisar.</p> : reviews.map((event) => (
                    <article key={event.id} className="rounded border border-slate-200 p-3 space-y-2 text-sm">
                        <p><b>{event.room_code} · {event.channel} · Evento {event.id}</b> · {fmtDay(event.start_date)} → {fmtDay(event.end_date)}</p>
                        <p>{reviewLabel(event.resolution)} · {event.state === "active" ? "Presente en el feed" : "Ausente del feed"}
                            {event.linked_reservation_id ? ` · Reserva vinculada ${event.linked_reservation_id}` : ""}
                            {event.copy_of_event_id ? ` · Copia del evento ${event.copy_of_event_id}` : ""}</p>
                        {event.issue && <p className="text-amber-800">{issueLabel(event.issue)}</p>}
                        {event.reservation_candidates.map((candidate) => <div key={candidate.id} className="flex flex-wrap items-center gap-2">
                            <span>Candidata {candidate.code}: {fmtDay(candidate.start)} → {fmtDay(candidate.end)} ({candidate.exact ? candidate.confirmable ? "coincidencia exacta" : "requiere reserva confirmada o en check-in" : "coincidencia parcial; requiere resolver las fechas"})</span>
                            {isAdmin && candidate.exact && candidate.confirmable && event.state === "active" && <button disabled={busy !== null} onClick={() => void reviewEvent(event, "link", candidate.id)} className="rounded border px-2 py-1">Confirmar vínculo</button>}
                        </div>)}
                        {event.event_candidates.map((candidate) => <div key={candidate.id} className="flex flex-wrap items-center gap-2">
                            <span>Posible relación con evento {candidate.id} de {candidate.channel}. La coincidencia no demuestra identidad.</span>
                            {isAdmin && candidate.exact && ["independent", "linked"].includes(candidate.resolution) && event.state === "active" && <button disabled={busy !== null} onClick={() => void reviewEvent(event, "copy", candidate.id)} className="rounded border px-2 py-1">Confirmar copia</button>}
                        </div>)}
                        {isAdmin && <div className="flex flex-wrap gap-2">
                            {event.state === "active" && event.resolution !== "independent" && <button disabled={busy !== null} onClick={() => void reviewEvent(event, "independent")} className="rounded border px-2 py-1">Confirmar independiente / rechazar coincidencias</button>}
                            {event.resolution !== "pending" && <button disabled={busy !== null} onClick={() => void reviewEvent(event, "reopen")} className="rounded border px-2 py-1">Reabrir revisión</button>}
                            {event.state === "gone" && event.resolution === "pending" && <button disabled={busy !== null} onClick={() => void reviewEvent(event, "release")} className="rounded border px-2 py-1">Liberar bloqueo retenido</button>}
                        </div>}
                        <details><summary className="cursor-pointer">Historial de revisión</summary>
                            {event.history.length ? <ul className="mt-2 space-y-1">{event.history.map((entry, i) => <li key={i}>{fmt(entry.at)} · {actionLabel(entry.action)} · {entry.actor ? `Usuario ${entry.actor}` : "Control automático"}</li>)}</ul> : <p>Sin decisiones registradas.</p>}
                        </details>
                    </article>
                ))}
                {!isAdmin && <p className="text-xs text-slate-500">Las decisiones de conciliación requieren un superadministrador.</p>}
            </section>

            <div className="space-y-4">
                {rooms.map((room) => (
                    <section key={room.id} className="rounded-lg border border-slate-200 bg-white">
                        <header className="border-b border-slate-100 px-4 py-2 flex items-baseline gap-2"><h2 className="font-semibold">{room.name}</h2><span className="text-xs text-slate-500">{room.code} · {room.room_type}</span></header>
                        <div className="divide-y divide-slate-100">
                            {CHANNELS.map(({ key, label }) => {
                                const c = cals.find((x) => x.room_id === room.id && x.channel === key);
                                if (!c) return (
                                    <div key={key} className="flex items-center justify-between px-4 py-2 text-sm"><span className="text-slate-500">{label}: sin configurar</span>
                                        {isAdmin && <button disabled={busy !== null} onClick={() => void create(room, key)} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">Configurar</button>}</div>
                                );
                                const k = c.last_counts;
                                return (
                                    <div key={key} className="px-4 py-3 text-sm space-y-2">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <b className="w-24">{label}</b><StatusChip c={c} />
                                            <span className="text-xs text-slate-500">Última sincronización: {fmt(c.last_sync_at)}{c.last_success_at && c.last_status === "error" ? ` · último éxito ${fmt(c.last_success_at)}` : ""}</span>
                                            <span className="text-xs text-slate-500">· {c.active_blocks} ocupación(es) importada(s) vigente(s)</span>
                                            <div className="ml-auto flex gap-2">
                                                {canSync && <button disabled={!reviewAvailable || busy !== null || !c.is_active || !c.has_import_url} onClick={() => void sync(c)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50 disabled:opacity-40"><RefreshCw size={12} className={busy === `sync-${c.id}` ? "animate-spin" : ""} />Sincronizar</button>}
                                                {isAdmin && <button disabled={busy !== null} onClick={() => toggle(c)} className={`rounded px-2 py-1 text-xs ${c.is_active ? "border border-slate-300 hover:bg-slate-50" : "bg-emerald-600 text-white hover:bg-emerald-700"}`}>{c.is_active ? "Desactivar" : "Activar"}</button>}
                                            </div>
                                        </div>
                                        {c.last_status === "error" && c.last_error && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-900">Error ({c.consecutive_failures} seguido{c.consecutive_failures === 1 ? "" : "s"}): {c.last_error}. Las ocupaciones anteriores se conservan.</p>}
                                        {c.last_status === "held" && c.last_error && <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">{c.last_error}</p>}
                                        {k && c.last_status === "ok" && <p className="text-xs text-slate-500">Última: {k.inserted} nuevas · {k.updated} modificadas · {k.cancelled} canceladas · {k.unchanged} sin cambios{k.conflicts ? ` · ${k.conflicts} conflicto(s)` : ""}</p>}
                                        <div className="grid gap-2 md:grid-cols-2">
                                            <div>
                                                <p className="text-xs font-medium text-slate-600">Importar desde {label} (URL privada del calendario)</p>
                                                {isAdmin ? (
                                                    <div className="mt-1 flex gap-1">
                                                        <input value={editUrl[c.id] ?? ""} onChange={(e) => setEditUrl((s) => ({ ...s, [c.id]: e.target.value }))} placeholder={c.has_import_url ? `Guardada: ${c.import_url_masked} (pegar para reemplazar)` : "https://… (pegar la URL iCal del canal)"} className="w-full rounded border border-slate-300 px-2 py-1 text-xs" autoComplete="off" spellCheck={false} />
                                                        <button disabled={busy !== null || (editUrl[c.id] ?? "") === ""} onClick={() => void saveUrl(c)} className="rounded bg-slate-900 px-2 py-1 text-xs text-white disabled:opacity-40">Guardar</button>
                                                        {c.has_import_url && <button disabled={busy !== null} onClick={() => { setEditUrl((s) => ({ ...s, [c.id]: "" })); if (confirm("¿Quitar la URL de importación?")) void call(`url-${c.id}`, `/api/ical/calendars/${c.id}`, "PATCH", { import_url: null }, "URL eliminada"); }} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">Quitar</button>}
                                                    </div>
                                                ) : <p className="mt-1 text-xs text-slate-500">{c.has_import_url ? c.import_url_masked : "Sin URL"}</p>}
                                            </div>
                                            <div>
                                                <p className="text-xs font-medium text-slate-600">Exportar a {label} (pegar este enlace en el canal)</p>
                                                {isAdmin && c.export_url ? (
                                                    <div className="mt-1 flex gap-1">
                                                        <input readOnly value={c.export_url} onFocus={(e) => e.currentTarget.select()} className="w-full rounded border border-slate-300 bg-slate-50 px-2 py-1 text-xs" />
                                                        <button onClick={() => void copy(c.export_url!)} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50" title="Copiar"><Copy size={12} /></button>
                                                        <button disabled={busy !== null} onClick={() => regenerate(c)} className="rounded border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50">Regenerar</button>
                                                    </div>
                                                ) : <p className="mt-1 text-xs text-slate-500">Solo lo ve el superadministrador.</p>}
                                                {!c.is_active && <p className="mt-1 text-[11px] text-slate-500">El enlace no entrega datos mientras el calendario esté inactivo.</p>}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </section>
                ))}
            </div>
            <p className="text-xs text-slate-500">El calendario exportado solo contiene fechas ocupadas (“No disponible”): nunca nombres, teléfonos, notas ni importes. Las ocupaciones importadas aparecen en rojo como “Bloqueada” en el calendario y reservas.</p>
        </div>
    );
}

function reviewLabel(value: string): string {
    return ({ pending: "Pendiente de revisión", independent: "Ocupación independiente", linked: "Conciliado con reserva", copy: "Copia confirmada", released: "Bloqueo liberado" } as Record<string, string>)[value] ?? value;
}
function issueLabel(value: string): string {
    return ({ unreviewed: "Clasificación pendiente. Las fechas están protegidas; confirma a qué reserva corresponden.", reservation_changed: "La reserva vinculada cambió. Se conserva la ocupación externa para revisión.", external_cancelled: "El evento externo desapareció; la reserva administrativa se conserva.", copy_origin_gone: "El origen desapareció. La copia confirmada no prolonga su bloqueo.", copy_dates_changed: "Las fechas de la copia difieren del origen; revisar la conexión externa.", copy_changed: "La relación de copia requiere una nueva revisión.", external_missing: "Evento desaparecido sin identidad resuelta: bloqueo retenido hasta revisión.", event_changed: "El evento confirmado cambió de fechas. Conserva su exportación; revisa las nuevas fechas y posibles conflictos.", reopened: "Revisión reabierta." } as Record<string, string>)[value] ?? "Incidencia pendiente de revisión.";
}
function actionLabel(value: string): string {
    return ({ link: "Vínculo confirmado", copy: "Copia confirmada", independent: "Ocupación independiente confirmada", reopen: "Revisión reabierta", release: "Bloqueo liberado", block_restored: "Bloqueo técnico recuperado", feed_changed: "Cambio del evento externo", integrity_review: "Estado de integridad actualizado" } as Record<string, string>)[value] ?? "Acción registrada";
}

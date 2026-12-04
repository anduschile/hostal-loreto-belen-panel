"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { X } from "lucide-react";
import { KIND_LABEL, REQUIRABLE_KINDS, describeGroups, type RequirableKind } from "@/lib/docs/kinds";

// LB-EMP-01A — Condiciones comerciales y administrativas de UNA empresa (por id). Solo superadmin modifica; recepción consulta.
type Terms = {
    internal_quote: boolean; send_quote_to_client: boolean; direct_booking: boolean; pending_roster_allowed: boolean; ceco_required: boolean; ceco_mode: "reserva" | "pasajero"; doc_tracking: boolean;
    notes: string | null; groups: string[][]; version: number | null; updated_at?: string | null; configured: boolean;
};
const FLAGS: { key: keyof Pick<Terms, "internal_quote" | "send_quote_to_client" | "direct_booking" | "pending_roster_allowed" | "ceco_required" | "doc_tracking">; label: string; hint: string }[] = [
    { key: "internal_quote", label: "Genera cotización interna", hint: "Se prepara una cotización interna para sus reservas corporativas directas (próxima intervención; hoy solo se registra la condición)." },
    { key: "send_quote_to_client", label: "Envío comercial de cotización al cliente", hint: "Se le envía la cotización por correo (flujo ya existente)." },
    { key: "direct_booking", label: "Reserva directa sin cotización previa", hint: "Puede reservar sin solicitar cotización." },
    { key: "pending_roster_allowed", label: "Nómina pendiente autorizada", hint: "Se acepta reservar sin nómina de pasajeros. Solo se registra; todavía no habilita conversiones sin titular." },
    { key: "ceco_required", label: "CECO requerido", hint: "Cada operación debe registrar su centro de costo antes de la salida." },
    { key: "doc_tracking", label: "Seguimiento documental de salida", hint: "Alerta en el dashboard si faltan documentos antes de la salida. Obligatorio para exigir CECO o documentos." },
];

export default function CompanyTermsModal({ company, canEdit, onClose }: { company: { id: number; name: string }; canEdit: boolean; onClose: () => void }) {
    const [t, setT] = useState<Terms | null>(null);
    const [err, setErr] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    // Incorporación supervisada de estadías vigentes (solo para una empresa YA guardada con seguimiento activo)
    const [savedTracking, setSavedTracking] = useState(false);
    const [scope, setScope] = useState<null | { count: number; rows: { reservation_id: number; code: string | null; status: string; check_in: string; check_out: string; room_code: string | null; guest_name: string | null }[] }>(null);
    const [incBusy, setIncBusy] = useState(false);

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await fetch(`/api/companies/${company.id}/terms`);
                const j = await res.json().catch(() => ({}));
                if (!res.ok || j.ok === false) throw new Error(j.error || "No se pudieron cargar las condiciones");
                if (alive) { setT({ ...j.data, ceco_mode: j.data.ceco_mode ?? "reserva" }); setSavedTracking(!!j.data.configured && !!j.data.doc_tracking); }
            } catch (e: any) { if (alive) setErr(e.message); }
        })();
        return () => { alive = false; };
    }, [company.id]);

    const setGroup = (gi: number, kind: RequirableKind, on: boolean) => setT((cur) => {
        if (!cur) return cur;
        const groups = cur.groups.map((g) => [...g]);
        const current = groups[gi] ?? [];   // la fila «Nuevo grupo» aún no existe en cur.groups
        groups[gi] = on ? [...new Set([...current, kind])] : current.filter((k) => k !== kind);
        return { ...cur, groups: groups.filter((g) => g.length > 0) };
    });

    const reviewScope = async () => {
        setIncBusy(true);
        try {
            const res = await fetch(`/api/companies/${company.id}/terms/incorporate`);
            const j = await res.json().catch(() => ({}));
            if (!res.ok || j.ok === false) throw new Error(j.error || "No se pudo calcular el alcance");
            setScope({ count: j.count, rows: j.rows });
        } catch (e: any) { toast.error(e.message); } finally { setIncBusy(false); }
    };
    const incorporate = async () => {
        if (!scope) return;
        setIncBusy(true);
        try {
            const res = await fetch(`/api/companies/${company.id}/terms/incorporate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected: scope.count }) });
            const j = await res.json().catch(() => ({}));
            if (!res.ok || j.ok === false) throw new Error(j.error || "No se pudo incorporar");
            toast.success(`${j.count} estadía(s) vigente(s) incorporadas al control documental. Ningún documento se marcó como recibido.`);
            setScope(null);
        } catch (e: any) { toast.error(e.message); setScope(null); } finally { setIncBusy(false); }
    };

    const save = async () => {
        if (!t) return;
        setSaving(true);
        try {
            const { version, configured, updated_at, ...body } = t; void version; void configured; void updated_at;   // el PUT es estricto: solo los campos editables
            const res = await fetch(`/api/companies/${company.id}/terms`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            const j = await res.json().catch(() => ({}));
            if (!res.ok || j.ok === false) throw new Error(j.error || "No se pudo guardar");
            toast.success("Condiciones guardadas. Solo afectan a operaciones nuevas.");
            onClose();
        } catch (e: any) { toast.error(e.message); } finally { setSaving(false); }
    };

    const groupsView = t ? [...t.groups, ...(canEdit ? [[]] : [])] : [];
    return (
        <div role="dialog" aria-modal="true" aria-label={`Condiciones de ${company.name}`} className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
            <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
                <div className="flex items-center justify-between p-4 border-b bg-gray-50 shrink-0">
                    <h3 className="font-semibold text-gray-900">Condiciones comerciales y documentales · {company.name}</h3>
                    <button onClick={onClose} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
                </div>
                <div className="p-5 space-y-4 text-sm overflow-y-auto">
                    {err && <p className="rounded border border-red-300 bg-red-50 p-3 text-red-900">{err}</p>}
                    {!t && !err && <p className="text-gray-500">Cargando…</p>}
                    {t && (
                        <>
                            {!t.configured && <p className="rounded border border-slate-200 bg-slate-50 p-2 text-slate-700">Empresa sin configurar: todo apagado (no se asume OC, CECO ni tratamientos especiales).</p>}
                            <div className="space-y-2">
                                {FLAGS.map((f) => (
                                    <label key={f.key} className="flex items-start gap-2">
                                        <input type="checkbox" disabled={!canEdit} checked={t[f.key]} className="mt-1"
                                            onChange={(e) => setT({ ...t, [f.key]: e.target.checked, ...(f.key === "doc_tracking" && !e.target.checked ? { ceco_required: false, groups: [] } : {}) })} />
                                        <span><span className="font-medium text-gray-900">{f.label}</span><br /><span className="text-xs text-gray-500">{f.hint}</span></span>
                                    </label>
                                ))}
                            </div>

                            {t.ceco_required && (
                                <label className="block">Modalidad de CECO
                                    <select disabled={!canEdit} value={t.ceco_mode} onChange={(e) => setT({ ...t, ceco_mode: e.target.value as "reserva" | "pasajero" })} className="mt-1 w-full rounded border border-gray-300 p-2">
                                        <option value="reserva">Común de la reserva (basta un CECO vigente)</option>
                                        <option value="pasajero">Individual por pasajero (un CECO por cada pasajero identificado)</option>
                                    </select>
                                    <span className="text-xs text-gray-500">En la modalidad individual los acompañantes sin identificar quedan como pendiente; nunca se vinculan por nombre.</span>
                                </label>
                            )}

                            <fieldset className="rounded border border-gray-200 p-3" disabled={!t.doc_tracking || !canEdit}>
                                <legend className="px-1 font-medium text-gray-900">Documentación comercial requerida antes de la salida</legend>
                                <p className="text-xs text-gray-500 mb-2">Cada fila es un grupo: basta <b>uno</b> de los marcados (O). Todos los grupos deben cumplirse (Y). Ej.: una fila con OC y HES = «OC o HES»; dos filas, una con OC y otra con HES = «OC y HES».</p>
                                {groupsView.map((g, gi) => (
                                    <div key={gi} className="flex flex-wrap gap-3 py-1 border-t first:border-t-0 border-gray-100">
                                        <span className="text-xs text-gray-500 w-14">{g.length ? `Grupo ${gi + 1}` : "Nuevo grupo"}</span>
                                        {REQUIRABLE_KINDS.map((k) => (
                                            <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={g.includes(k)} onChange={(e) => setGroup(gi, k, e.target.checked)} />{KIND_LABEL[k]}</label>
                                        ))}
                                    </div>
                                ))}
                                <p className="mt-2 text-xs text-gray-600">Resultado: <b>{describeGroups(t.groups)}</b>{t.ceco_required ? " · CECO requerido" : ""}</p>
                            </fieldset>

                            {canEdit && savedTracking && (
                                <div className="rounded border border-sky-200 bg-sky-50 p-3" data-testid="incorporar-vigentes">
                                    <p className="font-medium text-gray-900">Incorporar estadías vigentes al control</p>
                                    <p className="text-xs text-gray-600 mb-2">Para las reservas de esta empresa que ya existían antes de configurarla: pasajeros alojados ahora y reservas confirmadas próximas. No incluye la historia finalizada ni marca documentos como recibidos.</p>
                                    {!scope ? (
                                        <button type="button" onClick={reviewScope} disabled={incBusy} className="rounded border border-sky-500 bg-white px-3 py-1.5 text-sky-900 hover:bg-sky-100 disabled:opacity-50">{incBusy ? "Calculando…" : "Revisar alcance"}</button>
                                    ) : scope.count === 0 ? (
                                        <p className="text-gray-700">No hay estadías vigentes por incorporar. <button type="button" className="underline" onClick={() => setScope(null)}>Cerrar</button></p>
                                    ) : (
                                        <div className="space-y-2">
                                            <p><b>{scope.count}</b> estadía(s) se incorporarán{scope.count > scope.rows.length ? ` (se muestran ${scope.rows.length})` : ""}:</p>
                                            <ul className="max-h-32 overflow-y-auto text-xs text-gray-700 list-disc pl-4">
                                                {scope.rows.map((r) => <li key={r.reservation_id}>{r.code} · {r.guest_name ?? "sin titular"} · Hab. {r.room_code ?? "—"} · {r.check_in} → {r.check_out} · {r.status === "checked_in" ? "alojado" : "confirmada"}</li>)}
                                            </ul>
                                            <div className="flex gap-2">
                                                <button type="button" onClick={incorporate} disabled={incBusy} className="rounded bg-sky-700 px-3 py-1.5 font-semibold text-white hover:bg-sky-800 disabled:opacity-50">Incorporar {scope.count} estadía(s)</button>
                                                <button type="button" onClick={() => setScope(null)} className="rounded border border-gray-300 px-3 py-1.5 hover:bg-white">Cancelar</button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            <label className="block">Notas internas
                                <textarea disabled={!canEdit} value={t.notes ?? ""} maxLength={500} rows={2} onChange={(e) => setT({ ...t, notes: e.target.value })} className="mt-1 w-full rounded border border-gray-300 p-2" />
                            </label>
                            <p className="text-xs text-gray-500">Cada reserva conserva la copia de estas condiciones con que se creó: cambiarlas aquí no altera operaciones anteriores. {t.version ? `Versión actual: ${t.version}.` : ""}</p>
                            {!canEdit && <p className="text-xs text-amber-800">Solo un superadmin puede modificar estas condiciones.</p>}
                        </>
                    )}
                </div>
                <div className="flex justify-end gap-2 p-4 border-t bg-gray-50 shrink-0">
                    <button onClick={onClose} className="rounded border border-gray-300 px-3 py-2 hover:bg-white">Cerrar</button>
                    {canEdit && t && <button onClick={save} disabled={saving} className="rounded bg-emerald-600 px-3 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">{saving ? "Guardando…" : "Guardar condiciones"}</button>}
                </div>
            </div>
        </div>
    );
}

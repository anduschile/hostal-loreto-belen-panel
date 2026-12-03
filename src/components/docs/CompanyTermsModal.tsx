"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { X } from "lucide-react";
import { KIND_LABEL, REQUIRABLE_KINDS, describeGroups, type RequirableKind } from "@/lib/docs/kinds";

// LB-EMP-01A — Condiciones comerciales y administrativas de UNA empresa (por id). Solo superadmin modifica; recepción consulta.
type Terms = {
    internal_quote: boolean; send_quote_to_client: boolean; direct_booking: boolean; pending_roster_allowed: boolean; ceco_required: boolean; doc_tracking: boolean;
    notes: string | null; groups: string[][]; version: number | null; configured: boolean;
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

    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const res = await fetch(`/api/companies/${company.id}/terms`);
                const j = await res.json().catch(() => ({}));
                if (!res.ok || j.ok === false) throw new Error(j.error || "No se pudieron cargar las condiciones");
                if (alive) setT(j.data);
            } catch (e: any) { if (alive) setErr(e.message); }
        })();
        return () => { alive = false; };
    }, [company.id]);

    const setGroup = (gi: number, kind: RequirableKind, on: boolean) => setT((cur) => {
        if (!cur) return cur;
        const groups = cur.groups.map((g) => [...g]);
        groups[gi] = on ? [...new Set([...groups[gi], kind])] : groups[gi].filter((k) => k !== kind);
        return { ...cur, groups: groups.filter((g) => g.length > 0) };
    });

    const save = async () => {
        if (!t) return;
        setSaving(true);
        try {
            const { version, configured, ...body } = t; void version; void configured;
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

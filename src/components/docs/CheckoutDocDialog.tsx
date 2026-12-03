"use client";

import { useState } from "react";
import Link from "next/link";
import { describeGroups, KIND_SHORT, type DocKind } from "@/lib/docs/kinds";

// LB-EMP-02A — Revisión documental previa al check-out. NO impide la salida: pide revisar y dejar una observación.
export type CheckoutDocInfo = {
    reservationId: number;
    message?: string;
    missing: { commercial_missing: string[][]; ceco_missing: boolean; tax_pending: boolean };
    registered: { id: number; kind: string; reference: string; guest_id: number | null }[];
};

/** Interpreta la respuesta 409 del servidor; null si no es una revisión documental. */
export function parseDocPending(reservationId: number, status: number, json: any): CheckoutDocInfo | null {
    if (status !== 409 || json?.error !== "documentacion_pendiente") return null;
    return { reservationId, message: json.message, missing: json.missing, registered: json.registered ?? [] };
}

export default function CheckoutDocDialog({ info, busy, onCancel, onConfirm }: {
    info: CheckoutDocInfo; busy?: boolean; onCancel: () => void; onConfirm: (review: { acknowledged: true; justification: string }) => void;
}) {
    const [ack, setAck] = useState(false);
    const [text, setText] = useState("");
    const ok = ack && text.trim().length >= 10;
    const m = info.missing;
    return (
        <div role="dialog" aria-modal="true" aria-labelledby="doc-checkout-title" className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl">
                <h2 id="doc-checkout-title" className="text-lg font-semibold text-gray-900">Documentación pendiente antes del check-out</h2>
                <p className="mt-1 text-sm text-gray-600">{info.message ?? "Faltan documentos de respaldo de la empresa."} El pasajero puede retirarse igual; la alerta seguirá en el dashboard hasta regularizar.</p>

                <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm">
                    <p className="font-medium text-amber-900">Pendientes comerciales</p>
                    <ul className="mt-1 list-disc pl-5 text-amber-900">
                        {m.commercial_missing.map((g, i) => <li key={i}>Falta: {describeGroups([g])}</li>)}
                        {m.ceco_missing && <li>Falta: CECO (centro de costo)</li>}
                    </ul>
                </div>

                <div className="mt-3 text-sm">
                    <p className="font-medium text-gray-800">Documentos registrados</p>
                    {info.registered.length === 0
                        ? <p className="text-gray-500">Ninguno.</p>
                        : <ul className="mt-1 list-disc pl-5 text-gray-700">{info.registered.map((d) => <li key={d.id}>{KIND_SHORT[d.kind as DocKind] ?? d.kind}: {d.reference}</li>)}</ul>}
                </div>

                <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-2 text-sm text-slate-700">
                    <span className="font-medium">Situación tributaria (aparte): </span>
                    {m.tax_pending ? "sin facturar. Registrar OC, HES o constancias no la cambia." : "facturada."}
                </div>

                <label className="mt-4 flex items-start gap-2 text-sm text-gray-800">
                    <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1" />
                    He revisado la documentación y continúo con el check-out sabiendo que queda pendiente.
                </label>
                <label className="mt-3 block text-sm font-medium text-gray-800">Observación (obligatoria, mínimo 10 caracteres)
                    <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={300} rows={3}
                        className="mt-1 w-full rounded border border-gray-300 p-2 text-sm font-normal" placeholder="Ej.: la empresa enviará la OC mañana por correo" />
                </label>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <Link href={`/panel/documentos?reserva=${info.reservationId}`} className="text-sm text-blue-700 underline">Gestionar documentos de esta reserva</Link>
                    <div className="flex gap-2">
                        <button type="button" onClick={onCancel} disabled={busy} className="rounded border border-gray-300 px-3 py-2 text-sm hover:bg-gray-50">Cancelar</button>
                        <button type="button" disabled={!ok || busy} onClick={() => onConfirm({ acknowledged: true, justification: text.trim() })}
                            className="rounded bg-orange-600 px-3 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50">
                            {busy ? "Registrando…" : "Registrar check-out con pendientes"}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}

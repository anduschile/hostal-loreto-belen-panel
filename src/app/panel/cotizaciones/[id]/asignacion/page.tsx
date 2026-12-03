"use client";

// LB-COT-02 §5 — Asignación supervisada de una cotización ACEPTADA (datos reales vía /api/quotes/[id]/convert).
// Cerrada por omisión: la API responde 404 mientras QUOTE_CONVERSION_ENABLED no esté activa (y las migraciones 02-03 sin aplicar).
import { use, useMemo } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import AsignacionReservas, { type AssignmentApi } from "@/components/quotes/AsignacionReservas";

export default function Page({ params }: { params: Promise<{ id: string }> }) {
    const { id } = use(params);
    const api = useMemo<AssignmentApi>(() => ({
        async load() {
            const r = await fetch(`/api/quotes/${id}/convert`, { cache: "no-store" });
            const j = await r.json();
            if (!r.ok || !j.ok) throw new Error(j.error ?? "error");
            return j.data;
        },
        async searchGuests(text) {
            const r = await fetch(`/api/guests/search?q=${encodeURIComponent(text)}`, { cache: "no-store" });
            const j = await r.json();
            return (j.data ?? []).map((g: any) => ({ id: g.id, full_name: g.full_name, document_number: g.document_id, is_active: true }));
        },
        async createGuest(g) {
            const r = await fetch("/api/guests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(g) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok || !j.ok || !j.data?.id) throw new Error(j.error || "No se pudo crear el huésped.");
            return { id: j.data.id, full_name: j.data.full_name, document_number: j.data.document_id ?? null, is_active: true };
        },
        async convert({ assignments, confirmedEquivalences }) {
            const r = await fetch(`/api/quotes/${id}/convert`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ assignments, confirmedEquivalences }) });
            const j = await r.json().catch(() => ({}));
            return j.result ? j : { result: "invalido", error: j.error ?? "No se pudieron generar las reservas." };
        },
    }), [id]);
    return (
        <div className="p-6 max-w-6xl mx-auto space-y-5">
            <Link href={`/panel/cotizaciones/${id}`} className="px-3 py-2 border border-slate-300 rounded-md text-sm inline-flex items-center gap-2 text-slate-700 hover:bg-slate-50"><ArrowLeft size={16} /> Volver a la cotización</Link>
            <AsignacionReservas api={api} />
        </div>
    );
}

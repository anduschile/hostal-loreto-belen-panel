"use client";

// LB-COT-02 — Asignación con DATOS FICTICIOS: el repositorio en memoria reproduce las reglas de la RPC SQL. No toca la base.
import { useEffect, useState } from "react";
import AsignacionReservas, { type AssignmentApi } from "@/components/quotes/AsignacionReservas";
import { convertQuote, getAssignmentView } from "@/lib/quotes/conversionService";

export default function AsignacionDemo() {
    const [api, setApi] = useState<AssignmentApi | null>(null);
    useEffect(() => {
        void import("@/lib/quotes/demoTracking").then((m) => m.buildDemoTracking()).then(({ quoteForAssignment, gateway }) => {
            const now = new Date("2026-12-04T12:00:00Z");
            setApi({
                load: async (assignments) => (await getAssignmentView(gateway, quoteForAssignment.id, assignments, { now }))!,
                searchGuests: (t) => gateway.searchGuests(t),
                createGuest: async (g) => gateway.addGuest({ full_name: g.full_name, document_number: g.document_id ?? null }),
                convert: ({ assignments, confirmedEquivalences }) => convertQuote(gateway, { quoteId: quoteForAssignment.id, assignments, confirmedEquivalences }, { now }),
            });
        });
    }, []);
    return api ? <AsignacionReservas api={api} /> : <p className="p-8 text-slate-500">Generando escenario ficticio…</p>;
}

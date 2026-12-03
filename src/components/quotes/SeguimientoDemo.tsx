"use client";

// LB-COT-02 — Seguimiento con DATOS FICTICIOS generados ejecutando los flujos reales sobre repositorios en memoria.
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import SeguimientoCotizaciones from "@/components/quotes/SeguimientoCotizaciones";
import type { TrackedQuote } from "@/lib/quotes/trackingModel";

export default function SeguimientoDemo({ onAssign }: { onAssign?: () => void }) {
    const [rows, setRows] = useState<TrackedQuote[] | null>(null);
    useEffect(() => { void import("@/lib/quotes/demoTracking").then((m) => m.buildDemoTracking()).then((r) => setRows(r.tracked)); }, []);
    return rows ? <SeguimientoCotizaciones rows={rows} onAssign={onAssign ? () => onAssign() : undefined} /> : <p className="text-slate-500"><Loader2 className="inline animate-spin mr-2" size={16} />Generando escenario ficticio…</p>;
}

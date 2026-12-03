"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import AsignacionDemo from "@/components/quotes/AsignacionDemo";

// LB-COT-02 §5 — Asignación supervisada con DATOS FICTICIOS (repositorio en memoria). No lee ni escribe en la base.
export default function Page() {
    return (
        <div className="p-6 max-w-6xl mx-auto space-y-5">
            <Link href="/panel/cotizaciones/diseno" className="px-3 py-2 border border-slate-300 rounded-md text-sm inline-flex items-center gap-2 text-slate-700 hover:bg-slate-50"><ArrowLeft size={16} /> Volver al seguimiento</Link>
            <div className="rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2">DATOS FICTICIOS (LB-COT-02): las reservas que generes aquí existen solo en memoria de esta pestaña.</div>
            <AsignacionDemo />
        </div>
    );
}

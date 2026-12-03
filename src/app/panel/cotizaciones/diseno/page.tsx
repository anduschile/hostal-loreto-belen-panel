"use client";

// LB-COT-02 §8 — Seguimiento comercial con DATOS FICTICIOS. Las filas salen de ejecutar los flujos reales (crear, enviar, aceptar por
// enlace, convertir) sobre repositorios en memoria con reloj fijo: no lee ni escribe en la base. Hereda quotes:read del layout.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import SeguimientoDemo from "@/components/quotes/SeguimientoDemo";

export default function DisenoSeguimientoPage() {
    const router = useRouter();
    return (
        <div className="p-6 max-w-6xl mx-auto space-y-5">
            <Link href="/panel/cotizaciones" className="px-3 py-2 border border-slate-300 rounded-md text-sm inline-flex items-center gap-2 text-slate-700 hover:bg-slate-50"><ArrowLeft size={16} /> Volver a cotizaciones</Link>
            <div className="rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2">DATOS FICTICIOS (LB-COT-02): nada de esta pantalla lee ni modifica información real.</div>
            <SeguimientoDemo onAssign={() => router.push("/panel/cotizaciones/diseno/asignacion")} />
        </div>
    );
}

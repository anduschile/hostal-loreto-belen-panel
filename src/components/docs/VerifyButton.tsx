"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

// LB-EMP-02A — Repite la comprobación documental de un check-out que quedó «verificación pendiente» por un fallo técnico.
export default function VerifyButton({ reservationId }: { reservationId: number }) {
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);
    async function run() {
        setBusy(true); setMsg(null);
        try {
            const res = await fetch(`/api/reservations/${reservationId}/documents/verify`, { method: "POST" });
            const j = await res.json().catch(() => ({}));
            if (!res.ok || !j.ok) setMsg(j.error ?? "No se pudo verificar todavía. Reintente.");
            else router.refresh();
        } catch { setMsg("No se pudo verificar todavía. Reintente."); } finally { setBusy(false); }
    }
    return (
        <span className="inline-flex items-center gap-2">
            <button type="button" onClick={run} disabled={busy} className="px-2.5 py-1 border border-purple-400 rounded-md bg-white text-purple-900 hover:bg-purple-50 disabled:opacity-50">
                {busy ? "Verificando…" : "Reintentar verificación"}
            </button>
            {msg && <span role="alert" className="text-xs text-red-700">{msg}</span>}
        </span>
    );
}

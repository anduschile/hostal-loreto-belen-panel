"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Summary } from "@/lib/docs/exitControl";
import DocExitControlView, { CheckedAt } from "@/components/docs/DocExitControlView";
import DocControlList from "@/components/docs/DocControlList";

// LB-EMP-02A — Actualización periódica sencilla mientras la página permanece abierta (sin cron ni servicios externos).
//  · cada REFRESH_MS, sin solapar consultas (una sola en vuelo);
//  · no actualiza si la pestaña está oculta, si hay un campo de formulario con el foco o un diálogo abierto (no interrumpe lo que se está escribiendo);
//  · si una actualización falla CONSERVA lo último comprobado y lo avisa: nunca muestra ceros por un fallo;
//  · muestra la hora de la última comprobación satisfactoria.
export const REFRESH_MS = 60_000;

/** ¿Hay algo que el usuario esté haciendo y que una actualización no deba interrumpir? */
export function shouldSkipRefresh(doc: Pick<Document, "hidden" | "activeElement" | "querySelector">): boolean {
    if (doc.hidden) return true;
    const el = doc.activeElement as HTMLElement | null;
    if (el) {
        const tag = (el.tagName || "").toLowerCase();
        if (tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable) return true;
    }
    return !!doc.querySelector("dialog[open], [role='dialog'], [aria-modal='true']");
}

export default function DocControlLive({ initial, checkedAt, variant, intervalMs = REFRESH_MS }: {
    initial: Summary | null; checkedAt: string | null; variant: "dashboard" | "list"; intervalMs?: number;
}) {
    const [summary, setSummary] = useState<Summary | null>(initial);
    const [last, setLast] = useState<string | null>(initial ? checkedAt : null);
    const [failed, setFailed] = useState(false);
    const inflight = useRef(false);

    const refresh = useCallback(async () => {
        if (inflight.current) return;   // sin refrescos superpuestos
        inflight.current = true;
        try {
            const res = await fetch("/api/docs/control", { cache: "no-store" });
            const j = await res.json().catch(() => null);
            if (!res.ok || !j?.ok || !j.summary) throw new Error("fallo");
            setSummary(j.summary as Summary); setLast(String(j.checkedAt)); setFailed(false);
        } catch { setFailed(true); } finally { inflight.current = false; }
    }, []);

    useEffect(() => {
        const id = setInterval(() => { if (!shouldSkipRefresh(document)) void refresh(); }, intervalMs);
        return () => clearInterval(id);
    }, [refresh, intervalMs]);

    if (variant === "dashboard") return <DocExitControlView summary={summary} checkedAt={last} refreshFailed={failed} />;
    return summary
        ? <><DocControlList summary={summary} /><CheckedAt checkedAt={last} refreshFailed={failed} /></>
        : <p className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">No se pudo calcular el control documental. Reintente.</p>;
}

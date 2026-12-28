"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader2, AlertTriangle, ArrowLeft, Info } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { can } from "@/lib/auth/permissions";
import { ROOM_TYPES, type PublicRoomType } from "@/lib/public-api/schema";

const ROOM_TYPE_LABELS: Record<PublicRoomType, string> = {
    matrimonial: "Matrimonial",
    doble: "Doble",
    triple: "Triple",
    cuadruple: "Cuádruple",
};

const fmt = (n: number) => n.toLocaleString("es-CL");
const money = (n: number) => "$" + fmt(n);
const digits = (s: string) => Number(s.replace(/\D/g, "")) || 0;

type RateRow = { room_type: PublicRoomType; nightly_rate_clp: number; updated_at: string; updated_by: string | null } | null;
type HistoryRow = { id: number; room_type: string; old_rate_clp: number | null; new_rate_clp: number | null; actor: string; reason: string | null; changed_at: string };

export default function TarifasPublicasPage() {
    const { user, role, loading: authLoading } = useAuth();
    const router = useRouter();
    const [rates, setRates] = useState<Record<PublicRoomType, RateRow>>({} as any);
    const [vals, setVals] = useState<Record<PublicRoomType, number>>({ matrimonial: 0, doble: 0, triple: 0, cuadruple: 0 });
    const [history, setHistory] = useState<HistoryRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [savingType, setSavingType] = useState<PublicRoomType | null>(null);

    useEffect(() => {
        if (authLoading) return;
        if (!user || !can(role, "publicrates:write")) {
            toast.error("No tiene permiso para editar las tarifas públicas.");
            router.replace("/panel/cotizaciones");
            return;
        }
        (async () => {
            try {
                const r = await fetch("/api/public-rates?history=1");
                const rj = await r.json();
                if (rj.ok) {
                    setRates(rj.data.rates);
                    setVals(
                        Object.fromEntries(
                            ROOM_TYPES.map((t) => [t, rj.data.rates[t]?.nightly_rate_clp ?? 0])
                        ) as Record<PublicRoomType, number>
                    );
                    setHistory(rj.data.history ?? []);
                } else {
                    toast.error(rj.error || "Error al cargar tarifas públicas");
                }
            } catch {
                toast.error("Error al cargar tarifas públicas");
            } finally {
                setLoading(false);
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authLoading, user, role, router]);

    const refreshHistory = async () => {
        const r = await fetch("/api/public-rates?history=1");
        const rj = await r.json();
        if (rj.ok) {
            setRates(rj.data.rates);
            setHistory(rj.data.history ?? []);
        }
    };

    const save = async (type: PublicRoomType) => {
        const rate = vals[type];
        if (!(rate > 0)) {
            toast.error("La tarifa debe ser mayor a $0.");
            return;
        }
        setSavingType(type);
        try {
            const r = await fetch("/api/public-rates", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ room_type: type, rate_clp: rate, expected_rate_clp: rates[type]?.nightly_rate_clp ?? null }),
            });
            const rj = await r.json();
            if (!rj.ok) throw new Error(rj.error || "No se pudo guardar.");
            toast.success(`Tarifa pública de ${ROOM_TYPE_LABELS[type]} guardada.`);
            await refreshHistory();
        } catch (err: any) {
            toast.error(err.message || "No se pudo guardar.");
        } finally {
            setSavingType(null);
        }
    };

    const clear = async (type: PublicRoomType) => {
        if (!confirm(`¿Retirar la tarifa pública de ${ROOM_TYPE_LABELS[type]}? Quedará sin tarifa (no en $0).`)) return;
        setSavingType(type);
        try {
            const r = await fetch(`/api/public-rates?room_type=${type}`, { method: "DELETE" });
            const rj = await r.json();
            if (!rj.ok) throw new Error(rj.error || "No se pudo retirar.");
            setVals((v) => ({ ...v, [type]: 0 }));
            toast.success(`Tarifa pública de ${ROOM_TYPE_LABELS[type]} retirada.`);
            await refreshHistory();
        } catch (err: any) {
            toast.error(err.message || "No se pudo retirar.");
        } finally {
            setSavingType(null);
        }
    };

    if (loading || authLoading) return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-slate-400" /></div>;

    const backBtn = "px-3 py-2 border border-slate-300 rounded-md text-sm text-slate-700 hover:bg-slate-50 inline-flex items-center gap-2";

    return (
        <div className="p-6 max-w-3xl mx-auto space-y-6 pb-16">
            <div className="space-y-3">
                <Link href="/panel/cotizaciones" className={backBtn}><ArrowLeft size={16} /> Volver a cotizaciones</Link>
                <h1 className="text-2xl font-bold text-slate-800">Tarifas públicas (LB-TAR-01 / WEB-67A)</h1>
                <p className="text-sm text-slate-500">
                    Valor final por noche, por tipo de habitación, <strong>con IVA incluido</strong>. Esta tarifa es la que se
                    usa para reservas particulares directas y para el sitio público — es independiente de las tarifas del
                    cotizador empresarial y de los convenios de empresa.
                </p>
            </div>

            <div role="note" className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
                <Info size={16} className="mt-0.5 shrink-0" />
                <span>
                    &quot;Single&quot; ($88.000, ocupación individual) no aparece aquí: hoy no existe ese tipo físico de
                    habitación en el sistema (solo matrimonial, doble, triple y cuádruple). Queda pendiente de definición
                    comercial — ver el informe de entrega de LB-TAR-01.
                </span>
            </div>

            <section className="bg-white rounded-lg border border-slate-200 p-5 space-y-4">
                <h2 className="font-semibold text-slate-700">Tarifa por noche</h2>
                {ROOM_TYPES.map((t) => {
                    const row = rates[t];
                    return (
                        <div key={t} className="flex flex-wrap items-center gap-3 border-b border-slate-100 pb-3 last:border-0">
                            <label className="w-28 text-sm text-slate-600">{ROOM_TYPE_LABELS[t]}</label>
                            <div className="relative">
                                <span className="absolute left-2 top-2 text-slate-400 text-sm">$</span>
                                <input
                                    inputMode="numeric"
                                    value={vals[t] ? fmt(vals[t]) : ""}
                                    placeholder="0"
                                    onChange={(e) => setVals({ ...vals, [t]: digits(e.target.value) })}
                                    className="pl-6 pr-2 py-2 w-40 border border-slate-300 rounded-md text-sm"
                                />
                            </div>
                            <button
                                onClick={() => save(t)}
                                disabled={savingType === t}
                                className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-xs font-medium disabled:opacity-50"
                            >
                                Guardar
                            </button>
                            {can(role, "publicrates:clear") && (<button
                                onClick={() => clear(t)}
                                disabled={savingType === t || !row}
                                className="px-3 py-2 border border-slate-300 rounded-md text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                            >
                                Retirar
                            </button>)}
                            {!row && <span className="text-amber-600 text-xs inline-flex items-center gap-1"><AlertTriangle size={14} /> sin tarifa configurada</span>}
                            {row && (
                                <span className="text-xs text-slate-400">
                                    actualizado por {row.updated_by ?? "—"} el {new Date(row.updated_at).toLocaleString("es-CL")}
                                </span>
                            )}
                        </div>
                    );
                })}
            </section>

            {history.length > 0 && (
                <section className="bg-white rounded-lg border border-slate-200 p-5 space-y-2">
                    <h2 className="font-semibold text-slate-700">Historial de modificaciones</h2>
                    <div className="text-xs text-slate-600 space-y-1 max-h-64 overflow-y-auto">
                        {history.map((h) => (
                            <div key={h.id} className="flex flex-wrap gap-2 border-b border-slate-50 py-1">
                                <span className="font-mono">{new Date(h.changed_at).toLocaleString("es-CL")}</span>
                                <span className="font-medium">{h.room_type}</span>
                                <span>{h.old_rate_clp !== null ? money(h.old_rate_clp) : "—"} → {h.new_rate_clp !== null ? money(h.new_rate_clp) : "retirada"}</span>
                                <span className="text-slate-400">{h.actor}</span>
                                {h.reason && <span className="text-slate-400">({h.reason})</span>}
                            </div>
                        ))}
                    </div>
                </section>
            )}
        </div>
    );
}

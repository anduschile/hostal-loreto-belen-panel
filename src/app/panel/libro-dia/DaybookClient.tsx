"use client";

import { useState } from "react";
import { reservationStatusLabel } from "@/lib/reservations/statusLabel";
import { useRouter } from "next/navigation";
import { DaybookEntry } from "@/lib/data/daybook";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import CheckoutDocDialog, { parseDocPending, type CheckoutDocInfo } from "@/components/docs/CheckoutDocDialog";
import { formatCurrencyCLP } from "@/lib/formatters";
import { passengerBreakdown, discrepancyMessage, columnTotals, classifyDay, sameDayHolderOverlap, type DocState } from "@/lib/reservations/daybookPassengers";
import { Users, AlertTriangle, Moon, BedDouble, Clock, LogIn, LogOut, Coffee, FileText, CheckSquare, Pencil, Save, X, ExternalLink, CheckCircle } from "lucide-react";

type Props = {
    initialDate: string;
    entries: DaybookEntry[];
    docStates?: Record<number, DocState> | null;
};

export default function DaybookClient({ initialDate, entries, docStates }: Props) {
    const router = useRouter();
    const [date, setDate] = useState(initialDate);
    const [updatingMap, setUpdatingMap] = useState<Record<number, boolean>>({});

    // Invoice Number Editing State
    const [editingInvoiceId, setEditingInvoiceId] = useState<number | null>(null);
    const [tempInvoiceNum, setTempInvoiceNum] = useState("");

    const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newDate = e.target.value;
        setDate(newDate);
        router.push(`/panel/libro-dia?date=${newDate}`);
    };

    // --- ACCIONES DE ESTADO (Check-in / Check-out) ---
    // LB-EMP-02A: si el servidor responde «documentacion_pendiente», se pide revisión y observación antes de repetir el check-out.
    const [docPending, setDocPending] = useState<CheckoutDocInfo | null>(null);
    const updateStatus = async (id: number, newStatus: string, actionName: string, docReview?: { acknowledged: true; justification: string }) => {
        if (updatingMap[id]) return;

        setUpdatingMap(prev => ({ ...prev, [id]: true }));
        const toastId = toast.loading(`Procesando ${actionName}...`);

        try {
            const res = await fetch(`/api/reservations/${id}/status`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(docReview ? { status: newStatus, doc_review: docReview } : { status: newStatus })
            });

            if (!res.ok) {
                const err = await res.json();
                const pending = parseDocPending(id, res.status, err);
                if (pending) {
                    toast.dismiss(toastId);
                    setDocPending(pending);
                    return;
                }
                if (err.error === "habitacion_ocupada") {
                    throw new Error("La habitación ya tiene una reserva en esas fechas; no se puede cambiar el estado.");
                }
                throw new Error(err.error || "Error al actualizar");
            }

            toast.success(`${actionName} completado`, { id: toastId });
            const okBody = await res.json().catch(() => null);
            if (okBody?.doc_verification) toast.warning(okBody.doc_verification === "pendiente" ? "La documentación del check-out NO pudo comprobarse (fallo técnico). Quedó como «verificación pendiente» en el dashboard." : "La documentación del check-out NO pudo comprobarse ni dejarse registrada como pendiente. Avise a soporte y revise los documentos de esta reserva.", { duration: 15000 });
            router.refresh();
        } catch (e: any) {
            console.error(e);
            toast.error(e.message || "Error al actualizar", { id: toastId });
        } finally {
            setUpdatingMap(prev => ({ ...prev, [id]: false }));
        }
    };

    // --- ACCIONES DE FACTURACIÓN ---
    const handleMarkInvoiced = async (id: number) => {
        if (updatingMap[id]) return;
        /*
          // Confirmation removed for speed, user requested "puede ser sin confirmación".
          // If needed: if (!confirm("¿Marcar como facturada?")) return;
        */

        setUpdatingMap(prev => ({ ...prev, [id]: true }));
        const toastId = toast.loading("Actualizando facturación...");

        try {
            const today = new Date().toISOString().split("T")[0]; // Local simplified
            const res = await fetch(`/api/reservations/${id}/invoice`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    invoice_status: "invoiced",
                    invoice_date: today
                })
            });

            if (!res.ok) throw new Error("Error al actualizar");

            toast.success("Reserva marcada como facturada", { id: toastId });
            router.refresh();
        } catch (e: any) {
            toast.error("No se pudo actualizar", { id: toastId });
        } finally {
            setUpdatingMap(prev => ({ ...prev, [id]: false }));
        }
    };

    const startEditingInvoice = (r: DaybookEntry) => {
        setEditingInvoiceId(r.id);
        setTempInvoiceNum(r.invoice_number || "");
    };

    const cancelEditingInvoice = () => {
        setEditingInvoiceId(null);
        setTempInvoiceNum("");
    };

    const saveInvoiceNumber = async (id: number) => {
        setUpdatingMap(prev => ({ ...prev, [id]: true }));
        const toastId = toast.loading("Guardando N° Factura...");
        try {
            const res = await fetch(`/api/reservations/${id}/invoice`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    invoice_number: tempInvoiceNum
                })
            });

            if (!res.ok) throw new Error("Error API");

            toast.success("N° Factura actualizado", { id: toastId });
            setEditingInvoiceId(null);
            router.refresh();
        } catch (e) {
            toast.error("Error al guardar N°", { id: toastId });
        } finally {
            setUpdatingMap(prev => ({ ...prev, [id]: false }));
        }
    };


    // --- CLASIFICACIÓN (LB-COORD-42A) ---
    const cls = classifyDay(entries, date);
    const arrivals = cls.arrivalsPending, departures = cls.departuresPending, staying = cls.staying;
    const tArr = columnTotals(arrivals), tDep = columnTotals(departures), tStay = columnTotals(staying);
    const tArrDone = columnTotals(cls.arrivalsDone), tDepDone = columnTotals(cls.departuresDone);
    // Acumulado de llegadas del día (pendientes + ya ingresadas) y total general sin repetir reservas.
    const tArrAll = columnTotals([...cls.arrivalsPending, ...cls.arrivalsDone]);
    const tUnique = columnTotals(cls.unique);
    const overlapHolders = sameDayHolderOverlap(cls);

    const Totals = ({ t, id }: { t: ReturnType<typeof columnTotals>; id: string }) => (
        <p data-testid={id} className="text-xs text-gray-600 px-2 flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span><b>{t.reservations}</b> reserva{t.reservations === 1 ? "" : "s"}</span>
            <span className="inline-flex items-center gap-1"><BedDouble size={12} /><b>{t.rooms}</b> hab.{t.externals ? ` + ${t.externals} deriv.` : ""}</span>
            <span><b>{t.declaredPassengers}</b> pasajeros previstos ({t.adults} Ad.{t.children ? ` + ${t.children} Ni.` : ""})</span>
            <span title="Titular + acompañantes registrados por nombre">{t.registeredPeople} registrados</span>
            {t.withDiscrepancy > 0 && <span className="text-amber-700 inline-flex items-center gap-1"><AlertTriangle size={12} />{t.withDiscrepancy} con diferencia</span>}
        </p>
    );

    const formatDateShort = (isoDate: string) => {
        if (!isoDate) return "-";
        return format(parseISO(isoDate), "d 'de' MMMM", { locale: es });
    };

    const renderCard = (r: DaybookEntry, type: "arrival" | "departure" | "stay") => {
        const isUpdating = updatingMap[r.id];
        const isEditingInv = editingInvoiceId === r.id;
        const isInvoiced = r.invoice_status === "invoiced";
        const pax = passengerBreakdown(r);
        const warn = discrepancyMessage(pax);
        const doc = docStates?.[r.id];

        return (
            <div key={r.id} className="bg-white border rounded-lg p-4 shadow-sm flex flex-col gap-3 relative overflow-hidden group">
                {/* Status Stripe */}
                <div className={`absolute left-0 top-0 bottom-0 w-1 ${r.status === "checked_in" ? "bg-blue-500" :
                    r.status === "confirmed" ? "bg-green-500" : "bg-yellow-500"
                    }`} />

                {/* Header: Room & Guest */}
                <div className="pl-2">
                    <div className="flex justify-between items-start gap-2">
                        <div>
                            <span className="text-xs font-bold text-gray-500">
                                {r.room_name}
                                <span className="font-normal text-gray-400 mx-1">•</span>
                                {r.room_id ? r.id : `#${r.id}`}
                            </span>
                            <h3 className="font-bold text-gray-900 break-words text-base">
                                {r.guest_name || "Sin Huésped"}
                            </h3>
                            {/* EMPRESA & CONVENIO */}
                            {r.billing_type === 'empresa' ? (
                                <div className="mt-0.5">
                                    <p className="text-xs text-blue-700 font-bold flex items-center gap-1">
                                        Empresa: {r.company_name}
                                    </p>
                                    <p className="text-[10px] text-blue-600 bg-blue-50 border border-blue-100 px-1.5 py-0.5 rounded inline-block mt-0.5">
                                        {/* DISCOUNT */}
                                        {r.discount_type_snapshot === 'porcentaje' && `Desc: ${r.discount_value_snapshot}%`}
                                        {r.discount_type_snapshot === 'monto_fijo' && `Desc: $${r.discount_value_snapshot}`}
                                        {(!r.discount_type_snapshot || r.discount_type_snapshot === 'ninguno') && 'Sin descuento'}

                                        {/* CRÉDITO */}
                                        <span className="mx-1">•</span>
                                        {r.credit_days_snapshot && r.credit_days_snapshot > 0
                                            ? `Crédito: ${r.credit_days_snapshot} días`
                                            : 'Contado'
                                        }
                                    </p>
                                </div>
                            ) : (
                                <p className="text-xs text-gray-500 font-medium">Particular</p>
                            )}
                        </div>
                        <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border ${r.status === "confirmed" ? "bg-green-50 border-green-200 text-green-700" :
                            r.status === "checked_in" ? "bg-blue-50 border-blue-200 text-blue-700" :
                                "bg-gray-100 text-gray-600"
                            }`}>
                            {reservationStatusLabel(r.status)}
                        </span>
                    </div>
                </div>

                {/* INFO: Pax, Dates, Times */}
                <div className="pl-2 text-xs text-gray-600 space-y-1 border-t border-b py-2 border-gray-100">
                    <div className="flex items-center gap-2" data-testid="pax">
                        <Users size={14} className="text-gray-400" />
                        <span>{pax.declared} pasajero{pax.declared === 1 ? "" : "s"} ({pax.adults} Ad.{pax.children ? ` + ${pax.children} Ni.` : ""})</span>
                    </div>
                    {pax.companionNames.length > 0 && (
                        <p className="text-gray-600 break-words" data-testid="companions">
                            <span className="text-gray-400">Acompañantes: </span>{pax.companionNames.join(", ")}{pax.companionsRegistered > pax.companionNames.length ? ` (+${pax.companionsRegistered - pax.companionNames.length} sin nombre)` : ""}
                        </p>
                    )}
                    {warn && (
                        <p className="flex items-start gap-1 bg-amber-50 border border-amber-200 text-amber-800 rounded p-1.5" data-testid="pax-warning">
                            <AlertTriangle size={12} className="mt-0.5 shrink-0" /><span>{warn}</span>
                        </p>
                    )}
                    <div className="flex items-center gap-2" data-testid="nights">
                        <Moon size={14} className="text-gray-400" />
                        <span>{pax.nights} noche{pax.nights === 1 ? "" : "s"}</span>
                        <span className="ml-auto font-bold text-gray-800" data-testid="amount">{formatCurrencyCLP(r.total_price)}</span>
                    </div>
                    {/* FECHAS */}
                    <div className="grid grid-cols-2 gap-2 mt-1">
                        <div>
                            <span className="text-gray-400 block text-[10px]">Ingreso</span>
                            <span className="font-medium text-gray-700">{formatDateShort(r.check_in)}</span>
                        </div>
                        <div>
                            <span className="text-gray-400 block text-[10px]">Salida</span>
                            <span className="font-medium text-gray-700">{formatDateShort(r.check_out)}</span>
                        </div>
                    </div>

                    {type === "arrival" && r.arrival_time && (
                        <div className="flex items-center gap-2 mt-1">
                            <Clock size={14} className="text-orange-400" />
                            <span>Llegada: {r.arrival_time}</span>
                        </div>
                    )}
                    {(type === "departure" || type === "stay") && r.breakfast_time && (
                        <div className="flex items-center gap-2 mt-1">
                            <Coffee size={14} className="text-amber-600" />
                            <span>Desayuno: {r.breakfast_time}</span>
                        </div>
                    )}

                    {r.notes && (
                        <p className="bg-yellow-50 p-1.5 rounded text-yellow-800 mt-1 italic border border-yellow-100 line-clamp-2">
                            "{r.notes}"
                        </p>
                    )}
                </div>

                {/* FACTURACIÓN */}
                <div className="pl-2 pt-1">
                    <div className="flex items-center justify-between mb-2">
                        {/* BADGE */}
                        <div className={`text-[10px] font-bold px-2 py-0.5 rounded border inline-flex items-center gap-1 ${isInvoiced
                            ? "bg-green-100 text-green-700 border-green-200"
                            : "bg-gray-100 text-gray-500 border-gray-200"
                            }`}>
                            {isInvoiced ? (
                                <>
                                    <CheckSquare size={10} /> Facturada
                                </>
                            ) : (
                                "Pendiente Factura"
                            )}
                        </div>

                        {doc && (
                            <span data-testid="doc-state" className={`text-[10px] font-bold px-2 py-0.5 rounded border ${doc === "sin_pendientes" ? "bg-green-50 text-green-700 border-green-200" : "bg-amber-50 text-amber-800 border-amber-200"}`}>
                                {doc === "pendiente" ? "Documentos pendientes" : doc === "revision" ? "Documentos: revisar empresa" : "Documentos sin pendientes"}
                            </span>
                        )}

                        {/* BTN MARCAR */}
                        {!isInvoiced && (
                            <button
                                onClick={() => handleMarkInvoiced(r.id)}
                                disabled={isUpdating}
                                className="text-[10px] bg-indigo-50 text-indigo-600 hover:bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200 font-semibold transition-colors disabled:opacity-50"
                                title="Marcar como facturada ahora"
                            >
                                Marcar OK
                            </button>
                        )}
                    </div>

                    {/* N° FACTURA */}
                    <div className="flex items-center gap-2 h-7">
                        <FileText size={14} className="text-gray-400" />
                        {isEditingInv ? (
                            <div className="flex items-center gap-1 flex-1">
                                <input
                                    autoFocus
                                    type="text"
                                    className="w-full text-xs border border-blue-300 rounded px-1 py-0.5 outline-none focus:ring-1 focus:ring-blue-500"
                                    value={tempInvoiceNum}
                                    placeholder="N°..."
                                    onChange={(e) => setTempInvoiceNum(e.target.value)}
                                    title="Escriba el número de factura"
                                />
                                <button onClick={() => saveInvoiceNumber(r.id)} className="text-green-600 hover:bg-green-50 p-0.5 rounded">
                                    <Save size={14} />
                                </button>
                                <button onClick={cancelEditingInvoice} className="text-red-500 hover:bg-red-50 p-0.5 rounded">
                                    <X size={14} />
                                </button>
                            </div>
                        ) : (
                            <div
                                className="flex-1 flex items-center gap-2 cursor-pointer group/invoice rounded hover:bg-gray-50 px-1 py-0.5 -ml-1"
                                onClick={() => startEditingInvoice(r)}
                                title="Clic para editar número de factura"
                            >
                                <span className={`text-xs ${r.invoice_number ? "text-gray-700 font-medium" : "text-gray-400 italic"}`}>
                                    {r.invoice_number || "Sin N° Factura..."}
                                </span>
                                <Pencil size={10} className="text-gray-300 group-hover/invoice:text-gray-500 opacity-0 group-hover/invoice:opacity-100 transition-opacity" />
                            </div>
                        )}
                    </div>
                </div>

                {/* MAIN ACTIONS (Checkin/Checkout) */}
                <div className="pl-2 pt-2 mt-auto border-t border-gray-100">
                    {type === "arrival" && (
                        r.fulfillment_type === 'EXTERNAL' ? (
                            <button
                                onClick={() => updateStatus(r.id, "confirmed", "Confirmar Derivación")}
                                disabled={isUpdating || r.status === "confirmed"}
                                className={`w-full py-2 bg-purple-600 hover:bg-purple-700 text-white rounded text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 shadow-sm ${r.status === "confirmed" ? 'bg-green-600 hover:bg-green-600 opacity-60' : ''}`}
                            >
                                {r.status === "confirmed" ? <><CheckCircle size={16} /> Confirmado</> : <><ExternalLink size={16} /> Confirmar Derivación</>}
                            </button>
                        ) : (
                            <button
                                onClick={() => updateStatus(r.id, "checked_in", "Check-in")}
                                disabled={isUpdating}
                                className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 shadow-sm"
                            >
                                <LogIn size={16} /> Check-in
                            </button>
                        )
                    )}

                    {type === "departure" && (
                        r.fulfillment_type === 'EXTERNAL' ? (
                            <div className="text-center py-1 text-xs text-gray-400 bg-gray-50 rounded italic">
                                Derivación Finaliza
                            </div>
                        ) : (
                            <button
                                onClick={() => updateStatus(r.id, "checked_out", "Check-out")}
                                disabled={isUpdating}
                                className="w-full py-2 bg-orange-600 hover:bg-orange-700 text-white rounded text-sm font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 shadow-sm"
                            >
                                <LogOut size={16} /> Check-out
                            </button>
                        )
                    )}

                    {type === "stay" && (
                        <div className="text-center py-1 text-xs text-gray-400 bg-gray-50 rounded">
                            Hospedado
                        </div>
                    )}
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-6 pb-20">
            {/* Header */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-4 rounded-lg shadow-sm border border-gray-200">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Libro del Día</h1>
                    <p className="text-gray-500 text-sm capitalize">
                        {format(parseISO(date), "EEEE d 'de' MMMM, yyyy", { locale: es })}
                    </p>
                </div>
                <div>
                    <input
                        type="date"
                        value={date}
                        onChange={handleDateChange}
                        className="border border-gray-300 rounded-lg p-2 text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none shadow-sm"
                    />
                </div>
            </div>

            {/* Total general del día: cada reserva se cuenta una sola vez aunque aparezca en más de una columna */}
            <div data-testid="totals-unique" className="bg-white border rounded-lg p-3 text-sm text-gray-700 flex flex-wrap gap-x-4 gap-y-1">
                <span className="font-semibold">Total del día (sin repetir):</span>
                <span><b>{tUnique.reservations}</b> reservas</span>
                <span><b>{tUnique.rooms}</b> habitaciones</span>
                <span><b>{tUnique.declaredPassengers}</b> pasajeros previstos ({tUnique.adults} Ad.{tUnique.children ? ` + ${tUnique.children} Ni.` : ""})</span>
                <span>{tUnique.registeredPeople} registrados nominalmente</span>
                {overlapHolders.length > 0 && <span className="text-amber-700">{overlapHolders.length} titular(es) salen y llegan hoy en reservas distintas (posible cambio de habitación): revise que no se cuente dos veces.</span>}
            </div>

            {/* Kanban Columns */}
            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,21rem),1fr))] gap-4 lg:gap-6 items-start">

                {/* LLEGAN */}
                <div className="space-y-3">
                    <h2 className="font-bold text-gray-700 flex items-center gap-2 pb-2 border-b-2 border-green-500 bg-white p-2 rounded-t-lg shadow-sm">
                        <LogIn className="text-green-600" size={20} />
                        Llegan pendientes ({arrivals.length})
                    </h2>
                    <Totals t={tArr} id="totals-arrivals" />
                    <p data-testid="totals-day" className="text-[11px] text-gray-500 px-2">
                        Acumulado de llegadas del día: {tArrAll.reservations} reservas · {tArrAll.rooms} hab. · {tArrAll.declaredPassengers} pasajeros previstos ({cls.arrivalsDone.length} ya ingresada{cls.arrivalsDone.length === 1 ? "" : "s"}, {cls.arrivalsPending.length} pendiente{cls.arrivalsPending.length === 1 ? "" : "s"}).
                    </p>
                    <div className="space-y-3">
                        {arrivals.map(r => renderCard(r, "arrival"))}
                        {cls.arrivalsDone.length > 0 && (
                            <div data-testid="arrivals-done" className="text-xs text-gray-600 bg-gray-50 border rounded p-2">
                                <b>Ya ingresadas ({cls.arrivalsDone.length})</b> · {tArrDone.declaredPassengers} pasajeros; se ven en «Hospedados»
                                <ul className="mt-1 space-y-0.5">{cls.arrivalsDone.map(r => <li key={r.id} className="break-words">{r.room_name} · {r.guest_name}</li>)}</ul>
                            </div>
                        )}
                        {arrivals.length === 0 && <p className="text-sm text-gray-400 italic py-8 text-center bg-gray-50 rounded border border-dashed">No hay llegadas pendientes hoy.</p>}
                    </div>
                </div>

                {/* SALEN */}
                <div className="space-y-3">
                    <h2 className="font-bold text-gray-700 flex items-center gap-2 pb-2 border-b-2 border-orange-500 bg-white p-2 rounded-t-lg shadow-sm">
                        <LogOut className="text-orange-600" size={20} />
                        Salen pendientes ({departures.length})
                    </h2>
                    <Totals t={tDep} id="totals-departures" />
                    <div className="space-y-3">
                        {departures.map(r => renderCard(r, "departure"))}
                        {cls.departuresDone.length > 0 && (
                            <div data-testid="departures-done" className="text-xs text-gray-600 bg-gray-50 border rounded p-2">
                                <b>Check-out realizado ({cls.departuresDone.length})</b> · {tDepDone.declaredPassengers} pasajeros
                                <ul className="mt-1 space-y-0.5">{cls.departuresDone.map(r => <li key={r.id} className="break-words">{r.room_name} · {r.guest_name}</li>)}</ul>
                            </div>
                        )}
                        {departures.length === 0 && <p className="text-sm text-gray-400 italic py-8 text-center bg-gray-50 rounded border border-dashed">No hay salidas pendientes hoy.</p>}
                    </div>
                </div>

                {/* HOSPEDADOS */}
                <div className="space-y-3">
                    <h2 className="font-bold text-gray-700 flex items-center gap-2 pb-2 border-b-2 border-blue-500 bg-white p-2 rounded-t-lg shadow-sm">
                        <Coffee className="text-blue-600" size={20} />
                        Hospedados ({staying.length})
                    </h2>
                    <Totals t={tStay} id="totals-staying" />
                    <div className="space-y-3">
                        {staying.map(r => renderCard(r, "stay"))}
                        {staying.length === 0 && <p className="text-sm text-gray-400 italic py-8 text-center bg-gray-50 rounded border border-dashed">No hay huéspedes alojados.</p>}
                    </div>
                </div>

            </div>
            {docPending && (
                <CheckoutDocDialog
                    info={docPending}
                    busy={!!updatingMap[docPending.reservationId]}
                    onCancel={() => setDocPending(null)}
                    onConfirm={async (review) => {
                        const id = docPending.reservationId;
                        setDocPending(null);
                        await updateStatus(id, "checked_out", "Check-out", review);
                    }}
                />
            )}
        </div>
    );
}

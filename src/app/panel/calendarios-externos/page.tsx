import { requirePagePermission } from "@/lib/auth/page";
import { icalEnabled } from "@/lib/ical/config";
import IcalClient from "./IcalClient";

export const dynamic = "force-dynamic";

// LB-35 — Calendarios externos (Booking / Airbnb) por habitación: configuración y supervisión de la sincronización iCal.
export default async function CalendariosExternosPage() {
    await requirePagePermission("/panel/calendarios-externos");

    if (!icalEnabled()) {
        return (
            <div className="p-6">
                <h1 className="text-2xl font-bold mb-2">Calendarios externos (Booking y Airbnb)</h1>
                <p className="text-sm text-slate-600">La sincronización iCal no está activa en este entorno.</p>
            </div>
        );
    }
    return <IcalClient />;
}

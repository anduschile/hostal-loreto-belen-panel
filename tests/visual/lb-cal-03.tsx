// Isolated local fixture: production calendar components, no auth bypass or database access.
import { createRoot } from "react-dom/client";
import { eachDayOfInterval, endOfDay, endOfWeek, startOfDay, startOfWeek } from "date-fns";
import CalendarTimelineView from "../../src/app/panel/calendario/CalendarTimelineView";
import CalendarMonthView from "../../src/app/panel/calendario/CalendarMonthView";
import type { CalendarData, CalendarReservation } from "../../src/lib/data/calendar";

const params = new URLSearchParams(location.search);
const mode = params.get("mode") === "month" ? "month" : params.get("mode") === "day" ? "day" : "week";
const scenario = params.get("scenario") ?? "recorded";
const currentDate = new Date(2026, 11, 19, 12);
const companions = scenario === "empty" ? [] : scenario === "partial" ? [{ name: "Nombre Registrado Ficticio" }, { guest_id: 999 }] : scenario === "long" ? [
    { name: "Nombre de acompañante ficticio muy largo para verificar que se muestra íntegro y ocupa varias líneas sin recortes" },
    { name: "<script>window.INJECTED=true</script>", document: "PRIVATE-DOCUMENT" },
] : [{ name: "Persona Ficticia Dos" }, { name: "Persona Ficticia Tres" }, { name: "Acompañante Pendiente Tres Ficticio" }];
const reservation: CalendarReservation = {
    id: 10, code: "PRB-010", room_id: scenario === "external" ? 99999 : 1, guest_id: 5,
    guest_name: "Persona Ficticia Cinco", status: "confirmed", adults: 4, children: 0,
    check_in: "2026-12-19", check_out: "2026-12-22", total_price: 1000,
    companions_json: companions, fulfillment_type: scenario === "external" ? "EXTERNAL" : "INTERNAL",
    external_lodging_name: scenario === "external" ? "Alojamiento Ficticio" : null,
};
const data: CalendarData = {
    rooms: [{ id: 1, name: "Habitación Ficticia", type: "cuadruple", capacity: 4, status: "available" },
        { id: 99999, name: "Derivaciones", type: "external", capacity: 0, status: "available" }],
    reservations: [reservation],
};
const start = mode === "day" ? startOfDay(currentDate) : startOfWeek(currentDate, { weekStartsOn: 1 });
const end = mode === "day" ? endOfDay(currentDate) : endOfWeek(currentDate, { weekStartsOn: 1 });
createRoot(document.getElementById("root")!).render(
    <main className="p-4 bg-gray-50 min-h-screen">
        <h1 className="text-xl font-bold">LB-CAL-03 · Calendario · {mode}</h1>
        <p className="mb-4 text-sm text-gray-600">Fixture local de presentación · datos sintéticos · sin conexión a PANEL/Supabase</p>
        <div className="h-[580px] border rounded-lg overflow-hidden bg-white">
            {mode === "month" ? <CalendarMonthView currentDate={currentDate} rooms={data.rooms} reservations={data.reservations} onReservationClick={() => {}} onEmptyClick={() => {}} /> :
                <CalendarTimelineView data={data} days={eachDayOfInterval({ start, end })} start={start} end={end} viewMode={mode} onReservationClick={() => {}} onEmptyClick={() => {}} />}
        </div>
    </main>
);

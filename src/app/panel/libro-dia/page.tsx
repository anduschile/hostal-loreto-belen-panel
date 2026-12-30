import { requirePagePermission } from "@/lib/auth/page";
import { getDaybook } from "@/lib/data/daybook";
import DaybookClient from "./DaybookClient";
import { docControlEnabled } from "@/lib/docs/config";
import { getDocControl } from "@/lib/docs/repository";
import { hasDocIssue } from "@/lib/docs/exitControl";
import type { DocState } from "@/lib/reservations/daybookPassengers";

export const dynamic = "force-dynamic";

export const metadata = {
    title: "Libro del Día",
};

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

export default async function DaybookPage(props: {
    searchParams: SearchParams;
}) {
  await requirePagePermission("/panel/libro-dia");
    const searchParams = await props.searchParams;

    // Default date: Today in Chile (UTC-4/-3)
    // Using en-CA locale typically results in YYYY-MM-DD
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" });

    const dateParam = typeof searchParams.date === "string" ? searchParams.date : today;

    const entries = await getDaybook(dateParam);

    // Estado documental (solo lectura, mejor esfuerzo): reutiliza el control existente; si falla, la tarjeta no muestra estado.
    let docStates: Record<number, DocState> | null = null;
    if (docControlEnabled()) {
        try {
            const rows = await getDocControl(dateParam);
            const byId = new Map(rows.map((r) => [r.reservation_id, r]));
            docStates = {};
            for (const e of entries) {
                const row = byId.get(e.id);
                docStates[e.id] = row ? (row.company_review ? "revision" : hasDocIssue(row) ? "pendiente" : "sin_pendientes") : "sin_pendientes";
            }
        } catch (err) {
            console.error("Libro del Día: estado documental no disponible", err);
        }
    }

    return (
        <div className="p-2 sm:p-6">
            <DaybookClient entries={entries} initialDate={dateParam} docStates={docStates} />
        </div>
    );
}

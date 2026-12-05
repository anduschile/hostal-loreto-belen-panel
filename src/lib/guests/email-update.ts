// SEG-04 (32C): actualización del correo del huésped desde el formulario de reservas.
// Criterio de validación idéntico al del backend (guestUpdateSchema) y comprobación explícita de la respuesta,
// para que un rechazo del servidor nunca pase inadvertido (el voucher se envía al correo PERSISTIDO).
import { guestUpdateSchema } from "@/lib/validators/guests";

export type EmailUpdateResult = { ok: true; changed: boolean } | { ok: false; error: string };

const norm = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();

export async function updateGuestEmailIfChanged(
    guestId: number,
    newEmail: string,
    currentEmail: string | null | undefined,
    knownGuest: boolean,
    fetchFn: typeof fetch = fetch
): Promise<EmailUpdateResult> {
    const email = (newEmail ?? "").trim();
    if (!email) return { ok: true, changed: false }; // correo opcional: sin correo no hay nada que actualizar
    if (knownGuest && norm(currentEmail) === norm(email)) return { ok: true, changed: false };

    const parsed = guestUpdateSchema.safeParse({ id: guestId, email });
    if (!parsed.success) return { ok: false, error: "El correo del huésped no es válido. Corrígelo antes de guardar." };

    let res: Response;
    try {
        res = await fetchFn("/api/guests", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: guestId, email }),
        });
    } catch {
        return { ok: false, error: "No se pudo actualizar el correo del huésped (sin conexión). La reserva no se guardó." };
    }
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json || json.ok !== true) {
        const reason = json?.error ? `: ${json.error}` : "";
        return { ok: false, error: `No se pudo actualizar el correo del huésped${reason}. La reserva no se guardó.` };
    }
    return { ok: true, changed: true };
}

// Utilidades HTTP comunes de las rutas del control documental.
import { NextResponse } from "next/server";
import { DocError } from "./repository";
import { docControlEnabled } from "./config";

export const parseId = (raw: string): number | null => {
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
};
export const notAvailable = () => NextResponse.json({ ok: false, error: "El control documental no está activo." }, { status: 404 });
export const featureOff = () => !docControlEnabled();

export function fail(e: unknown) {
    if (e instanceof DocError) return NextResponse.json({ ok: false, error: e.message, code: e.code }, { status: e.status });
    console.error("[docs] error inesperado:", (e as Error)?.message);
    return NextResponse.json({ ok: false, error: "Error interno" }, { status: 500 });
}
export async function readJson(req: Request): Promise<unknown | undefined> {
    try { return await req.json(); } catch { return undefined; }
}

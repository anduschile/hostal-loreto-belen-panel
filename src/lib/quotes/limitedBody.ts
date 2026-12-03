// Lectura de un cuerpo de petición con un LÍMITE EFECTIVO de bytes. El encabezado Content-Length lo declara el cliente (puede faltar,
// mentir o no existir con «chunked»): solo sirve para rechazar pronto. El límite real se aplica contando los bytes que llegan, y la
// lectura se cancela en cuanto se supera. Devuelve null si el cuerpo excede `max`.
export async function readBodyLimited(req: Request, max: number): Promise<Uint8Array | null> {
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > max) return null; // rechazo temprano (no es la defensa: solo evita leer)
    if (!req.body) return new Uint8Array(0);
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > max) { await reader.cancel().catch(() => undefined); return null; }
        chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
}

/** Campos de un formulario (urlencoded o multipart) ya acotado en tamaño. Devuelve null si el tipo no es de formulario o no se puede leer. */
export async function parseFormLimited(req: Request, max: number): Promise<{ tooLarge: true } | { tooLarge: false; form: FormData | null }> {
    const type = (req.headers.get("content-type") ?? "").toLowerCase();
    const isForm = type.startsWith("application/x-www-form-urlencoded") || type.startsWith("multipart/form-data");
    const bytes = await readBodyLimited(req, max);
    if (bytes === null) return { tooLarge: true };
    if (!isForm) return { tooLarge: false, form: null };
    const form = await new Response(bytes as BodyInit, { headers: { "content-type": req.headers.get("content-type")! } }).formData().catch(() => null);
    return { tooLarge: false, form };
}

// LB-35 — Descarga SEGURA de calendarios externos (anti-SSRF). La URL de importación la escribe un administrador, pero se trata
// como no confiable: solo https, solo los dominios del canal (booking.com / airbnb.*), sin credenciales ni puertos raros, sin IP literal,
// con la dirección RESUELTA verificada en el momento de conectar (resistente a DNS rebinding), redirecciones revalidadas una a una,
// tiempo y tamaño acotados. Los mensajes de error NUNCA incluyen la URL (lleva el token privado del canal).
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import type { IncomingMessage } from "node:http";
import { LIMITS, type IcalChannel } from "./config";

export type FetchKind = "url" | "blocked" | "timeout" | "network" | "http" | "size" | "redirect" | "encoding";
export class IcalFetchError extends Error {
    constructor(message: string, readonly kind: FetchKind) {
        super(message);
        this.name = "IcalFetchError";
    }
}

// ---------- dominios permitidos por canal ----------
const HOST_RULES: Record<IcalChannel, RegExp> = {
    // ical.booking.com, admin.booking.com, www.booking.com… (el punto antes de «booking» evita «evilbooking.com»)
    booking: /^(?:[a-z0-9-]+\.)*booking\.com$/,
    // www.airbnb.com, airbnb.cl, www.airbnb.com.ar, airbnb.co.uk…
    airbnb: /^(?:[a-z0-9-]+\.)*airbnb\.(?:[a-z]{2,3}|com?\.[a-z]{2})$/,
};

export type UrlOptions = { allowHost?: (hostname: string) => boolean };

/** Valida una URL de importación. Devuelve la URL normalizada o lanza IcalFetchError('url') con un mensaje seguro. */
export function validateImportUrl(raw: unknown, channel: IcalChannel, opts: UrlOptions = {}): URL {
    const bad = (m: string) => new IcalFetchError(m, "url");
    if (typeof raw !== "string" || raw.trim() === "") throw bad("La URL está vacía");
    const s = raw.trim();
    if (s.length > LIMITS.maxUrlLength) throw bad("La URL es demasiado larga");
    let u: URL;
    try { u = new URL(s); } catch { throw bad("La URL no es válida"); }
    if (u.protocol !== "https:") throw bad("La URL debe usar https");
    if (u.username || u.password) throw bad("La URL no puede incluir usuario ni contraseña");
    if (u.port && u.port !== "443") throw bad("La URL no puede usar un puerto distinto de 443");
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || net.isIP(host) !== 0) throw bad("La URL no puede usar una dirección IP");
    const allowed = opts.allowHost ? opts.allowHost(host) : HOST_RULES[channel].test(host);
    if (!allowed) throw bad(channel === "booking" ? "La URL debe ser de booking.com" : "La URL debe ser de airbnb");
    return u;
}

// ---------- direcciones ----------
function parseIPv4(ip: string): number[] | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m) return null;
    const o = m.slice(1).map(Number);
    return o.every((n) => n <= 255) ? o : null;
}
function isPrivateV4(o: number[]): boolean {
    const [a, b, c] = o;
    return (
        a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) || // CGNAT
        (a === 169 && b === 254) || // link-local / metadatos de nube
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 0 && (c === 0 || c === 2)) ||
        (a === 192 && b === 168) ||
        (a === 198 && (b === 18 || b === 19)) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)
    );
}
function parseIPv6(input: string): number[] | null {
    let s = input.toLowerCase();
    const zone = s.indexOf("%");
    if (zone >= 0) s = s.slice(0, zone);
    let tail: number[] | null = null;
    const lastColon = s.lastIndexOf(":");
    const last = s.slice(lastColon + 1);
    if (last.includes(".")) {
        const v4 = parseIPv4(last);
        if (!v4) return null;
        tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
        s = s.slice(0, lastColon + 1) + "0:0";
    }
    const halves = s.split("::");
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(":") : [];
    const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    const total = head.length + rest.length;
    if (halves.length === 1 ? total !== 8 : total > 7) return null;
    const groups = [...head, ...Array(8 - total).fill("0"), ...rest];
    if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
    const out = groups.map((g) => parseInt(g, 16));
    if (tail) { out[6] = tail[0]; out[7] = tail[1]; }
    return out;
}
const v4Of = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];

/** true solo si la dirección es unicast global: nunca loopback, privada, link-local, multicast, reservada ni de transición con v4 privada. */
export function isPublicAddress(ip: string): boolean {
    const kind = net.isIP(ip);
    if (kind === 4) { const o = parseIPv4(ip); return !!o && !isPrivateV4(o); }
    if (kind !== 6) return false;
    const g = parseIPv6(ip);
    if (!g) return false;
    if (g.every((x) => x === 0)) return false; // ::
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return !isPrivateV4(v4Of(g[6], g[7])); // ::ffff:a.b.c.d
    if (g.slice(0, 6).every((x) => x === 0)) return false; // ::1, ::a.b.c.d (compatible, obsoleta)
    if (g[0] === 0x64 && g[1] === 0xff9b) return false; // NAT64
    if ((g[0] & 0xe000) !== 0x2000) return false; // solo 2000::/3 es unicast global
    if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false; // documentación / Teredo
    if (g[0] === 0x2002) return !isPrivateV4(v4Of(g[1], g[2])); // 6to4
    return true;
}

// ---------- resolución verificada en el momento de conectar ----------
type Resolver = (hostname: string, options: dns.LookupAllOptions, cb: (err: NodeJS.ErrnoException | null, addrs: dns.LookupAddress[]) => void) => void;

/** `lookup` para https.request: resuelve y RECHAZA si alguna dirección no es pública. La conexión usa justo esas direcciones. */
export function makeGuardedLookup(resolver: Resolver = dns.lookup as unknown as Resolver) {
    return (hostname: string, options: unknown, callback?: unknown) => {
        const cb = (typeof options === "function" ? options : callback) as (...a: unknown[]) => void;
        const opts = (typeof options === "function" ? {} : options ?? {}) as { all?: boolean };
        resolver(hostname, { all: true, verbatim: true } as dns.LookupAllOptions, (err, addrs) => {
            if (err) return cb(err);
            if (!addrs || addrs.length === 0 || addrs.some((a) => !isPublicAddress(a.address))) {
                return cb(new IcalFetchError("Destino no permitido", "blocked"));
            }
            if (opts.all) return cb(null, addrs);
            return cb(null, addrs[0].address, addrs[0].family);
        });
    };
}

// ---------- descarga ----------
export type Deps = {
    request?: typeof https.request;
    lookup?: ReturnType<typeof makeGuardedLookup>;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    allowHost?: (hostname: string) => boolean;
};

type Hop = { status: number; location: string | null; body: string };

function once(u: URL, d: Required<Pick<Deps, "request" | "lookup" | "timeoutMs" | "maxBytes">>): Promise<Hop> {
    return new Promise<Hop>((resolve, reject) => {
        let settled = false;
        const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
        const req = d.request(
            {
                protocol: "https:",
                hostname: u.hostname,
                port: 443,
                path: u.pathname + u.search,
                method: "GET",
                servername: u.hostname,
                lookup: d.lookup as unknown as https.RequestOptions["lookup"],
                headers: { "User-Agent": "HostalLoretoBelen-iCalSync/1.0", Accept: "text/calendar, text/plain;q=0.9, */*;q=0.1", "Accept-Encoding": "identity" },
            },
            (res: IncomingMessage) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400) {
                    const loc = res.headers.location ?? null;
                    res.resume();
                    return done(() => resolve({ status, location: Array.isArray(loc) ? loc[0] : loc, body: "" }));
                }
                const enc = String(res.headers["content-encoding"] ?? "identity").toLowerCase();
                if (enc !== "identity" && enc !== "") { res.resume(); req.destroy(); return done(() => reject(new IcalFetchError("Codificación de respuesta no soportada", "encoding"))); }
                const len = Number(res.headers["content-length"] ?? 0);
                if (len > d.maxBytes) { res.resume(); req.destroy(); return done(() => reject(new IcalFetchError("La respuesta es demasiado grande", "size"))); }
                const chunks: Buffer[] = [];
                let bytes = 0;
                res.on("data", (c: Buffer) => {
                    bytes += c.length;
                    if (bytes > d.maxBytes) { req.destroy(); return done(() => reject(new IcalFetchError("La respuesta es demasiado grande", "size"))); }
                    chunks.push(c);
                });
                res.on("end", () => done(() => resolve({ status, location: null, body: Buffer.concat(chunks).toString("utf8") })));
                res.on("error", () => done(() => reject(new IcalFetchError("Error de red al leer la respuesta", "network"))));
            }
        );
        const timer = setTimeout(() => { req.destroy(); done(() => reject(new IcalFetchError("Tiempo de espera agotado", "timeout"))); }, d.timeoutMs);
        req.on("error", (e: unknown) => {
            if (e instanceof IcalFetchError) return done(() => reject(e));
            const code = typeof (e as { code?: unknown })?.code === "string" && /^[A-Z0-9_]+$/.test((e as { code: string }).code) ? ` (${(e as { code: string }).code})` : "";
            done(() => reject(new IcalFetchError(`Error de red${code}`, "network")));
        });
        req.end();
    });
}

/** Descarga el texto de un calendario. Lanza IcalFetchError con mensajes que nunca contienen la URL. */
export async function fetchIcs(rawUrl: string, channel: IcalChannel, deps: Deps = {}): Promise<string> {
    const d = {
        request: deps.request ?? https.request,
        lookup: deps.lookup ?? makeGuardedLookup(),
        timeoutMs: deps.timeoutMs ?? LIMITS.timeoutMs,
        maxBytes: deps.maxBytes ?? LIMITS.maxBytes,
    };
    const maxRedirects = deps.maxRedirects ?? LIMITS.maxRedirects;
    let current: string = rawUrl;
    for (let hop = 0; hop <= maxRedirects; hop++) {
        const u = validateImportUrl(current, channel, { allowHost: deps.allowHost }); // cada salto se revalida (dominio, https, sin IP)
        const r = await once(u, d);
        if (r.status >= 300 && r.status < 400) {
            if (!r.location) throw new IcalFetchError("Redirección sin destino", "redirect");
            let next: URL;
            try { next = new URL(r.location, u); } catch { throw new IcalFetchError("Redirección inválida", "redirect"); }
            current = next.toString();
            continue;
        }
        if (r.status !== 200) throw new IcalFetchError(`El canal respondió HTTP ${r.status}`, "http");
        return r.body;
    }
    throw new IcalFetchError("Demasiadas redirecciones", "redirect");
}

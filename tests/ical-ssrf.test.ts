// LB-35 — descarga segura (anti-SSRF). Sin red real: https.request y DNS simulados. URL y tokens FICTICIOS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fetchIcs, IcalFetchError, isPublicAddress, makeGuardedLookup, validateImportUrl } from "../src/lib/ical/ssrf";

const SECRET = "token-privado-ficticio-9f8e7d";
const BK = `https://ical.booking.com/v1/export?t=${SECRET}`;
const AB = `https://www.airbnb.com/calendar/ical/12345.ics?s=${SECRET}`;
const ICS = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";

test("URL válidas por canal", () => {
    for (const u of [BK, "https://admin.booking.com/hotel/hoteladmin/ical.html?t=x", "https://booking.com/x"]) assert.doesNotThrow(() => validateImportUrl(u, "booking"), u);
    for (const u of [AB, "https://airbnb.cl/calendar/ical/1.ics", "https://www.airbnb.com.ar/calendar/ical/1.ics", "https://www.airbnb.co.uk/calendar/ical/1.ics", "https://es.airbnb.com/x"]) assert.doesNotThrow(() => validateImportUrl(u, "airbnb"), u);
});

test("URL rechazadas: esquema, credenciales, puerto, IP, dominios parecidos y canal equivocado", () => {
    const bad: [string, "booking" | "airbnb"][] = [
        ["http://ical.booking.com/x", "booking"], ["ftp://ical.booking.com/x", "booking"], ["file:///etc/passwd", "booking"], ["javascript:alert(1)", "booking"],
        ["https://user:pass@ical.booking.com/x", "booking"], ["https://ical.booking.com:8443/x", "booking"], ["https://ical.booking.com:22/x", "booking"],
        ["https://127.0.0.1/x", "booking"], ["https://169.254.169.254/latest/meta-data/", "booking"], ["https://[::1]/x", "booking"], ["https://[::ffff:127.0.0.1]/x", "booking"],
        ["https://localhost/x", "booking"], ["https://booking.com.evil.com/x", "booking"], ["https://evilbooking.com/x", "booking"], ["https://ical-booking.com/x", "booking"],
        ["https://booking.com@evil.com/x", "booking"], ["https://evil.com/?u=https://ical.booking.com", "booking"], ["https://booking.com./x", "booking"],
        ["https://www.airbnb.evil.com/x", "airbnb"], ["https://notairbnb.com/x", "airbnb"], ["https://airbnb.com.evil.io/x", "airbnb"],
        [AB, "booking"], [BK, "airbnb"], ["", "booking"], ["   ", "airbnb"], ["no es una url", "booking"], ["https://", "booking"],
        ["https://ical.booking.com/" + "a".repeat(2100), "booking"],
    ];
    for (const [u, c] of bad) assert.throws(() => validateImportUrl(u, c), IcalFetchError, `${c}: ${u.slice(0, 50)}`);
    assert.throws(() => validateImportUrl(null, "booking"), IcalFetchError);
    assert.throws(() => validateImportUrl(undefined, "booking"), IcalFetchError);
    assert.throws(() => validateImportUrl(42, "booking"), IcalFetchError);
});

test("los mensajes de validación nunca incluyen la URL ni su token", () => {
    for (const u of [`http://ical.booking.com/x?t=${SECRET}`, `https://evil.com/?t=${SECRET}`, `https://u:p@ical.booking.com/?t=${SECRET}`, `https://127.0.0.1/?t=${SECRET}`]) {
        try { validateImportUrl(u, "booking"); assert.fail("debía fallar"); }
        catch (e) { assert.ok(!String((e as Error).message).includes(SECRET)); assert.ok(!/evil|127\.0/.test((e as Error).message)); }
    }
});

test("isPublicAddress: IPv4 privadas, loopback, link-local, CGNAT, reservadas y multicast se rechazan", () => {
    for (const ip of ["0.0.0.0", "10.0.0.1", "10.255.255.255", "127.0.0.1", "127.1.2.3", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "100.127.255.255", "192.0.0.1", "192.0.2.5", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.9", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255"])
        assert.equal(isPublicAddress(ip), false, ip);
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "193.0.0.1", "52.84.1.1", "104.16.0.1"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("isPublicAddress: IPv6 loopback, ULA, link-local, mapeadas, NAT64, documentación y no válidas", () => {
    for (const ip of ["::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::808:808", "2001:db8::1", "2001::1", "2002:7f00:1::", "2002:a00:1::", "0:0:0:0:0:ffff:192.168.0.1", "3fff::1x", "1::1", "abcd"])
        assert.equal(isPublicAddress(ip), false, ip);
    for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8", "2002:808:808::1"]) assert.equal(isPublicAddress(ip), true, ip);
});

test("resolución verificada al conectar: si CUALQUIER dirección es privada se rechaza (DNS rebinding / registros mixtos)", async () => {
    const mk = (addrs: { address: string; family: number }[]) => makeGuardedLookup(((_h: string, _o: unknown, cb: (e: null, a: typeof addrs) => void) => cb(null, addrs)) as never);
    const call = (lk: ReturnType<typeof makeGuardedLookup>, all: boolean) => new Promise<{ err: unknown; addr?: unknown }>((res) => (lk as (h: string, o: unknown, cb: (...a: unknown[]) => void) => void)("ical.booking.com", { all }, (err, addr) => res({ err, addr })));
    const good = await call(mk([{ address: "93.184.216.34", family: 4 }]), false);
    assert.equal(good.err, null);
    assert.equal(good.addr, "93.184.216.34");
    const all = await call(mk([{ address: "93.184.216.34", family: 4 }, { address: "2606:4700::1111", family: 6 }]), true);
    assert.equal(all.err, null);
    assert.equal((all.addr as unknown[]).length, 2);
    for (const bad of [[{ address: "127.0.0.1", family: 4 }], [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }], [{ address: "::1", family: 6 }], [{ address: "169.254.169.254", family: 4 }], []]) {
        const r = await call(mk(bad), false);
        assert.ok(r.err instanceof IcalFetchError && (r.err as IcalFetchError).kind === "blocked", JSON.stringify(bad));
    }
    // la forma (hostname, callback) sin opciones también está cubierta
    const lk = makeGuardedLookup(((_h: string, _o: unknown, cb: (e: null, a: unknown[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as never);
    const r2 = await new Promise<unknown>((res) => (lk as unknown as (h: string, cb: (e: unknown) => void) => void)("x.booking.com", (e) => res(e)));
    assert.ok(r2 instanceof IcalFetchError);
});

// ---------- https.request simulado ----------
type Step = { status?: number; headers?: Record<string, string>; chunks?: (string | Buffer)[]; error?: Error & { code?: string }; hang?: boolean };
function fake(steps: Step[], seen: Record<string, unknown>[] = []) {
    let i = 0;
    const request = ((opts: Record<string, unknown>, cb: (res: unknown) => void) => {
        seen.push(opts);
        const step = steps[Math.min(i++, steps.length - 1)];
        const req: EventEmitter & { end: () => void; destroy: (e?: Error) => void; destroyed?: boolean } = Object.assign(new EventEmitter(), {
            destroyed: false,
            destroy(e?: Error) { req.destroyed = true; if (e) setImmediate(() => req.emit("error", e)); },
            end() {
                if (step.hang) return;
                setImmediate(() => {
                    if (req.destroyed) return;
                    if (step.error) return req.emit("error", step.error);
                    const res: EventEmitter & { statusCode: number; headers: Record<string, string>; resume: () => void } = Object.assign(new EventEmitter(), { statusCode: step.status ?? 200, headers: step.headers ?? {}, resume() {} });
                    cb(res);
                    setImmediate(async () => { for (const c of step.chunks ?? []) { if (req.destroyed) return; res.emit("data", Buffer.isBuffer(c) ? c : Buffer.from(c)); await new Promise((r) => setImmediate(r)); } if (!req.destroyed) res.emit("end"); });
                });
            },
        });
        return req;
    }) as never;
    return request;
}
const rejects = async (p: Promise<unknown>, re: RegExp, kind?: string) => {
    try { await p; assert.fail("debía fallar"); }
    catch (e) { assert.ok(e instanceof IcalFetchError, String(e)); assert.match((e as Error).message, re); if (kind) assert.equal((e as IcalFetchError).kind, kind); assert.ok(!String((e as Error).message).includes(SECRET), "el mensaje contiene el token"); }
};

test("descarga correcta: https, puerto 443, ruta y consulta, sin credenciales ni cookies", async () => {
    const seen: Record<string, unknown>[] = [];
    const text = await fetchIcs(BK, "booking", { request: fake([{ chunks: [ICS.slice(0, 10), ICS.slice(10)] }], seen) });
    assert.equal(text, ICS);
    const o = seen[0];
    assert.equal(o.protocol, "https:");
    assert.equal(o.hostname, "ical.booking.com");
    assert.equal(o.port, 443);
    assert.equal(o.path, `/v1/export?t=${SECRET}`);
    assert.equal(o.method, "GET");
    assert.equal(typeof o.lookup, "function", "la conexión pasa por el lookup verificado");
    const h = o.headers as Record<string, string>;
    assert.ok(!("Authorization" in h) && !("Cookie" in h));
    assert.equal(h["Accept-Encoding"], "identity");
});

test("redirecciones: se siguen solo dentro del dominio permitido y cada salto se revalida", async () => {
    const seen: Record<string, unknown>[] = [];
    const ok = await fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "/v2/export?t=nuevo" } }, { chunks: [ICS] }], seen) });
    assert.equal(ok, ICS);
    assert.equal((seen[1].path as string), "/v2/export?t=nuevo");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "https://evil.example.com/steal" } }]) }), /debe ser de booking\.com/, "url");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 301, headers: { location: "http://ical.booking.com/x" } }]) }), /https/, "url");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "https://169.254.169.254/latest/meta-data/" } }]) }), /IP|booking/, "url");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "https://127.0.0.1:443/" } }]) }), /IP/, "url");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "https://user@ical.booking.com/x" } }]) }), /usuario/, "url");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: {} }]) }), /sin destino/, "redirect");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 302, headers: { location: "/loop" } }]) }), /Demasiadas redirecciones/, "redirect");
});

test("respuestas no 200, demasiado grandes, mal codificadas o con tiempo agotado", async () => {
    for (const status of [403, 404, 410, 429, 500, 503]) await rejects(fetchIcs(BK, "booking", { request: fake([{ status }]) }), new RegExp(`HTTP ${status}`), "http");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 200, headers: { "content-length": String(50 * 1024 * 1024) }, chunks: [ICS] }]) }), /demasiado grande/, "size");
    await rejects(fetchIcs(BK, "booking", { maxBytes: 100, request: fake([{ chunks: ["x".repeat(60), "x".repeat(60), "x".repeat(60)] }]) }), /demasiado grande/, "size");
    await rejects(fetchIcs(BK, "booking", { request: fake([{ status: 200, headers: { "content-encoding": "gzip" }, chunks: [ICS] }]) }), /Codificación/, "encoding");
    await rejects(fetchIcs(BK, "booking", { timeoutMs: 40, request: fake([{ hang: true }]) }), /Tiempo de espera/, "timeout");
});

test("errores de red: mensaje genérico con el código, sin URL, sin host ni detalles internos", async () => {
    const e = Object.assign(new Error(`getaddrinfo ENOTFOUND ical.booking.com /v1/export?t=${SECRET}`), { code: "ENOTFOUND" });
    await rejects(fetchIcs(BK, "booking", { request: fake([{ error: e }]) }), /^Error de red \(ENOTFOUND\)$/, "network");
    const e2 = new Error(`algo raro con ${SECRET}`);
    await rejects(fetchIcs(BK, "booking", { request: fake([{ error: e2 }]) }), /^Error de red$/, "network");
    // un lookup bloqueado sale como «blocked»
    await rejects(fetchIcs(BK, "booking", { request: fake([{ error: new IcalFetchError("Destino no permitido", "blocked") }]) }), /Destino no permitido/, "blocked");
});

test("la URL se valida ANTES de cualquier conexión (no se llama a request con un destino inválido)", async () => {
    let calls = 0;
    const request = (() => { calls++; throw new Error("no debía conectar"); }) as never;
    for (const u of ["http://ical.booking.com/x", "https://127.0.0.1/x", "https://evil.com/x", "https://localhost/x"]) await assert.rejects(fetchIcs(u, "booking", { request }), IcalFetchError);
    assert.equal(calls, 0);
});

test("DNS rebinding extremo a extremo: el dominio permitido que resuelve a una IP privada es rechazado por el lookup real de la conexión", async () => {
    const rebinding = makeGuardedLookup(((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "10.1.2.3", family: 4 }])) as never);
    // request simulado que, como https.request, invoca el `lookup` recibido antes de «conectar»
    const request = ((opts: { lookup: (h: string, o: unknown, cb: (...a: unknown[]) => void) => void; hostname: string }, _cb: unknown) => {
        const req: EventEmitter & { end: () => void; destroy: () => void } = Object.assign(new EventEmitter(), { destroy() {}, end() { opts.lookup(opts.hostname, {}, (err: unknown) => { if (err) setImmediate(() => req.emit("error", err)); }); } });
        return req;
    }) as never;
    await rejects(fetchIcs(BK, "booking", { request, lookup: rebinding }), /Destino no permitido/, "blocked");
});

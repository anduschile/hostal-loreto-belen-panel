import { test } from "node:test";
import assert from "node:assert/strict";
import { POST, OPTIONS } from "../src/app/api/public/reservation-requests/route";

test("puente: cierre incondicional sin leer cuerpo ni red, con cualquier configuración", async () => {
    const saved = process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("Red prohibida"); };
    try {
        for (const value of [undefined, "", "false", "true", "TRUE", " true"]) {
            if (value === undefined) delete process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
            else process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = value;
            for (const origin of [null, "https://loretobelen.cl", "https://otro.invalid"]) {
                const req = new Request("http://localhost/api/public/reservation-requests", {
                    method: "POST", headers: origin ? { origin, authorization: "Bearer ficticio" } : {}, body: "json inválido",
                });
                req.text = async () => { throw new Error("Cuerpo prohibido"); };
                const res = await POST(req);
                assert.equal(res.status, 503);
                assert.deepEqual(await res.json(), { error: "servicio_deshabilitado" });
                assert.equal(res.headers.get("cache-control"), "no-store");
                assert.equal(res.headers.get("access-control-allow-origin"), origin === "https://loretobelen.cl" ? origin : null);
            }
        }
        assert.equal((await OPTIONS(new Request("http://localhost", { headers: { origin: "https://loretobelen.cl" } }))).status, 204);
    } finally {
        globalThis.fetch = originalFetch;
        if (saved === undefined) delete process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED;
        else process.env.PUBLIC_API_RESERVATION_REQUESTS_ENABLED = saved;
    }
});

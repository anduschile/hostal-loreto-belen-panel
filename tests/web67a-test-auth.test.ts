// WEB-67A Fase 5B/5C — autorización temporal de pruebas automatizadas de backend en testing.
// Independiente del interruptor comercial PUBLIC_API_RESERVATION_REQUESTS_ENABLED (que sigue
// cerrado por defecto y nunca se toca aquí). Datos ficticios, sin red, sin Supabase real.
//
// Fase 5C: corrige un problema real detectado antes de publicar — un deployment Preview de
// Vercel compila con NODE_ENV=production (modo de build de Next.js, no indicador de entorno),
// así que usar NODE_ENV=="production" como señal de "no autorizar" habría bloqueado también el
// Preview legítimo de testing. Ahora el entorno remoto se exige por lista de permitidos
// (VERCEL_ENV==="preview" exactamente), nunca por NODE_ENV.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

const env = process.env as Record<string, string | undefined>;
const ENV_KEYS = ["NODE_ENV", "VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "NEXT_PUBLIC_SUPABASE_URL", "LB_WEB67A_TEST_AUTH_TOKEN"] as const;
const saved: Record<string, string | undefined> = {};

const TESTING_URL = "https://fswcpfscdanufxqlubut.supabase.co";
const PROD_URL = "https://uwvwxrjmbmpxvmjfltvr.supabase.co";
const SECRET = "secreto-de-prueba-largo-y-aleatorio-123";
const TESTING_BRANCH = "panel-testing-webintegracion";

function headersWith(value: string | null): Headers {
    const h = new Headers();
    if (value !== null) h.set("x-lb-test-auth", value);
    return h;
}

beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = env[k];
    // Entorno base "válido": exactamente como un deployment Preview real de Vercel para esta
    // rama (incluido NODE_ENV=production, que Next.js siempre pone en un build de Preview: la
    // guarda no debe depender de esa variable).
    env.NODE_ENV = "production";
    env.VERCEL_ENV = "preview";
    env.VERCEL_GIT_COMMIT_REF = TESTING_BRANCH;
    env.NEXT_PUBLIC_SUPABASE_URL = TESTING_URL;
    env.LB_WEB67A_TEST_AUTH_TOKEN = SECRET;
});

afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete env[k];
        else env[k] = saved[k];
    }
});

const load = async () => import(new URL("../src/lib/public-api/testAuth.ts", import.meta.url).href);

test("configuración válida de un Preview real (NODE_ENV=production, VERCEL_ENV=preview, rama correcta): autorizado", async () => {
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, true);
});

test("sin VERCEL_GIT_COMMIT_REF disponible (no confiable en este runtime): autorizado igual, esa capa simplemente no se aplica", async () => {
    delete env.VERCEL_GIT_COMMIT_REF;
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, true);
});

test("secreto ausente (encabezado no enviado): no autorizado, falla cerrado", async () => {
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(null));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "configuracion_incompleta");
});

test("secreto incorrecto: no autorizado", async () => {
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith("valor-incorrecto"));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "secreto_incorrecto");
});

test("secreto correcto pero de longitud distinta al configurado: no autorizado (sin lanzar por longitud distinta)", async () => {
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET.slice(0, 5)));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "secreto_incorrecto");
});

test("configuración incompleta: variable de entorno del secreto ausente", async () => {
    delete env.LB_WEB67A_TEST_AUTH_TOKEN;
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "configuracion_incompleta");
});

test("configuración incompleta: variable de entorno del secreto vacía", async () => {
    env.LB_WEB67A_TEST_AUTH_TOKEN = "";
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "configuracion_incompleta");
});

test("intento de uso en producción (VERCEL_ENV=production): bloquea aunque NODE_ENV y todo lo demás estén como en un Preview válido", async () => {
    env.VERCEL_ENV = "production";
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "entorno_no_preview");
});

test("VERCEL_ENV=development: no autorizado (no es el entorno remoto esperado)", async () => {
    env.VERCEL_ENV = "development";
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "entorno_no_preview");
});

test("VERCEL_ENV ausente (ejecución puramente local, fuera de Vercel): no autorizado — este mecanismo es exclusivo del entorno remoto de testing", async () => {
    delete env.VERCEL_ENV;
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "entorno_no_preview");
});

test("NODE_ENV ya NO es un indicador: aunque sea \"development\" o esté ausente, con VERCEL_ENV=preview correcto sigue autorizado", async () => {
    const { checkTestAutomationAuthorization } = await load();
    for (const nodeEnv of ["development", "test", undefined]) {
        if (nodeEnv === undefined) delete env.NODE_ENV;
        else env.NODE_ENV = nodeEnv;
        const r = checkTestAutomationAuthorization(headersWith(SECRET));
        assert.equal(r.authorized, true, `NODE_ENV=${JSON.stringify(nodeEnv)}`);
    }
});

test("rama de Git distinta a la autorizada (cuando SÍ está disponible): no autorizado", async () => {
    env.VERCEL_GIT_COMMIT_REF = "otra-rama-cualquiera";
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "rama_no_autorizada");
});

test("destino de Supabase incorrecto (apunta al proyecto de producción): no autorizado aunque el secreto sea correcto", async () => {
    env.NEXT_PUBLIC_SUPABASE_URL = PROD_URL;
    const { checkTestAutomationAuthorization } = await load();
    const r = checkTestAutomationAuthorization(headersWith(SECRET));
    assert.equal(r.authorized, false);
    assert.equal((r as any).reason, "destino_supabase_no_testing");
});

test("destino de Supabase ausente o malformado: no autorizado (ambigüedad = cerrado)", async () => {
    const { checkTestAutomationAuthorization } = await load();
    for (const bad of [undefined, "", "no-es-una-url", "ftp://raro"]) {
        if (bad === undefined) delete env.NEXT_PUBLIC_SUPABASE_URL;
        else env.NEXT_PUBLIC_SUPABASE_URL = bad;
        const r = checkTestAutomationAuthorization(headersWith(SECRET));
        assert.equal(r.authorized, false, `url=${JSON.stringify(bad)}`);
    }
});

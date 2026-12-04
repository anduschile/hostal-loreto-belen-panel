// LB-EMP — Crea 3 cuentas FICTICIAS de Auth (superadmin, recepción, housekeeping) en el entorno de PRUEBAS.
// Uso (PowerShell):  $env:TEST_SUPABASE_URL='http://127.0.0.1:54321'; $env:TEST_SERVICE_ROLE_KEY='<clave service_role del ENTORNO DE PRUEBAS>'; $env:TEST_PASSWORD='<contraseña de prueba>'; node crear_usuarios_ficticios.mjs
// Nunca use las claves de producción. Rechaza los proyectos reales conocidos.
import { createClient } from "@supabase/supabase-js";
const url = process.env.TEST_SUPABASE_URL, key = process.env.TEST_SERVICE_ROLE_KEY, pass = process.env.TEST_PASSWORD;
if (!url || !key || !pass) { console.error("Faltan TEST_SUPABASE_URL, TEST_SERVICE_ROLE_KEY o TEST_PASSWORD."); process.exit(1); }
if (/khryuvmashcqwsuhhsdd|ntaobqzmlkfnsskidhth/.test(url)) { console.error("ABORTADO: esa URL es un proyecto real (hostal o Artebrisa)."); process.exit(1); }
const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
for (const email of ["superadmin@prueba.invalid", "recepcion@prueba.invalid", "housekeeping@prueba.invalid"]) {
    const { error } = await admin.auth.admin.createUser({ email, password: pass, email_confirm: true });
    console.log(email, error ? `(${error.message})` : "creada");
}

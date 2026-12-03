import type { Metadata } from "next";
import { notFound } from "next/navigation";
import QuoteReview from "@/components/quotes/QuoteReview";
import { demoPublicView, isDemoScenario } from "@/lib/quotes/demoFixtures";
import SeguimientoDemo from "@/components/quotes/SeguimientoDemo";
import AsignacionDemo from "@/components/quotes/AsignacionDemo";
import { acceptanceEnabled, demoEnabled } from "@/lib/quotes/acceptanceConfig";
import { loadLiveView } from "@/lib/quotes/livePage";

// Página PÚBLICA de revisión de cotización (LB-COT-02).
//  - Cerrada por omisión: sin bandera responde 404 a cualquier token y no lee ni escribe en la base.
//  - QUOTE_PUBLIC_DEMO=1 (solo fuera de producción): escenarios con datos FICTICIOS.
//  - QUOTE_ACCEPTANCE_ENABLED=1: modo real, SOLO LECTURA. Un GET nunca acepta, rechaza ni genera reservas ni consume el token:
//    la decisión es un POST explícito a /api/public/quote-decision tras una confirmación del usuario.
//  - Privada por diseño: sin indexación, sin caché, sin referrer (ver también headers en next.config.ts). Sin AuthProvider.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
    title: "Cotización | Hostal Loreto Belén",
    description: "Revisión de cotización",
    robots: { index: false, follow: false, nocache: true, noarchive: true, nosnippet: true, noimageindex: true },
    referrer: "no-referrer",
    openGraph: { title: "Cotización | Hostal Loreto Belén" }, // pisa el openGraph del panel (sin imagen ni descripción)
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    // Revisión visual de las pantallas INTERNAS con datos ficticios (solo con la bandera de demostración y fuera de producción):
    // las rutas reales de /panel exigen sesión, así que esta es la única forma de verlas sin credenciales.
    if (demoEnabled() && token === "demo-seguimiento") return <div className="p-6 max-w-6xl mx-auto bg-slate-100 min-h-screen"><div className="mb-4 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2">DATOS FICTICIOS DE DEMOSTRACIÓN — pantalla interna de seguimiento</div><SeguimientoDemo /></div>;
    if (demoEnabled() && token === "demo-asignacion") return <div className="p-6 max-w-6xl mx-auto bg-slate-100 min-h-screen"><div className="mb-4 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-sm px-4 py-2">DATOS FICTICIOS DE DEMOSTRACIÓN — pantalla interna de asignación</div><AsignacionDemo /></div>;
    if (demoEnabled() && isDemoScenario(token)) return <QuoteReview view={demoPublicView(token)} demoScenario={token} />;
    if (!acceptanceEnabled()) notFound();
    const view = await loadLiveView(token);
    if (!view) notFound();
    return <QuoteReview view={view} liveToken={token} contact={{ email: process.env.QUOTE_CONTACT_EMAIL || "reservas@loretobelen.cl", phone: process.env.QUOTE_CONTACT_PHONE || null }} />;
}

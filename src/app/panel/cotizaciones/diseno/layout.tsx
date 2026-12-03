import { notFound } from "next/navigation";
import { demoEnabled } from "@/lib/quotes/acceptanceConfig";

// Pantallas de DISEÑO con datos ficticios: solo existen con QUOTE_PUBLIC_DEMO=1 y NUNCA en producción (NODE_ENV/VERCEL_ENV).
// La funcionalidad definitiva vive en el listado y el detalle de /panel/cotizaciones.
export const dynamic = "force-dynamic";

export default function DisenoLayout({ children }: { children: React.ReactNode }) {
    if (!demoEnabled()) notFound();
    return <>{children}</>;
}

import { requirePagePermission } from "@/lib/auth/page";

// La página es de cliente (los datos llegan por /api, que ya exige permiso); este layout impide además abrirla
// por URL directa sin el permiso (LB-COORD-36: hallazgo del verificador de Preview, recepción recibía la página).
export default async function Layout({ children }: { children: React.ReactNode }) {
  await requirePagePermission("/panel/cotizaciones/tarifas-publicas");
  return <>{children}</>;
}

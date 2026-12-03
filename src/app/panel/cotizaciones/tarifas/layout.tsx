import { requirePagePermission } from "@/lib/auth/page";

// Las páginas de este segmento son componentes de cliente (los datos llegan por /api, que ya exige permiso);
// este layout impide además abrirlas por URL directa sin el permiso correspondiente.
export default async function Layout({ children }: { children: React.ReactNode }) {
  await requirePagePermission("/panel/cotizaciones/tarifas");
  return <>{children}</>;
}

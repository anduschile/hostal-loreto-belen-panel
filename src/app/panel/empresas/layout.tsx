import { requirePagePermission } from "@/lib/auth/page";
import { docControlEnabled } from "@/lib/docs/config";
import { DocFlagProvider } from "@/components/docs/DocFlag";

// Las páginas de este segmento son componentes de cliente (los datos llegan por /api, que ya exige permiso);
// este layout impide además abrirlas por URL directa sin el permiso correspondiente.
// LB-EMP-01A: entrega al cliente si el control documental está activo (para mostrar las condiciones por empresa).
export default async function Layout({ children }: { children: React.ReactNode }) {
  await requirePagePermission("/panel/empresas");
  return <DocFlagProvider enabled={docControlEnabled()}>{children}</DocFlagProvider>;
}

import { requirePagePermission } from "@/lib/auth/page";
export default async function AuditoriaPage() {
  await requirePagePermission("/panel/auditoria");
  return <h1 className="text-2xl font-bold">Auditoría</h1>;
}

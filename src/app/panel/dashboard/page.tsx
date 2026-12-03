import { requirePagePermission } from "@/lib/auth/page";
import { getDashboardStats } from "@/lib/data/stats";
import DashboardClient from "./DashboardClient";
import QuotesAttention from "./QuotesAttention";
import { can } from "@/lib/auth/permissions";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

export default async function DashboardPage(props: {
  searchParams: SearchParams;
}) {
  const { role } = await requirePagePermission("/panel/dashboard");
  const searchParams = await props.searchParams;

  // Fecha por defecto: mes actual
  const now = new Date();
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().split('T')[0];
  const today = now.toISOString().split('T')[0];

  const from = typeof searchParams.from === "string" ? searchParams.from : firstDay;
  const to = typeof searchParams.to === "string" ? searchParams.to : today;

  const data = await getDashboardStats({ fromDate: from, toDate: to });

  return (
    <div className="p-6">
      <h1 className="text-3xl font-bold mb-6">Dashboard Financiero y Ocupación</h1>
      {can(role, "quotes:read") && <QuotesAttention />}
      <DashboardClient
        initialFrom={from}
        initialTo={to}
        initialData={data}
      />
    </div>
  );
}

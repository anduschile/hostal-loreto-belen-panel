import { requirePagePermission } from "@/lib/auth/page";

import DashboardPage from "./dashboard/page";

export const dynamic = "force-dynamic";

export default async function PanelPage(props: any) {
  await requirePagePermission("/panel");
    // Pass props (searchParams) to DashboardPage so it works identically
    return <DashboardPage {...props} />;
}

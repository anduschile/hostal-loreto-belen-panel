import { requirePagePermission } from "@/lib/auth/page";
import ChangePasswordForm from "./ChangePasswordForm";

export default async function MiCuentaPage() {
    await requirePagePermission("/panel/mi-cuenta");
    return <ChangePasswordForm />;
}

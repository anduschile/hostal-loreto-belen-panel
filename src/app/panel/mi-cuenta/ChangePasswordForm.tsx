"use client";

import { useState } from "react";
import { toast } from "sonner";
import { getSupabaseClient, useAuth } from "@/contexts/AuthContext";
import { MIN_PASSWORD, validateNewPassword } from "@/lib/users/password";

// LB-COORD-32: cada persona cambia su propia contraseña contra Supabase Auth. Nada pasa por el servidor del panel.
export default function ChangePasswordForm() {
    const { user } = useAuth();
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");
    const [repeat, setRepeat] = useState("");
    const [saving, setSaving] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const problem = validateNewPassword(current, next, repeat);
        if (problem) return toast.error(problem);
        if (!user?.email) return toast.error("Vuelva a iniciar sesión.");
        setSaving(true);
        try {
            const supabase = getSupabaseClient();
            const check = await supabase.auth.signInWithPassword({ email: user.email, password: current });
            if (check.error) return toast.error("La contraseña actual no es correcta.");
            const update = await supabase.auth.updateUser({ password: next });
            if (update.error) return toast.error("No se pudo cambiar la contraseña. Pruebe con una distinta.");
            const others = await supabase.auth.signOut({ scope: "others" });
            setCurrent(""); setNext(""); setRepeat("");
            if (others.error) toast.warning("Contraseña cambiada, pero no se pudieron cerrar las otras sesiones. Avise al administrador.");
            else toast.success("Contraseña cambiada. Se cerraron sus otras sesiones.");
        } finally {
            setSaving(false);
        }
    };

    const field = (label: string, value: string, set: (v: string) => void, autoComplete: string) => (
        <label className="block text-sm text-slate-700">
            {label}
            <input type="password" required value={value} autoComplete={autoComplete} onChange={(e) => set(e.target.value)}
                className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-md" />
        </label>
    );

    return (
        <form onSubmit={submit} className="p-6 max-w-md mx-auto space-y-4">
            <h1 className="text-2xl font-bold text-slate-800">Cambiar mi contraseña</h1>
            <p className="text-sm text-slate-500">Mínimo {MIN_PASSWORD} caracteres. Si usa este correo en otras aplicaciones de AndusChile, la contraseña cambia también en ellas.</p>
            {field("Contraseña actual", current, setCurrent, "current-password")}
            {field("Contraseña nueva", next, setNext, "new-password")}
            {field("Repetir contraseña nueva", repeat, setRepeat, "new-password")}
            <button type="submit" disabled={saving} className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md text-sm font-medium disabled:opacity-50">
                {saving ? "Guardando..." : "Cambiar contraseña"}
            </button>
        </form>
    );
}

import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { userCreateSchema } from "@/lib/validators/users";
import { authFailure, USER_COLUMNS } from "@/lib/users/admin";

export const dynamic = "force-dynamic";

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

// GET: List users
export async function GET() {
    const auth = await requirePermission("users:admin");
    if ("response" in auth) return auth.response;

    const { data, error } = await supabaseAdmin
        .from("hostal_users")
        .select("*")
        .order("created_at", { ascending: false });

    if (error) {
        console.error("users GET:", error.message);
        return fail(500, "No se pudo obtener la lista de usuarios.");
    }
    return NextResponse.json(data);
}

// POST: Create User (Auth + hostal_users; sin usuarios huérfanos)
export async function POST(req: Request) {
    const auth = await requirePermission("users:admin");
    if ("response" in auth) return auth.response;

    // SEG-05: contrato estricto; nada llega a Auth ni a la base si la validación falla.
    const parsed = userCreateSchema.safeParse(await req.json().catch(() => undefined));
    if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos", details: parsed.error.flatten() }, { status: 400 });
    }
    const { email, password, full_name, role } = parsed.data;

    try {
        // Correo ya registrado en el panel (evita crear una cuenta de Auth que luego haya que revertir)
        const { data: dup, error: dupErr } = await supabaseAdmin.from("hostal_users").select("id").ilike("email", email).limit(1);
        if (dupErr) throw dupErr;
        if (dup && dup.length > 0) return fail(409, "Ya existe un usuario con ese correo.");

        // 1. Auth
        const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { full_name, role },
        });
        if (authError || !authData?.user) {
            const f = authFailure(authError ?? {});
            console.error("users POST auth:", f.code);
            return fail(f.status, f.message);
        }
        const userId = authData.user.id;

        // 2. hostal_users (fuente de autoridad de permisos)
        const { data: row, error: dbError } = await supabaseAdmin
            .from("hostal_users")
            .insert({ supabase_user_id: userId, email, full_name, role })
            .select(USER_COLUMNS)
            .single();

        if (dbError || !row) {
            console.error("users POST db:", dbError?.message);
            const { error: rbError } = await supabaseAdmin.auth.admin.deleteUser(userId);
            if (rbError) {
                console.error("users POST: cuenta de Auth HUÉRFANA tras fallo de BD (revertir a mano):", userId, rbError.message);
                return fail(500, "No se pudo crear el usuario y la cuenta de acceso quedó pendiente de limpieza. Contacta al administrador del sistema.");
            }
            return fail(500, "No se pudo crear el usuario. No se realizaron cambios.");
        }

        return NextResponse.json({ success: true, user: row });
    } catch (error: any) {
        console.error("users POST:", error?.message);
        return fail(500, "No se pudo crear el usuario.");
    }
}

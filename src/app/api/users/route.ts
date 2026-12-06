import { requirePermission } from "@/lib/auth/server";
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { userCreateSchema } from "@/lib/validators/users";
import { authFailure, escapeLike, USER_COLUMNS } from "@/lib/users/admin";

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
        // Correo ya registrado en el panel. ilike con comodines escapados: `_` y `%` son válidos en un correo y no deben
        // producir falsos duplicados.
        const { data: dup, error: dupErr } = await supabaseAdmin.from("hostal_users").select("id").ilike("email", escapeLike(email)).limit(1);
        if (dupErr) throw dupErr;
        if (dup && dup.length > 0) return fail(409, "Ya existe un usuario con ese correo.");

        // 1. Auth: SOLO crea una identidad nueva. Si el correo ya pertenece a una identidad global (otra aplicación, o
        //    de ningún panel) Auth lo rechaza y no se modifica ni se vincula nada.
        const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: { full_name },
        });
        if (authError || !authData?.user) {
            const f = authFailure(authError ?? {});
            console.error("users POST auth:", f.code);
            return fail(f.status, f.message);
        }
        const userId = authData.user.id;

        // 2. hostal_users (membresía y fuente de autoridad de permisos)
        const { data: row, error: dbError } = await supabaseAdmin
            .from("hostal_users")
            .insert({ supabase_user_id: userId, email, full_name, role })
            .select(USER_COLUMNS)
            .single();
        if (!dbError && row) return NextResponse.json({ success: true, user: row });

        // La inserción falló o su resultado es incierto (¿respuesta perdida tras confirmar?). Se verifica el estado REAL.
        console.error("users POST db:", dbError?.message);
        const { data: check, error: checkErr } = await supabaseAdmin.from("hostal_users").select(USER_COLUMNS).eq("supabase_user_id", userId).maybeSingle();
        if (!checkErr && check) return NextResponse.json({ success: true, user: check }); // sí se había confirmado
        // NO se borra la identidad de Auth (es global y la compensación automática no es demostrablemente segura):
        // queda pendiente de conciliación administrativa.
        console.error(`[SEG05-RECONCILE] identidad de Auth ${userId} creada SIN fila en hostal_users (${checkErr ? "estado incierto" : "fila ausente"}). Conciliar manualmente; no borrar automáticamente.`);
        return fail(500, "No se pudo completar el alta del usuario. La cuenta de acceso quedó pendiente de conciliación por un administrador del sistema; no reintentes con el mismo correo hasta entonces.");
    } catch (error: any) {
        console.error("users POST:", error?.message);
        return fail(500, "No se pudo crear el usuario.");
    }
}

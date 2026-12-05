import { createClient } from "@/lib/supabase/server";
import { fetchAll } from "@/lib/supabase/fetchAll";
import { Guest, GuestInsert } from "@/types/hostal";
import { GUEST_WRITABLE_FIELDS } from "@/lib/validators/guests";

const TABLE_NAME = "hostal_guests";

export async function getGuests(params: { search?: string } = {}) {
  const supabase = createClient();

  // Se pagina para no quedar truncado en 1.000 filas; id desempata para que el orden sea determinista.
  const buildQuery = () => {
    let query = supabase
      .from(TABLE_NAME)
      .select("*")
      .order("full_name", { ascending: true })
      .order("id", { ascending: true });

    if (params.search) {
      // Search by name, document or email
      query = query.or(`full_name.ilike.%${params.search}%,document_id.ilike.%${params.search}%,email.ilike.%${params.search}%`);
    }
    return query;
  };

  const data = await fetchAll<Guest>((from, to) => buildQuery().range(from, to), { label: "getGuests" });
  return data;
}

// Defensa en profundidad (SEG-04): solo viajan a la base las columnas editables, venga lo que venga del llamador.
function pickWritable(input: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of GUEST_WRITABLE_FIELDS) if (input[k] !== undefined) out[k] = input[k];
  return out;
}

export async function createGuest(guest: GuestInsert) {
  const supabase = createClient();
  const { data, error } = await supabase.from(TABLE_NAME).insert(pickWritable({ ...guest })).select().single();
  if (error) throw new Error(error.message);
  return data as Guest;
}

export async function updateGuest(id: number, updates: Partial<GuestInsert>) {
  const supabase = createClient();
  const payload = pickWritable({ ...updates });
  if (!Number.isInteger(id) || id <= 0) throw new Error("ID inválido");
  if (Object.keys(payload).length === 0) throw new Error("No hay campos para actualizar");
  const { data, error } = await supabase.from(TABLE_NAME).update(payload).eq("id", id).select().single();
  if (error) throw new Error(error.message);
  return data as Guest;
}

export async function deleteGuest(id: number) {
  const supabase = createClient();
  const { error } = await supabase.from(TABLE_NAME).delete().eq("id", id);
  if (error) throw new Error(error.message);
}

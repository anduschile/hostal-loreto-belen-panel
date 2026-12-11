import { createClient } from "@/lib/supabase/server";
import { fetchAll } from "@/lib/supabase/fetchAll";
import { checkoutIsStrict } from "@/lib/reservations/range";
import { isIsoDay, nightsBetweenISO } from "@/lib/reservations/move";
import { writeWithUniqueCode } from "@/lib/reservations/codes";
import { escapeLike, type CodeSearchTarget } from "@/lib/reservations/codeSearch";

const TABLE_NAME = "hostal_reservations";

export type ReservationFilters = {
  fromDate?: string;
  toDate?: string;
  status?: string;
  roomId?: number;
  companyId?: number;
  // Rango de ESTADÍA (ambos extremos incluidos): check_in <= to && check_out >= from.
  // Distinto de fromDate/toDate, que filtran solo por check_in.
  range?: { from: string; to: string };
};

// ---------- HELPERS ----------

type ReservationDbPayload = {
  room_id?: number | null;
  guest_id?: number | null;
  company_id?: number | null;
  check_in?: string;
  check_out?: string;
  nights?: number;
  status?: string;
  total_price?: number | null;
  notes?: string | null;
  adults?: number | null;
  children?: number | null;
  code?: string | null;
  source?: string | null;
  invoice_number?: string | null;
  invoice_status?: string | null;
  invoice_notes?: string | null;
  invoice_date?: string | null;
  companions_json?: any | null;
  arrival_time?: string | null;
  breakfast_time?: string | null;
  company_name_snapshot?: string | null;
  billing_type?: string;
  discount_type_snapshot?: string | null;
  discount_value_snapshot?: number | null;
  credit_days_snapshot?: number | null;
  // External Referral
  fulfillment_type?: string;
  external_lodging_name?: string | null;
  external_sale_total?: number | null;
  external_supplier_cost_total?: number | null;
  external_supplier_payment_status?: string;
  external_notes?: string | null;
};

function mapToDb(input: any): ReservationDbPayload {
  if (!input) return {};

  const payload: ReservationDbPayload = {
    room_id: input.room_id,
    guest_id: input.guest_id ?? null,
    company_id: input.company_id ?? null,
    check_in: input.check_in,
    check_out: input.check_out,
    status: input.status,
    total_price:
      input.total_price === "" || input.total_price === undefined
        ? null
        : Number(input.total_price),
    notes: input.notes ?? null,
    adults: input.adults ?? null,
    children: input.children ?? null,
    source: input.source ?? null,
    invoice_number: input.invoice_number ?? null,
    invoice_status: input.invoice_status ?? null,
    invoice_notes: input.invoice_notes ?? null,
    invoice_date: input.invoice_date ?? null,
    companions_json: input.companions_json ?? null,
    arrival_time: input.arrival_time ?? null,
    breakfast_time: input.breakfast_time ?? null,
    company_name_snapshot: input.company_name_snapshot ?? null,
    billing_type: input.billing_type ?? 'particular',
    discount_type_snapshot: input.discount_type_snapshot ?? null,
    discount_value_snapshot: input.discount_value_snapshot ?? null,
    credit_days_snapshot: input.credit_days_snapshot ?? null,
    // External Referral
    fulfillment_type: input.fulfillment_type ?? 'INTERNAL',
    external_lodging_name: input.external_lodging_name ?? null,
    external_sale_total: input.external_sale_total ?? null,
    external_supplier_cost_total: input.external_supplier_cost_total ?? null,
    external_supplier_payment_status: input.external_supplier_payment_status ?? 'PENDING',
    external_notes: input.external_notes ?? null,
  };

  // PANEL-54: las noches las calcula el SERVIDOR a partir de las fechas efectivas (el formulario solo las muestra).
  const ci = String(input.check_in ?? "").slice(0, 10), co = String(input.check_out ?? "").slice(0, 10);
  if (isIsoDay(ci) && isIsoDay(co) && nightsBetweenISO(ci, co) >= 1) payload.nights = nightsBetweenISO(ci, co);

  // Solo tocamos code si viene en el payload
  if (input.code !== undefined) {
    const trimmed = String(input.code).trim();
    payload.code = trimmed === "" ? null : trimmed;
  }

  return payload;
}

// ---------- QUERIES PRINCIPALES ----------

export async function getReservations(filters: ReservationFilters = {}) {
  const supabase = createClient();
  const { fromDate, toDate, status, roomId, companyId, range } = filters;

  const buildQuery = () => {
    let query = supabase
      .from(TABLE_NAME)
      .select(
        `
      id,
      room_id,
      guest_id,
      company_id,
      check_in,
      check_out,
      status,
      total_price,
      notes,
      adults,
      children,
      code,
      source,
      invoice_number,
      invoice_status,
      invoice_notes,
      invoice_date,
      companions_json,
      arrival_time,
      breakfast_time,
      company_name_snapshot,
      billing_type,
      discount_type_snapshot,
      discount_value_snapshot,
      credit_days_snapshot,
      updated_at,
      hostal_rooms ( id, name, room_type, code ),
      hostal_guests ( id, full_name, phone, email, document_id ),
      hostal_companies ( id, name )
    `
      )
      // id como desempate: el orden debe ser determinista para paginar sin repetir ni saltar filas
      .order("check_in", { ascending: true })
      .order("id", { ascending: true });

    // 🔹 Filtro SIMPLE: check_in entre fromDate y toDate
    if (fromDate) {
      query = query.gte("check_in", fromDate);
    }
    if (toDate) {
      query = query.lte("check_in", toDate);
    }

    // 🔹 Filtro de estadía (misma regla que lib/reservations/range.ts):
    //    varios días => check_in <= to && check_out > from; un solo día => check_out >= from.
    if (range) {
      query = query.lte("check_in", range.to);
      query = checkoutIsStrict(range.from, range.to)
        ? query.gt("check_out", range.from)
        : query.gte("check_out", range.from);
    }

    if (status && status !== "all") {
      query = query.eq("status", status);
    }

    if (roomId) {
      query = query.eq("room_id", roomId);
    }

    if (companyId) {
      query = query.eq("company_id", companyId);
    }
    return query;
  };

  let data: any[];
  try {
    data = await fetchAll<any>((from, to) => buildQuery().range(from, to), { label: "getReservations" });
  } catch (error: any) {
    console.error("Error getReservations:", error);
    throw new Error(error.message);
  }

  // hold_expires_at (solicitudes web provisorias): consulta aparte y tolerante a fallos,
  // para no romper la lista si la columna no existe.
  const rows: any[] = data || [];
  const pendingIds = rows.filter((r) => r.status === "pending").map((r) => r.id);
  if (pendingIds.length > 0) {
    try {
      // En bloques: .in() con miles de ids rompería la URL de la consulta.
      const byId = new Map<number, string>();
      for (let i = 0; i < pendingIds.length; i += 200) {
        const { data: holds } = await supabase
          .from(TABLE_NAME)
          .select("id, hold_expires_at")
          .in("id", pendingIds.slice(i, i + 200))
          .not("hold_expires_at", "is", null);
        (holds ?? []).forEach((h: any) => byId.set(h.id, h.hold_expires_at));
      }
      rows.forEach((r) => {
        if (byId.has(r.id)) r.hold_expires_at = byId.get(r.id);
      });
    } catch {
      // sin hold_expires_at: la lista se muestra igual
    }
  }

  console.log(
    "[getReservations] filtros:",
    filters,
    " → filas:",
    data.length
  );

  return data;
}

/** Busca una reserva por su código (enlace directo del correo). Nunca lanza: ante cualquier fallo devuelve null. */
export async function getReservationByCode(code: string) {
  try {
    const { data, error } = await createClient()
      .from(TABLE_NAME)
      .select("code, check_in, check_out, status, source")
      .eq("code", code)
      .maybeSingle();
    if (error || !data) return null;
    return data as { code: string; check_in: string; check_out: string; status: string | null; source: string | null };
  } catch {
    return null;
  }
}

/**
 * PANEL-57: búsqueda por código desde la Lista de Reservas. Coincidencia exacta sin distinguir mayúsculas;
 * si no hay, una coincidencia parcial solo cuenta cuando es única. Nunca lanza: ante un fallo devuelve null.
 */
export async function searchReservationByCode(query: string) {
  try {
    const q = escapeLike(query);
    const cols = "code, check_in, check_out, status, source";
    const supabase = createClient();
    const exact = await supabase.from(TABLE_NAME).select(cols).ilike("code", q).limit(2);
    if (!exact.error && exact.data && exact.data.length === 1) return exact.data[0] as unknown as CodeSearchTarget;
    const part = await supabase.from(TABLE_NAME).select(cols).ilike("code", "%" + q + "%").limit(2);
    if (!part.error && part.data && part.data.length === 1) return part.data[0] as unknown as CodeSearchTarget;
    return null;
  } catch {
    return null;
  }
}

export async function getReservationById(id: number) {
  const supabase = createClient();

  const { data, error } = await supabase
    .from(TABLE_NAME)
    .select(
      `
      id,
      room_id,
      guest_id,
      company_id,
      check_in,
      check_out,
      status,
      total_price,
      notes,
      adults,
      children,
      code,
      source,
      invoice_number,
      invoice_status,
      invoice_notes,
      invoice_date,
      companions_json,
      arrival_time,
      breakfast_time,
      company_name_snapshot,
      billing_type,
      discount_type_snapshot,
      discount_value_snapshot,
      credit_days_snapshot,
      updated_at,
      hostal_rooms ( id, name, room_type, code ),
      hostal_guests ( id, full_name, phone, email, document_id ),
      hostal_companies ( id, name )
    `
    )
    .eq("id", id)
    .single();

  if (error) {
    console.error("Error getReservationById:", error);
    throw new Error(error.message);
  }

  return data;
}

// ---------- MUTACIONES ----------

/** Error de escritura que conserva el código SQLSTATE y el detalle de PostgREST (p. ej. 23P01 «habitacion_ocupada», LB-37A). */
function writeError(error: { message: string; code?: string; details?: string }) {
  return Object.assign(new Error(error.message), { code: error.code, details: error.details });
}

/**
 * `overlapActor`: solo cuando el servidor ya verificó que quien escribe es superadmin y autorizó el solapamiento (identifica al actor para la auditoría de la base). Entonces se escribe con
 * hostal_reservation_write_overlap_authorized (solo service_role), que marca ÚNICAMENTE esa transacción para que el trigger acepte el cruce.
 */
export async function createReservation(payload: any, opts: { overlapActor?: string | null } = {}) {
  const supabase = createClient();
  let dbPayload = mapToDb(payload);

  // Si el payload trae un código propio se respeta (y una colisión es un error real). Si no, el servidor lo genera y, ante una colisión del
  // índice único del código, reintenta con otro (PANEL-61). Cada intento es una sola sentencia atómica: un fallo no deja nada escrito.
  const write = (code: string) => (opts.overlapActor
    ? supabase.rpc("hostal_reservation_write_overlap_authorized", { p_id: null, p_row: { ...dbPayload, code }, p_actor: opts.overlapActor })
    : supabase.from(TABLE_NAME).insert({ ...dbPayload, code }).select().single());

  const { data, error } = dbPayload.code
    ? await write(dbPayload.code)
    : await writeWithUniqueCode<any>(write);

  if (error) {
    console.error("Error createReservation:", error);
    throw writeError(error);
  }

  return data;
}

/**
 * `expectedUpdatedAt` (PANEL-55 C): versión de la reserva que el operador cargó. Si se indica, la escritura es CONDICIONAL en la misma sentencia
 * (UPDATE ... WHERE id = ? AND updated_at = ?; con solapamiento autorizado, el mismo control dentro de la RPC): si otra persona la cambió antes, no se
 * escribe nada y se lanza un error con code "VERSION_CONFLICT" (la ruta lo traduce a 409). No hay consulta previa desprotegida.
 */
export async function updateReservation(id: number, payload: any, opts: { overlapActor?: string | null; expectedUpdatedAt?: string | null } = {}) {
  const supabase = createClient();
  const dbPayload = mapToDb(payload);
  const expected = opts.expectedUpdatedAt ?? null;

  if (opts.overlapActor) {
    const { data, error } = await supabase.rpc("hostal_reservation_write_overlap_authorized", {
      p_id: id, p_row: dbPayload, p_actor: opts.overlapActor, ...(expected ? { p_expected_updated_at: expected } : {}),
    });
    if (error) {
      if (/reserva_modificada/.test(error.message ?? "")) throw Object.assign(new Error("reserva_modificada"), { code: "VERSION_CONFLICT" });
      console.error("Error updateReservation:", error);
      throw writeError(error);
    }
    return data;
  }

  let q = supabase.from(TABLE_NAME).update(dbPayload).eq("id", id);
  if (expected) q = q.eq("updated_at", expected);
  const { data, error } = await q.select().maybeSingle();
  if (error) {
    console.error("Error updateReservation:", error);
    throw writeError(error);
  }
  if (!data) {
    // 0 filas: o la reserva ya no existe o cambió desde que se cargó el formulario (la sentencia no escribió nada).
    const { data: still } = await supabase.from(TABLE_NAME).select("id").eq("id", id).maybeSingle();
    if (still && expected) throw Object.assign(new Error("reserva_modificada"), { code: "VERSION_CONFLICT" });
    throw Object.assign(new Error("reserva_inexistente"), { code: "NOT_FOUND" });
  }
  return data;
}

export async function deleteReservation(id: number) {
  const supabase = createClient();

  const { error } = await supabase.from(TABLE_NAME).delete().eq("id", id);

  if (error) {
    console.error("Error deleteReservation:", error);
    throw new Error(error.message);
  }

  return true;
}

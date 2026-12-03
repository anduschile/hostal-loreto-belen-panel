-- ============================================================================
-- LB-COT-02 · Migración 03: conversión transaccional de cotización aceptada a reservas + concurrencia de inventario.
-- ESTADO: PREPARADA, probada solo en una base aislada (incluye dos transacciones simultáneas reales). NO aplicada en producción.
-- Requiere: migración 02.
--
-- Problema de concurrencia verificado en producción (solo lectura):
--   · NO existe restricción de exclusión ni trigger de solapamiento en hostal_reservations.
--   · El único candado es pg_advisory_xact_lock(hashtext('hostal_public_booking')) dentro de hostal_public_create_request.
--   · Las rutas manuales (POST/PATCH /api/reservations…) hacen «consultar y luego insertar» en dos llamadas HTTP sin candado
--     (guardOverlap): dos reservas manuales —o una manual y una conversión— pueden ocupar la misma habitación a la vez.
--
-- Solución: UN trigger de inventario en hostal_reservations que toma EL MISMO candado que la RPC pública y valida el solape
-- dentro de la misma transacción de la escritura. Así participan del mismo mecanismo: la RPC pública, las rutas manuales
-- (sin cambiar su flujo) y la conversión. La excepción administrativa de solape autorizado se conserva mediante una columna
-- explícita (overlap_authorized_by) que SOLO rellena la ruta cuando un superadmin autoriza; ni la RPC pública ni el
-- conversor la rellenan jamás.
--
-- Aplicación: la ruta de reservas (ya preparada en esta rama) escribe overlap_authorized_by/_at SOLO tras comprobar en el servidor
-- que quien autoriza es superadmin; el navegador no puede enviarlos. Si la columna aún no existe, la ruta reintenta sin ella, por
-- lo que el código puede publicarse ANTES o DESPUÉS de esta migración.
--
-- Operaciones que ocupan o liberan inventario y cómo participan (detalle en docs/LB-COT-02_cotizaciones_reservas.md §13):
--   crear / editar / cambiar habitación o fechas / cambiar estado (reactivar) → este trigger (INSERT/UPDATE de room_id, check_in, check_out,
--   status, fulfillment_type, hold_expires_at) con el candado compartido · solicitud pública → su RPC + este trigger · conversión → su RPC + este
--   trigger · cancelar o checkout LIBERAN y no se validan · cambio de estado de habitación (hostal_rooms.status / is_archived) → trigger
--   hostal_rooms_status_lock con el mismo candado (apartado 1b).
--
-- Regla de solape idéntica a src/lib/reservations/overlap.ts y a hostal_free_rooms:
--   in_A < out_B AND in_B < out_A; estados que NO ocupan: cancelled, cancelada, rechazada, checked_out, salida;
--   un `pending` con hold vencido tampoco ocupa; solo fulfillment_type = 'INTERNAL' con room_id.
-- ============================================================================
begin;

alter table public.hostal_reservations
  add column if not exists quote_id               bigint references public.hostal_quotes(id) on delete restrict,
  add column if not exists quote_item_key         text,
  add column if not exists overlap_authorized_by  text,
  add column if not exists overlap_authorized_at  timestamptz;

-- La autorización de solape debe quedar fechada (se rellena sola al insertar si falta). No invalida ninguna fila existente (columnas nuevas, todas nulas).
alter table public.hostal_reservations drop constraint if exists hostal_reservations_overlap_auth_chk;
alter table public.hostal_reservations add  constraint hostal_reservations_overlap_auth_chk check (overlap_authorized_by is null or overlap_authorized_at is not null);

create unique index if not exists hostal_reservations_quote_item_uidx on public.hostal_reservations (quote_id, quote_item_key) where quote_id is not null;
create index        if not exists hostal_reservations_quote_idx       on public.hostal_reservations (quote_id) where quote_id is not null;

-- 1) Trigger de inventario -------------------------------------------------------------------------------------------
create or replace function public.hostal_reservations_inventory_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  v_ignored constant text[] := array['cancelled','cancelada','rechazada','checked_out','salida'];
  v_new_blocks boolean; v_old_blocks boolean;
begin
  -- El flujo de cotizaciones JAMÁS puede forzar un solape: dentro de la conversión la autorización administrativa se descarta.
  if current_setting('hostal.in_conversion', true) = '1' then new.overlap_authorized_by := null; new.overlap_authorized_at := null; end if;
  if tg_op = 'INSERT' and new.overlap_authorized_by is not null and new.overlap_authorized_at is null then new.overlap_authorized_at := now(); end if;

  v_new_blocks := new.room_id is not null and new.fulfillment_type is not distinct from 'INTERNAL'
                  and not (lower(trim(coalesce(new.status,''))) = any (v_ignored));
  if not v_new_blocks then return new; end if;

  if tg_op = 'UPDATE' then
    v_old_blocks := old.room_id is not null and old.fulfillment_type is not distinct from 'INTERNAL'
                    and not (lower(trim(coalesce(old.status,''))) = any (v_ignored));
    -- Igual que shouldValidateOverlap: si no cambió habitación ni fechas y ya ocupaba, no se revalida
    -- (las reservas históricas ya solapadas siguen siendo editables).
    if v_old_blocks and old.room_id = new.room_id and old.check_in = new.check_in and old.check_out = new.check_out then
      return new;
    end if;
  end if;

  -- MISMO candado que hostal_public_create_request: serializa públicas, manuales y conversiones.
  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

  -- Excepción administrativa (superadmin comprobado en el servidor, desde la ruta de reservas). Vale SOLO para la escritura que la trae:
  -- en un UPDATE exige una autorización NUEVA (overlap_authorized_at distinto del anterior). Así una autorización antigua no se
  -- «hereda» al cambiar después fechas o habitación de la misma reserva.
  if new.overlap_authorized_by is not null and new.overlap_authorized_at is not null
     and (tg_op = 'INSERT' or new.overlap_authorized_at is distinct from old.overlap_authorized_at) then
    return new;
  end if;

  if exists (
    select 1 from public.hostal_reservations x
     where x.room_id = new.room_id
       and x.id is distinct from new.id
       and x.fulfillment_type = 'INTERNAL'
       and not (lower(trim(coalesce(x.status,''))) = any (v_ignored))
       and not (lower(trim(coalesce(x.status,''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < new.check_out and new.check_in < x.check_out
  ) then
    raise exception 'HABITACION_OCUPADA: la habitación % ya está ocupada entre % y %', new.room_id, new.check_in, new.check_out using errcode = '23P01';
  end if;
  return new;
end $$;
drop trigger if exists hostal_reservations_inventory_guard_trg on public.hostal_reservations;
create trigger hostal_reservations_inventory_guard_trg
  before insert or update of room_id, check_in, check_out, status, fulfillment_type, hold_expires_at on public.hostal_reservations
  for each row execute function public.hostal_reservations_inventory_guard();

-- 1b) Estado de la habitación bajo el MISMO candado -------------------------------------------------------------------------------
-- Bloquear una habitación (mantenimiento / fuera de servicio / archivada) o devolverla a servicio modifica la disponibilidad comercial
-- que la solicitud pública y la conversión comprueban DENTRO del candado. Sin esto, el cambio de estado podía confirmarse entre la
-- comprobación y la escritura de una reserva. Con este trigger la modificación de estado espera a cualquier reserva en curso y, mientras
-- está pendiente, las reservas esperan y vuelven a leer el estado ya confirmado. NO cambia ninguna regla de negocio: no cancela ni mueve
-- reservas existentes, y las reservas manuales siguen sin consultar este estado (como hoy).
create or replace function public.hostal_rooms_status_lock() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.status is distinct from old.status or new.is_archived is distinct from old.is_archived then
    perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
  end if;
  return new;
end $$;
drop trigger if exists hostal_rooms_status_lock_trg on public.hostal_rooms;
create trigger hostal_rooms_status_lock_trg
  before update of status, is_archived on public.hostal_rooms
  for each row execute function public.hostal_rooms_status_lock();

-- 2) Conversión ---------------------------------------------------------------------------------------------------------
-- p_items: [{key, room_id, guest_id, check_in, check_out, adults, children, net, total, label}] construido en el SERVIDOR
-- por el motor (src/lib/quotes/conversion.ts) a partir de la cotización guardada + asignaciones explícitas de recepción.
-- La base vuelve a validar lo que puede: estado, origen de la aceptación, cuadre exacto de montos, noches, huéspedes,
-- habitaciones, capacidad y disponibilidad. El navegador jamás aporta montos, estados ni ids de reservas.
create or replace function public.hostal_quote_generate_reservations(
  p_quote_id bigint, p_items jsonb, p_initial_status text default 'pending', p_actor_ref text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.hostal_quotes%rowtype;
  it jsonb; v_room public.hostal_rooms%rowtype; v_n int; v_i int := 0; v_id bigint;
  v_sum_total numeric; v_sum_net numeric; v_expected_nights int; v_plan_nights int;
  v_conflicts jsonb := '[]'::jsonb; v_ids jsonb := '[]'::jsonb; v_done jsonb := '[]'::jsonb;
  v_ignored constant text[] := array['cancelled','cancelada','rechazada','checked_out','salida'];
  v_in date; v_out date; v_adults int; v_children int; v_found bigint[]; v_comp jsonb; cc jsonb;
begin
  if p_initial_status not in ('pending','confirmed') then raise exception 'ESTADO_INICIAL_INVALIDO' using errcode = 'P0001'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'PLAN_VACIO' using errcode = 'P0001'; end if;

  -- Candado de inventario (el mismo de las reservas públicas y manuales) y luego la cotización.
  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
  perform set_config('hostal.in_conversion', '1', true);   -- hasta el fin de la transacción: el trigger de inventario descarta cualquier overlap_authorized_*
  select * into q from public.hostal_quotes where id = p_quote_id for update;
  if not found then raise exception 'COTIZACION_NO_ENCONTRADA' using errcode = 'P0001'; end if;

  -- Idempotencia: si ya se generaron, se devuelven las mismas reservas y no se crea nada.
  if q.conversion_status = 'reservas_generadas' then
    return jsonb_build_object('result','ya_generadas','reservation_ids',
      coalesce((select jsonb_agg(id order by id) from public.hostal_reservations where quote_id = q.id), '[]'::jsonb));
  end if;
  if q.status <> 'aceptada' or q.accepted_via is null then
    raise exception 'NO_CONVERTIBLE: la cotización debe estar aceptada por el flujo nuevo (las anteriores no generan reservas retroactivas)' using errcode = 'P0001';
  end if;
  if q.conversion_status not in ('pendiente_asignacion','conflicto_disponibilidad') then raise exception 'NO_CONVERTIBLE: estado de conversión %', q.conversion_status using errcode = 'P0001'; end if;

  -- Estructura y cuadre exacto con lo aceptado
  select count(distinct e->>'key'), coalesce(sum((e->>'total')::numeric),0), coalesce(sum((e->>'net')::numeric),0), coalesce(sum((e->>'check_out')::date - (e->>'check_in')::date),0)
    into v_n, v_sum_total, v_sum_net, v_plan_nights from jsonb_array_elements(p_items) e;
  if v_n <> jsonb_array_length(p_items) then raise exception 'CLAVES_DUPLICADAS' using errcode = 'P0001'; end if;
  if v_sum_total <> q.total or v_sum_net <> q.net then
    raise exception 'MONTOS_NO_CUADRAN: plan % / % vs cotización % / %', v_sum_net, v_sum_total, q.net, q.total using errcode = 'P0001';
  end if;
  select coalesce(sum((l->>'rooms')::int * case when jsonb_typeof(l->'dates') = 'array' and jsonb_array_length(l->'dates') > 0 then jsonb_array_length(l->'dates')
                                                else coalesce((l->>'nights')::int, q.check_out - q.check_in) end), 0)
    into v_expected_nights from jsonb_array_elements(q.lines) l;
  if v_plan_nights <> v_expected_nights then raise exception 'NOCHES_NO_CUADRAN: plan % vs cotización %', v_plan_nights, v_expected_nights using errcode = 'P0001'; end if;
  -- Validación por ítem + detección de conflictos (sin escribir reservas todavía)
  for it in select * from jsonb_array_elements(p_items) loop
    v_in := (it->>'check_in')::date; v_out := (it->>'check_out')::date;
    v_adults := (it->>'adults')::int; v_children := coalesce((it->>'children')::int, 0);
    if v_out <= v_in or v_in < q.check_in or v_out > q.check_out then raise exception 'FECHAS_FUERA_DE_COTIZACION: %', it->>'key' using errcode = 'P0001'; end if;
    if v_adults < 1 or v_adults > 6 or v_children < 0 then raise exception 'OCUPACION_INVALIDA: %', it->>'key' using errcode = 'P0001'; end if;
    if (it->>'total')::numeric < 0 or (it->>'net')::numeric < 0 then raise exception 'MONTO_NEGATIVO: %', it->>'key' using errcode = 'P0001'; end if;
    perform 1 from public.hostal_guests g where g.id = (it->>'guest_id')::bigint and g.is_active;
    if not found then raise exception 'HUESPED_INVALIDO: %', it->>'key' using errcode = 'P0001'; end if;
    select * into v_room from public.hostal_rooms r where r.id = (it->>'room_id')::bigint and r.is_archived = false and r.status not in ('archivada','fuera_servicio','mantenimiento');
    if not found then raise exception 'HABITACION_INVALIDA: %', it->>'key' using errcode = 'P0001'; end if;
    -- Modelo de la habitación: capacidad de adultos y de niños por separado (los niños no ocupan plazas de adulto).
    if v_room.capacity_adults < v_adults or v_room.capacity_children < v_children then raise exception 'CAPACIDAD_EXCEDIDA: %', it->>'key' using errcode = 'P0001'; end if;

    -- Acompañantes (modelo existente: companions_json = [{name, document, guest_id?}]). Titular = guest_id; deben identificarse
    -- EXACTAMENTE adults - 1 acompañantes. No se crean huéspedes ni se vincula por nombre: guest_id solo si recepción lo eligió.
    v_comp := coalesce(it->'companions', '[]'::jsonb);
    if jsonb_typeof(v_comp) <> 'array' then raise exception 'ACOMPANANTES_INVALIDOS: %', it->>'key' using errcode = 'P0001'; end if;
    if jsonb_array_length(v_comp) <> v_adults - 1 then
      raise exception 'ACOMPANANTES_INCOMPLETOS: % requiere % acompañante(s) identificado(s) y trae %', it->>'key', v_adults - 1, jsonb_array_length(v_comp) using errcode = 'P0001';
    end if;
    for cc in select * from jsonb_array_elements(v_comp) loop
      if jsonb_typeof(cc) <> 'object' or coalesce(btrim(cc->>'name'), '') = '' then raise exception 'ACOMPANANTE_SIN_NOMBRE: %', it->>'key' using errcode = 'P0001'; end if;
      if nullif(cc->>'guest_id', '') is not null then
        if (cc->>'guest_id')::bigint = (it->>'guest_id')::bigint then raise exception 'ACOMPANANTE_ES_TITULAR: %', it->>'key' using errcode = 'P0001'; end if;
        perform 1 from public.hostal_guests g where g.id = (cc->>'guest_id')::bigint and g.is_active;
        if not found then raise exception 'HUESPED_INVALIDO: acompañante de %', it->>'key' using errcode = 'P0001'; end if;
      end if;
    end loop;
    if (select count(*) from jsonb_array_elements(v_comp) c where nullif(c->>'guest_id','') is not null)
       <> (select count(distinct c->>'guest_id') from jsonb_array_elements(v_comp) c where nullif(c->>'guest_id','') is not null) then
      raise exception 'ACOMPANANTE_REPETIDO: %', it->>'key' using errcode = 'P0001';
    end if;

    select array_agg(x.id) into v_found from public.hostal_reservations x
     where x.room_id = v_room.id and x.fulfillment_type = 'INTERNAL'
       and not (lower(trim(coalesce(x.status,''))) = any (v_ignored))
       and not (lower(trim(coalesce(x.status,''))) = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_in < v_out and v_in < x.check_out;
    if v_found is not null then
      v_conflicts := v_conflicts || jsonb_build_object('key', it->>'key', 'room_id', v_room.id, 'with', to_jsonb(v_found));
    end if;
  end loop;
  -- Las NOCHES contratadas, una por una: para cada fecha, las habitaciones-noche cotizadas deben ser exactamente las del plan.
  -- (Igual cantidad total de noches no basta: el plan podría cubrir otras fechas.) Líneas antiguas sin «dates» usan el rango entrada–salida.
  if exists (
    with exp as (
      select d, sum(rooms)::int as n from (
        select (l->>'rooms')::int as rooms, s.d
          from jsonb_array_elements(q.lines) l
          cross join lateral (
            select x::date as d from jsonb_array_elements_text(l->'dates') x where coalesce(jsonb_typeof(l->'dates') = 'array' and jsonb_array_length(l->'dates') > 0, false)
            union
            select g::date from generate_series(q.check_in, q.check_out - 1, interval '1 day') g
             where not coalesce(jsonb_typeof(l->'dates') = 'array' and jsonb_array_length(l->'dates') > 0, false)
          ) s) t group by d),
    got as (
      select g::date as d, count(*)::int as n from jsonb_array_elements(p_items) e
        cross join lateral generate_series((e->>'check_in')::date, (e->>'check_out')::date - 1, interval '1 day') g group by g::date)
    select 1 from exp full join got using (d) where coalesce(exp.n, 0) <> coalesce(got.n, 0)
  ) then
    raise exception 'NOCHES_DISTINTAS: el plan no cubre exactamente las noches contratadas en cada fecha' using errcode = 'P0001';
  end if;

  -- Solapes DENTRO del plan (dos ítems en la misma habitación y fechas cruzadas)
  for it in
    select jsonb_build_object('key', a->>'key', 'room_id', (a->>'room_id')::bigint, 'with', jsonb_build_array(b->>'key'))
      from jsonb_array_elements(p_items) a, jsonb_array_elements(p_items) b
     where a->>'key' < b->>'key' and a->>'room_id' = b->>'room_id'
       and (a->>'check_in')::date < (b->>'check_out')::date and (b->>'check_in')::date < (a->>'check_out')::date
  loop v_conflicts := v_conflicts || it; end loop;

  if jsonb_array_length(v_conflicts) > 0 then
    -- No se crea NINGUNA reserva. Se deja constancia del conflicto (estado + evento) y se confirma solo eso.
    if q.conversion_status = 'pendiente_asignacion' then update public.hostal_quotes set conversion_status = 'conflicto_disponibilidad', updated_at = now() where id = q.id; end if;
    insert into public.hostal_quote_events (quote_id, type, actor, actor_ref, detail)
      values (q.id, 'conversion_conflicto', 'recepcion', p_actor_ref, jsonb_build_object('conflicts', v_conflicts));
    return jsonb_build_object('result','conflicto','conflicts', v_conflicts);
  end if;

  -- Inserción (todo o nada: cualquier error revierte TODA la transacción, incluidas las reservas ya insertadas)
  for it in select * from jsonb_array_elements(p_items) loop
    v_i := v_i + 1;
    insert into public.hostal_reservations
      (code, status, source, source_reference, channel_note, check_in, check_out, nights, adults, children, room_id, guest_id,
       company_id, company_name_snapshot, total_price, notes, fulfillment_type, quote_id, quote_item_key, companions_json)
    values
      ('COT' || lpad(q.number::text, 4, '0') || '-' || lpad(v_i::text, 2, '0'), p_initial_status, 'cotizacion', 'COT-' || lpad(q.number::text, 4, '0'),
       'Generada desde cotización aceptada', (it->>'check_in')::date, (it->>'check_out')::date, (it->>'check_out')::date - (it->>'check_in')::date,
       (it->>'adults')::int, coalesce((it->>'children')::int, 0), (it->>'room_id')::bigint, (it->>'guest_id')::bigint,
       q.company_id, case when q.company_id is not null then q.company_name end, (it->>'total')::numeric, left(it->>'label', 300), 'INTERNAL', q.id, it->>'key',
       coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', left(btrim(c->>'name'), 120), 'document', left(coalesce(btrim(c->>'document'), ''), 40),
                                                                       'guest_id', nullif(c->>'guest_id', '')::bigint)) order by ord)
                   from jsonb_array_elements(it->'companions') with ordinality as t(c, ord)), '[]'::jsonb))
    returning id into v_id;
    v_ids  := v_ids  || to_jsonb(v_id);
    v_done := v_done || jsonb_build_object('key', it->>'key', 'reservation_id', v_id, 'net', (it->>'net')::numeric, 'total', (it->>'total')::numeric);
  end loop;

  update public.hostal_quotes set conversion_status = 'reservas_generadas', updated_at = now() where id = q.id;
  insert into public.hostal_quote_events (quote_id, type, actor, actor_ref, detail)
    values (q.id, 'conversion_completada', 'recepcion', p_actor_ref, jsonb_build_object('count', v_i, 'items', v_done, 'initial_status', p_initial_status));
  return jsonb_build_object('result','generadas','reservation_ids', v_ids);
end $$;

revoke all on function public.hostal_reservations_inventory_guard(), public.hostal_rooms_status_lock() from public, anon, authenticated;   -- función de trigger: el disparo no necesita EXECUTE
revoke all on function public.hostal_quote_generate_reservations(bigint,jsonb,text,text) from public, anon, authenticated;
grant execute on function public.hostal_quote_generate_reservations(bigint,jsonb,text,text) to service_role;

commit;

-- ROLLBACK:
--   drop trigger hostal_rooms_status_lock_trg on public.hostal_rooms; drop function hostal_rooms_status_lock();
--   drop trigger hostal_reservations_inventory_guard_trg on public.hostal_reservations;
--   drop function hostal_reservations_inventory_guard(), hostal_quote_generate_reservations(bigint,jsonb,text,text);
--   (las columnas quote_id / quote_item_key / overlap_authorized_* pueden conservarse; solo eliminar si no hay reservas vinculadas)

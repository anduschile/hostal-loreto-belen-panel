-- WEB-67A Fase 5D + 5E — consistencia tarifaria de solicitudes públicas, con candado por tipo
-- de habitación contra escrituras administrativas concurrentes (Fase 5E, 16-12-2026).
--
-- RENOMBRADA en Fase 5F (16-12-2026): este archivo se llamaba 20261216140000_web67a_fase5d_
-- tarifa_congelada.sql. Se renombró porque su timestamp (14:00:00) ordenaba ANTES que las
-- migraciones que ya están instaladas en testing con timestamps reales de aplicación
-- (20261216202509 "lb_tar_01_tarifas_publicas" y 20261216202611 "lb_tar_01_web67a_total_price":
-- Supabase asigna como versión el momento real en que se aplicó, no el prefijo del archivo
-- origen). Aplicar esta migración con un timestamp anterior al de migraciones ya aplicadas
-- habría roto el orden de ejecución. El contenido SQL no cambió por el renombre, solo se
-- agregó el DROP explícito de la firma de 12 parámetros (ver más abajo) y se corrigieron las
-- referencias cruzadas de nombre de archivo en estos comentarios.
--
-- Reemplaza por completo la definición de hostal_public_create_request de
-- 20261216130000_lb_tar_01_web67a_total_price.sql — esa migración SÍ está aplicada en testing
-- (confirmado por pg_get_functiondef en vivo, 16-12-2026): es la función de 12 parámetros, sin
-- tarifa aceptada ni candado por tipo, que calcula total_price real (no 0) pero no lo contrasta
-- contra nada. Cambios de esta migración respecto a esa versión instalada:
--
--   1. Nuevo parámetro obligatorio p_accepted_nightly_rate_clp: la tarifa por noche (CLP, IVA
--      incluido) que el cliente aceptó al enviar la solicitud. Es una DECLARACIÓN del cliente,
--      nunca una fuente de verdad: la función siempre la contrasta contra la tarifa vigente
--      (hostal_public_rate_clp) antes de congelar nada.
--   2. Si no coincide con la tarifa vigente en el momento de la comprobación: RAISE EXCEPTION
--      'RATE_CHANGED' con el detalle (tarifa vigente, noches, total actualizado) en la
--      cláusula DETAIL como JSON, para que la ruta se lo informe al cliente. No se crea la
--      solicitud, no hay huésped nuevo, no hay hold, no hay correos.
--   3. La comprobación de tarifa ocurre DESPUÉS de tomar pg_advisory_xact_lock('hostal_public_
--      booking') — el mismo candado que ya serializa toda creación pública para evitar
--      sobreventa — y DESPUÉS de confirmar que hay habitación libre, justo antes de insertar.
--      Esto serializa correctamente dos solicitudes públicas concurrentes para el mismo tipo:
--      a la que le toque el candado primero ve la tarifa vigente en ese instante; la otra, si
--      aceptó una tarifa que ya cambió para cuando le toca su turno, es rechazada con
--      RATE_CHANGED en vez de congelar un precio desactualizado.
--   3b. CORRECCIÓN Fase 5E (16-12-2026): la versión original de esta migración (Fase 5D) dejaba
--      como riesgo aceptado que una escritura administrativa de tarifa (hostal_admin_upsert_
--      public_rate / hostal_admin_clear_public_rate) no tomara ningún candado. No se aprobó
--      dejarlo así: esta versión agrega, justo antes de leer la tarifa vigente, un SEGUNDO
--      candado, esta vez por tipo de habitación: pg_advisory_xact_lock(hashtext(
--      'hostal_public_rate:' || v_type)). Las dos funciones administrativas (ver la migración
--      incremental 20261216210000_web67a_fase5f_candado_tarifa_administrativa.sql, que agrega
--      este candado SOBRE las funciones ya instaladas por 20261216120000 — esa migración base
--      no se modifica retroactivamente) toman ese MISMO candado antes de escribir. Resultado: una escritura
--      administrativa (alta, modificación o RETIRO de tarifa) y la lectura-comparación-
--      congelamiento de esta función para el mismo tipo quedan totalmente serializadas entre
--      sí, sin importar si la fila ya existía — un candado por clave lógica, no un bloqueo de
--      fila, cubre también el alta de una tarifa que todavía no tiene fila, cosa que un
--      SELECT ... FOR SHARE/UPDATE no podría cubrir.
--      Orden fijo de candados en esta función: primero el global ('hostal_public_booking'),
--      después el candado por tipo. Las funciones administrativas SOLO toman el candado por
--      tipo, nunca el global. Como ningún proceso puede estar esperando el candado global
--      mientras otro espera el candado por tipo en sentido inverso, no existe ciclo posible:
--      no hay riesgo de interbloqueo. La idempotencia no se ve afectada: el reintento (punto 4
--      más abajo) devuelve el resultado ya congelado sin volver a tomar el candado por tipo ni
--      a leer la tarifa vigente.
--   4. El reintento idempotente (misma source_idempotency_key) sigue devolviendo el resultado
--      YA CONGELADO de la solicitud original — nights y total_price almacenados — sin volver a
--      contrastar la tarifa vigente, aunque esta haya cambiado después. La tarifa por noche se
--      deriva exactamente como total_price / nights (división entera exacta, porque total_price
--      siempre se graba como nightly_rate * nights, sin IVA adicional ni redondeo intermedio).
--   5. Devuelve además out_nightly_rate_clp, out_nights y out_total_price_clp: el precio
--      efectivamente registrado, para que la respuesta de creación ya no omita qué se cobró.
--
-- Esta migración queda PREPARADA pero NO se aplica a Supabase remoto. No reabre los permisos
-- remotos de creación de solicitudes públicas (sigue revocada para public/anon/authenticated,
-- solo accesible vía service_role) ni habilita la guarda comercial ni pagos.

begin;

-- DROP explícito de la firma de 12 parámetros YA INSTALADA (20261216130000): un número de
-- parámetros distinto crea una SOBRECARGA nueva en Postgres, no un reemplazo de la existente.
-- Sin este DROP, ambas firmas (12 y 13 parámetros) quedarían coexistiendo en el esquema tras
-- aplicar esta migración, lo que no corresponde: hostal_public_create_request debe tener una
-- única definición vigente.
drop function if exists public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text);

create or replace function public.hostal_public_create_request(
  p_check_in date,
  p_check_out date,
  p_room_type text,
  p_adults integer,
  p_children integer,
  p_full_name text,
  p_email text,
  p_phone text,
  p_notes text,
  p_client_ref text default null::text,
  p_hold_hours integer default 48,
  p_idempotency_key text default null::text,
  p_accepted_nightly_rate_clp integer default null::integer
)
returns table(
  out_reservation_id bigint,
  out_code text,
  out_hold_expires_at timestamp with time zone,
  out_nightly_rate_clp integer,
  out_nights integer,
  out_total_price_clp integer
)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_type  text := lower(trim(coalesce(p_room_type,'')));
  v_name  text := trim(coalesce(p_full_name,''));
  v_email text := lower(trim(coalesce(p_email,'')));
  v_phone text := nullif(trim(coalesce(p_phone,'')),'');
  v_notes text := nullif(trim(coalesce(p_notes,'')),'');
  v_room  public.hostal_rooms%rowtype;
  v_guest_id bigint;
  v_code text;
  v_id bigint;
  v_hold timestamptz;
  v_idem text := nullif(trim(coalesce(p_idempotency_key,'')),'');
  v_nights integer;
  v_total integer;
  v_current_rate integer;
  v_retry_nights integer;
  v_retry_total integer;
begin
  if p_check_in is null or p_check_out is null or p_check_out <= p_check_in
     or p_check_in < (now() at time zone 'America/Santiago')::date then
    raise exception 'FECHAS_INVALIDAS';
  end if;
  if p_check_out - p_check_in > 30 then raise exception 'ESTADIA_MUY_LARGA'; end if;
  if v_type not in ('matrimonial','doble','triple','cuadruple') then raise exception 'TIPO_INVALIDO'; end if;
  if p_adults is null or p_adults < 1 or p_adults > 6
     or p_children is null or p_children < 0 or p_children > 6 then
    raise exception 'DATOS_INVALIDOS';
  end if;
  if length(v_name) < 3 or length(v_name) > 120
     or length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     or length(coalesce(v_phone,'')) > 30
     or length(coalesce(v_notes,'')) > 500
     or length(coalesce(p_client_ref,'')) > 64
     or length(coalesce(v_idem,'')) > 64
     or coalesce(p_hold_hours,48) not between 1 and 168 then
    raise exception 'DATOS_INVALIDOS';
  end if;
  -- Defensa en profundidad: el esquema Zod de la ruta ya exige un entero positivo antes de
  -- llegar aquí; esta función nunca confía solo en esa capa.
  if p_accepted_nightly_rate_clp is null or p_accepted_nightly_rate_clp <= 0 then
    raise exception 'TARIFA_NO_ACEPTADA';
  end if;

  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

  -- Reintento idempotente: devuelve el resultado YA CONGELADO de la solicitud original, sin
  -- volver a contrastar la tarifa vigente ni a contar límites.
  if v_idem is not null then
    select r.id, r.code, r.hold_expires_at, r.nights, r.total_price
      into v_id, v_code, v_hold, v_retry_nights, v_retry_total
    from public.hostal_reservations r
    where r.source_idempotency_key = v_idem;

    if found then
      return query select
        v_id, v_code, v_hold,
        case when v_retry_nights > 0 and v_retry_total is not null
             then v_retry_total / v_retry_nights else null end,
        v_retry_nights,
        v_retry_total;
      return;
    end if;
  end if;

  if p_client_ref is not null and (
       select count(*) from public.hostal_reservations
       where source = 'web' and source_reference = p_client_ref
         and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'DEMASIADAS_SOLICITUDES';
  end if;
  if (select count(*) from public.hostal_reservations r
        join public.hostal_guests g on g.id = r.guest_id
       where r.source = 'web' and lower(trim(g.email)) = v_email
         and r.created_at > now() - interval '24 hours') >= 3 then
    raise exception 'DEMASIADAS_SOLICITUDES';
  end if;
  if (select count(*) from public.hostal_reservations
       where source = 'web' and status = 'pending' and hold_expires_at > now()) >= 15 then
    raise exception 'DEMASIADAS_SOLICITUDES';
  end if;

  select f.* into v_room
  from public.hostal_free_rooms(p_check_in, p_check_out) f
  where lower(f.room_type) = v_type
    and (f.capacity_adults + f.capacity_children) >= (p_adults + p_children)
  order by (f.capacity_adults + f.capacity_children), f.sort_order, f.id
  limit 1;
  if not found then raise exception 'NO_DISPONIBLE'; end if;

  -- Tarifa vigente, leída DENTRO del candado global que ya serializa la creación pública, Y
  -- DENTRO del candado por tipo que comparte con las funciones administrativas de tarifa
  -- (Fase 5E, ver nota 3b más arriba): cierra la ventana frente a un alta, modificación o
  -- retiro de tarifa concurrente para el mismo tipo, justo antes de congelar nada.
  v_nights := p_check_out - p_check_in;
  perform pg_advisory_xact_lock(hashtext('hostal_public_rate:' || v_type));
  v_current_rate := public.hostal_public_rate_clp(v_type);
  if v_current_rate is null then
    raise exception 'TARIFA_PUBLICA_NO_CONFIGURADA';
  end if;
  if v_current_rate <> p_accepted_nightly_rate_clp then
    raise exception 'RATE_CHANGED'
      using detail = json_build_object(
        'nightly_rate_clp', v_current_rate,
        'nights', v_nights,
        'total_price_clp', v_current_rate * v_nights
      )::text;
  end if;
  v_total := v_current_rate * v_nights;

  select g.id into v_guest_id
  from public.hostal_guests g
  where g.is_active and lower(trim(g.email)) = v_email
    and lower(trim(g.full_name)) = lower(v_name)
  order by g.id limit 1;
  if v_guest_id is null then
    insert into public.hostal_guests (full_name, email, phone, is_active)
    values (v_name, v_email, v_phone, true)
    returning id into v_guest_id;
  end if;

  v_code := 'W' || to_char(now() at time zone 'America/Santiago','YYYYMMDDHH24MISS')
            || lpad((floor(random()*1000))::int::text, 3, '0');
  v_hold := now() + make_interval(hours => coalesce(p_hold_hours,48));

  insert into public.hostal_reservations
    (code, status, source, source_reference, channel_note, check_in, check_out, nights,
     adults, children, room_id, guest_id, total_price, notes, hold_expires_at, source_idempotency_key)
  values
    (v_code, 'pending', 'web', p_client_ref, 'Solicitud web pendiente de confirmación',
     p_check_in, p_check_out, v_nights,
     p_adults, p_children, v_room.id, v_guest_id, v_total, v_notes, v_hold, v_idem)
  returning id into v_id;

  return query select v_id, v_code, v_hold, v_current_rate, v_nights, v_total;
end $function$;

-- Re-afirmación EXPLÍCITA del cierre SEG-01/H-01: la nueva firma (con el parámetro adicional)
-- nunca queda accesible a public/anon/authenticated, solo a service_role.
revoke all on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text, integer) from public, anon, authenticated;
grant execute on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text, integer) to service_role;

commit;

-- ============================================================================
-- ROLLBACK (no se ejecuta como parte de esta migración; referencia para revertir manualmente
-- si esta migración llegara a aplicarse y hubiera que deshacerla).
--
-- CORREGIDO en Fase 5F (16-12-2026): la versión anterior de este bloque restauraba la función
-- de 20261125_idempotencia_solicitudes_web.sql (total_price SIEMPRE 0) — ese NO es el estado
-- real anterior a esta migración. El estado real, confirmado leyendo pg_get_functiondef en
-- vivo en testing (fswcpfscdanufxqlubut) el 16-12-2026, es el de 20261216130000_lb_tar_01_
-- web67a_total_price.sql: firma de 12 parámetros, SIN tarifa aceptada ni candado por tipo,
-- pero YA con total_price calculado (tarifa vigente × noches, no 0). Este bloque restaura
-- EXACTAMENTE esa definición, tal como está instalada hoy — no una versión más antigua.
-- ============================================================================
-- begin;
--
-- drop function if exists public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text, integer);
--
-- create or replace function public.hostal_public_create_request(
--   p_check_in date,
--   p_check_out date,
--   p_room_type text,
--   p_adults integer,
--   p_children integer,
--   p_full_name text,
--   p_email text,
--   p_phone text,
--   p_notes text,
--   p_client_ref text default null::text,
--   p_hold_hours integer default 48,
--   p_idempotency_key text default null::text
-- )
-- returns table(out_reservation_id bigint, out_code text, out_hold_expires_at timestamp with time zone)
-- language plpgsql
-- security definer
-- set search_path to 'public'
-- as $function$
-- declare
--   v_type  text := lower(trim(coalesce(p_room_type,'')));
--   v_name  text := trim(coalesce(p_full_name,''));
--   v_email text := lower(trim(coalesce(p_email,'')));
--   v_phone text := nullif(trim(coalesce(p_phone,'')),'');
--   v_notes text := nullif(trim(coalesce(p_notes,'')),'');
--   v_room  public.hostal_rooms%rowtype;
--   v_guest_id bigint;
--   v_code text;
--   v_id bigint;
--   v_hold timestamptz;
--   v_idem text := nullif(trim(coalesce(p_idempotency_key,'')),'');
--   v_nightly_rate integer;
--   v_total_price integer;
-- begin
--   if p_check_in is null or p_check_out is null or p_check_out <= p_check_in
--      or p_check_in < (now() at time zone 'America/Santiago')::date then
--     raise exception 'FECHAS_INVALIDAS';
--   end if;
--   if p_check_out - p_check_in > 30 then raise exception 'ESTADIA_MUY_LARGA'; end if;
--   if v_type not in ('matrimonial','doble','triple','cuadruple') then raise exception 'TIPO_INVALIDO'; end if;
--   if p_adults is null or p_adults < 1 or p_adults > 6
--      or p_children is null or p_children < 0 or p_children > 6 then
--     raise exception 'DATOS_INVALIDOS';
--   end if;
--   if length(v_name) < 3 or length(v_name) > 120
--      or length(v_email) > 160 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
--      or length(coalesce(v_phone,'')) > 30
--      or length(coalesce(v_notes,'')) > 500
--      or length(coalesce(p_client_ref,'')) > 64
--      or length(coalesce(v_idem,'')) > 64
--      or coalesce(p_hold_hours,48) not between 1 and 168 then
--     raise exception 'DATOS_INVALIDOS';
--   end if;
--
--   perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
--
--   if v_idem is not null then
--     select r.id, r.code, r.hold_expires_at
--       into v_id, v_code, v_hold
--     from public.hostal_reservations r
--     where r.source_idempotency_key = v_idem;
--     if found then
--       return query select v_id, v_code, v_hold;
--       return;
--     end if;
--   end if;
--
--   if p_client_ref is not null and (
--        select count(*) from public.hostal_reservations
--        where source = 'web' and source_reference = p_client_ref
--          and created_at > now() - interval '1 hour') >= 5 then
--     raise exception 'DEMASIADAS_SOLICITUDES';
--   end if;
--   if (select count(*) from public.hostal_reservations r
--         join public.hostal_guests g on g.id = r.guest_id
--        where r.source = 'web' and lower(trim(g.email)) = v_email
--          and r.created_at > now() - interval '24 hours') >= 3 then
--     raise exception 'DEMASIADAS_SOLICITUDES';
--   end if;
--   if (select count(*) from public.hostal_reservations
--        where source = 'web' and status = 'pending' and hold_expires_at > now()) >= 15 then
--     raise exception 'DEMASIADAS_SOLICITUDES';
--   end if;
--
--   select f.* into v_room
--   from public.hostal_free_rooms(p_check_in, p_check_out) f
--   where lower(f.room_type) = v_type
--     and (f.capacity_adults + f.capacity_children) >= (p_adults + p_children)
--   order by (f.capacity_adults + f.capacity_children), f.sort_order, f.id
--   limit 1;
--   if not found then raise exception 'NO_DISPONIBLE'; end if;
--
--   select g.id into v_guest_id
--   from public.hostal_guests g
--   where g.is_active and lower(trim(g.email)) = v_email
--     and lower(trim(g.full_name)) = lower(v_name)
--   order by g.id limit 1;
--   if v_guest_id is null then
--     insert into public.hostal_guests (full_name, email, phone, is_active)
--     values (v_name, v_email, v_phone, true)
--     returning id into v_guest_id;
--   end if;
--
--   v_code := 'W' || to_char(now() at time zone 'America/Santiago','YYYYMMDDHH24MISS')
--             || lpad((floor(random()*1000))::int::text, 3, '0');
--   v_hold := now() + make_interval(hours => coalesce(p_hold_hours,48));
--
--   v_nightly_rate := public.hostal_public_rate_clp(v_type);
--   v_total_price := case when v_nightly_rate is not null then v_nightly_rate * (p_check_out - p_check_in) else null end;
--
--   insert into public.hostal_reservations
--     (code, status, source, source_reference, channel_note, check_in, check_out, nights,
--      adults, children, room_id, guest_id, total_price, notes, hold_expires_at, source_idempotency_key)
--   values
--     (v_code, 'pending', 'web', p_client_ref, 'Solicitud web pendiente de confirmación',
--      p_check_in, p_check_out, p_check_out - p_check_in,
--      p_adults, p_children, v_room.id, v_guest_id, v_total_price, v_notes, v_hold, v_idem)
--   returning id into v_id;
--
--   return query select v_id, v_code, v_hold;
-- end $function$;
--
-- revoke all on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text) from public, anon, authenticated;
-- grant execute on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text) to service_role;
--
-- commit;

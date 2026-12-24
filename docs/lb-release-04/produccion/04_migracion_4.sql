-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | MIGRACION 4 DE 4
-- Origen: supabase/migrations/20261216220000_web67a_fase5d_5e_tarifa_congelada.sql (cuerpo sin cambios).
-- Ejecutar el archivo COMPLETO, una sola vez. Si aparece un error, no se aplica nada: detenerse y avisar.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $guarda$ begin
  if to_regclass('public.hostal_public_rates') is null then raise exception 'STOP: falta la migracion 1'; end if;
  if (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request')<>1 or to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null or (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request') not like '%hostal_public_rate_clp%' then raise exception 'STOP: falta la migracion 2 o la 4 ya esta aplicada'; end if;
  if (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_admin_upsert_public_rate') not like '%pg_advisory%' then raise exception 'STOP: falta la migracion 3'; end if;
end $guarda$;

-- ===== inicio del cuerpo original =====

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

-- ===== fin del cuerpo original =====

do $guarda$ begin
  if (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request')<>1 or to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text,integer)') is null then raise exception 'STOP: firma final inesperada'; end if;
  if exists(select 1 from pg_proc p, unnest(array['anon','authenticated']) r where p.pronamespace='public'::regnamespace and p.proname in ('hostal_public_create_request','hostal_public_rate_clp','hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate') and has_function_privilege(r,p.oid,'execute')) then raise exception 'STOP: permiso publico inesperado'; end if;
end $guarda$;
commit;
select 'MIGRACION 4 DE 4: OK' as resultado;

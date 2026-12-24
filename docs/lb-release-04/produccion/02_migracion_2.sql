-- LB-RELEASE-04 | PRODUCCION uwvwxrjmbmpxvmjfltvr | MIGRACION 2 DE 4
-- Origen: supabase/migrations/20261216130000_lb_tar_01_web67a_total_price.sql (cuerpo sin cambios).
-- Ejecutar el archivo COMPLETO, una sola vez. Si aparece un error, no se aplica nada: detenerse y avisar.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $guarda$ begin
  if to_regclass('public.hostal_public_rates') is null then raise exception 'STOP: falta la migracion 1'; end if;
  if (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request')<>1 or to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null or (select md5(pg_get_functiondef(to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)')))) is distinct from '76603a59cbc24b2b83689004474a0159' then raise exception 'STOP: la migracion 2 ya esta aplicada o la funcion difiere'; end if;
end $guarda$;

-- ===== inicio del cuerpo original =====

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
  p_idempotency_key text default null::text
)
returns table(out_reservation_id bigint, out_code text, out_hold_expires_at timestamp with time zone)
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
  v_nightly_rate integer;
  v_total_price integer;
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

  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));

  -- Reintento idempotente: si ya existe una solicitud con esta misma clave, se devuelve
  -- tal cual (sin volver a contar límites ni crear nada nuevo).
  if v_idem is not null then
    select r.id, r.code, r.hold_expires_at
      into v_id, v_code, v_hold
    from public.hostal_reservations r
    where r.source_idempotency_key = v_idem;

    if found then
      return query select v_id, v_code, v_hold;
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

  -- LB-TAR-01/WEB-67A: precio real (tarifa pública vigente × noches), nunca un 0 fijo.
  -- Sin tarifa configurada para el tipo => total_price queda NULL (ausencia explícita).
  v_nightly_rate := public.hostal_public_rate_clp(v_type);
  v_total_price := case when v_nightly_rate is not null then v_nightly_rate * (p_check_out - p_check_in) else null end;

  insert into public.hostal_reservations
    (code, status, source, source_reference, channel_note, check_in, check_out, nights,
     adults, children, room_id, guest_id, total_price, notes, hold_expires_at, source_idempotency_key)
  values
    (v_code, 'pending', 'web', p_client_ref, 'Solicitud web pendiente de confirmación',
     p_check_in, p_check_out, p_check_out - p_check_in,
     p_adults, p_children, v_room.id, v_guest_id, v_total_price, v_notes, v_hold, v_idem)
  returning id into v_id;

  return query select v_id, v_code, v_hold;
end $function$;

-- Re-afirmación EXPLÍCITA del cierre SEG-01/H-01 (20261202230000_seg01_h01_revocar_ejecucion_rpc_
-- solicitudes_web.sql). CREATE OR REPLACE FUNCTION con la MISMA firma conserva automáticamente los
-- privilegios ya otorgados sobre la función (comportamiento documentado de PostgreSQL: el OID de la
-- función no cambia), por lo que esto no sería estrictamente necesario — pero se deja explícito,
-- sin depender de ese comportamiento implícito, para que quede acreditado en texto que esta
-- migración NO reabre el acceso público/anon/authenticated a hostal_public_create_request.
revoke all on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.hostal_public_create_request(date, date, text, integer, integer, text, text, text, text, text, integer, text) to service_role;

-- ===== fin del cuerpo original =====

do $guarda$ begin
  if (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request')<>1 or to_regprocedure('public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text)') is null or (select prosrc from pg_proc where pronamespace='public'::regnamespace and proname='hostal_public_create_request') not like '%hostal_public_rate_clp%' then raise exception 'STOP: resultado de la migracion 2 inesperado'; end if;
  if exists(select 1 from pg_proc p, unnest(array['anon','authenticated']) r where p.pronamespace='public'::regnamespace and p.proname in ('hostal_public_create_request','hostal_public_rate_clp','hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate') and has_function_privilege(r,p.oid,'execute')) then raise exception 'STOP: permiso publico inesperado'; end if;
end $guarda$;
commit;
select 'MIGRACION 2 DE 4: OK' as resultado;

-- Arnés de la BASE AISLADA (LB-COT-02). Reproduce el estado de producción relevante (solo lo necesario).
-- Fuentes: db/cotizador.sql y migraciones del repositorio (reales) + estructura de hostal_reservations/rooms/guests/users
-- consultada en SOLO LECTURA a producción + funciones hostal_free_rooms / hostal_public_create_request (copia del código).
-- Jamás debe ejecutarse contra Supabase: run.mjs exige localhost y una base llamada lbcot_test*.
\set ON_ERROR_STOP on

-- Roles estilo Supabase
do $$ begin
  if not exists (select from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- Tablas de apoyo (estructura de producción)
create table public.hostal_users (id bigint not null primary key, full_name text not null, email text not null, role text not null,
  is_active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), supabase_user_id uuid);
create table public.hostal_companies (id bigserial primary key, name text not null, discount_type text, discount_value numeric, is_active boolean not null default true);
create table public.hostal_rate_plans (id bigserial primary key);
create table public.hostal_rooms (id bigserial primary key, code text not null, name text not null, room_type text not null, annex text, floor smallint,
  status text not null, capacity_adults smallint not null, capacity_children smallint not null, default_rate numeric, currency text not null default 'CLP',
  notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), is_archived boolean not null default false, sort_order integer);
create table public.hostal_guests (id bigserial primary key, full_name text not null, first_name text, last_name text, phone text, email text,
  document_type text, document_number text, nationality text, company_id bigint references public.hostal_companies(id), notes text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), document_id text, country text, is_active boolean not null default true);
create table public.hostal_reservations (
  id bigserial primary key, code text not null unique, status text not null, source text, source_reference text, channel_note text,
  check_in date not null, check_out date not null, arrival_window text, nights integer, adults smallint not null, children smallint not null,
  room_id bigint references public.hostal_rooms(id), rate_plan_id bigint references public.hostal_rate_plans(id), primary_guest_id bigint,
  company_id bigint references public.hostal_companies(id), amount_total numeric default 0, currency text not null default 'CLP', amount_paid numeric default 0,
  balance_due numeric, policy_notes text, housekeeping_notes text, hold_expires_at timestamptz, created_by uuid, updated_by uuid,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), guest_name text, invoice_number text,
  invoice_status text default 'pending', invoice_date date, invoice_notes text, total_price numeric, notes text, company_name text, billing_status text,
  guest_id bigint references public.hostal_guests(id) on update cascade on delete set null, companions_json jsonb default '[]'::jsonb, arrival_time text,
  breakfast_time text, company_name_snapshot text, billing_type text default 'particular', discount_type_snapshot text, discount_value_snapshot numeric,
  credit_days_snapshot integer, fulfillment_type text not null default 'INTERNAL', external_lodging_name text, external_reference text, external_notes text,
  external_sale_total numeric, external_supplier_cost_total numeric, external_supplier_payment_status text not null default 'PENDING',
  external_supplier_invoice_ref text, source_idempotency_key text);
create unique index hostal_reservations_idempotency_key_uidx on public.hostal_reservations (source_idempotency_key) where source_idempotency_key is not null;
alter table public.hostal_reservations enable row level security;     -- producción: RLS activo y SIN políticas
alter table public.hostal_users enable row level security;
alter table public.hostal_rooms enable row level security;
alter table public.hostal_guests enable row level security;

-- Cotizador REAL (archivos del repositorio, ya aplicados en producción)
\i db/cotizador.sql
\i db/cotizador_discount_label.sql
\i supabase/migrations/20261127_quotes_notes.sql

-- Privilegios por defecto de Supabase (producción: authenticated con todo, anon sin nada sobre las tablas del cotizador)
grant all on all tables in schema public to authenticated, service_role;
grant all on all sequences in schema public to authenticated, service_role;

-- Disponibilidad y solicitud pública (copia del código de producción)
create or replace function public.hostal_free_rooms(p_check_in date, p_check_out date) returns setof public.hostal_rooms
language sql stable security definer set search_path to 'public' as $$
  select r.* from public.hostal_rooms r
  where r.is_archived = false and r.status not in ('archivada','fuera_servicio','mantenimiento')
    and lower(r.room_type) in ('matrimonial','doble','triple','cuadruple')
    and not exists (select 1 from public.hostal_reservations x where x.room_id = r.id
        and x.status not in ('cancelled','cancelada','rechazada','checked_out','salida')
        and not (x.status = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
        and x.check_in < p_check_out and p_check_in < x.check_out);
$$;
create or replace function public.hostal_public_create_request(p_check_in date, p_check_out date, p_room_type text, p_adults integer, p_children integer,
  p_full_name text, p_email text, p_phone text, p_notes text, p_client_ref text default null, p_hold_hours integer default 48, p_idempotency_key text default null)
returns table(out_reservation_id bigint, out_code text, out_hold_expires_at timestamptz)
language plpgsql security definer set search_path to 'public' as $$
declare v_type text := lower(trim(coalesce(p_room_type,''))); v_room public.hostal_rooms%rowtype; v_guest_id bigint; v_code text; v_id bigint; v_hold timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
  select f.* into v_room from public.hostal_free_rooms(p_check_in, p_check_out) f
   where lower(f.room_type) = v_type and (f.capacity_adults + f.capacity_children) >= (p_adults + p_children)
   order by (f.capacity_adults + f.capacity_children), f.sort_order, f.id limit 1;
  if not found then raise exception 'NO_DISPONIBLE'; end if;
  insert into public.hostal_guests (full_name, email, phone, is_active) values (trim(p_full_name), lower(trim(p_email)), p_phone, true) returning id into v_guest_id;
  v_code := 'W' || to_char(now() at time zone 'America/Santiago','YYYYMMDDHH24MISS') || lpad((floor(random()*1000))::int::text, 3, '0');
  v_hold := now() + make_interval(hours => coalesce(p_hold_hours,48));
  insert into public.hostal_reservations (code, status, source, source_reference, channel_note, check_in, check_out, nights, adults, children, room_id, guest_id, total_price, notes, hold_expires_at, source_idempotency_key)
  values (v_code, 'pending', 'web', p_client_ref, 'Solicitud web pendiente de confirmación', p_check_in, p_check_out, p_check_out - p_check_in, p_adults, p_children, v_room.id, v_guest_id, 0, p_notes, v_hold, p_idempotency_key)
  returning id into v_id;
  return query select v_id, v_code, v_hold;
end $$;

-- Datos FICTICIOS
insert into public.hostal_users (id, full_name, email, role, is_active, supabase_user_id) values
  (1, 'Super Ficticio',  'super@example.invalid', 'superadmin',   true,  '00000000-0000-0000-0000-000000000001'),
  (2, 'Recepcion Ficticia','recep@example.invalid','recepcion',   true,  '00000000-0000-0000-0000-000000000002'),
  (3, 'Housekeeping Fict.','hk@example.invalid',   'housekeeping',true,  '00000000-0000-0000-0000-000000000003'),
  (4, 'Inactivo Ficticio', 'off@example.invalid',  'recepcion',   false, '00000000-0000-0000-0000-000000000004');
insert into public.hostal_rooms (code, name, room_type, status, capacity_adults, capacity_children, sort_order) values
  ('101','Hab 101','doble','disponible',2,1,1), ('102','Hab 102','doble','disponible',2,1,2), ('103','Hab 103','doble','disponible',2,1,3),
  ('201','Hab 201','triple','disponible',3,1,4), ('301','Hab 301','cuadruple','disponible',4,1,5), ('401','Hab 401','matrimonial','disponible',2,1,6);
insert into public.hostal_guests (full_name, document_number) values ('Huesped Ficticio Uno','FICT-001'), ('Huesped Ficticio Dos','FICT-002'), ('Huesped Ficticio Tres','FICT-003');
insert into public.hostal_guests (full_name, document_number, is_active) values ('Huesped Inactivo','FICT-009', false);

-- Utilidades de prueba
create or replace function public.lb_assert(p_ok boolean, p_msg text) returns void language plpgsql as $$
begin if p_ok is not true then raise exception 'ASSERT FALLÓ: %', p_msg; end if; raise notice 'ok  - %', p_msg; end $$;
-- Ejecuta SQL y devuelve el SQLSTATE/mensaje del error ('' si no hubo)
create or replace function public.lb_err(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return ''; exception when others then return sqlstate || ':' || sqlerrm; end $$;
create table public.lb_ctx (k text primary key, v bigint);
grant all on public.lb_ctx to public;
-- Crea una cotización ficticia y la lleva por los estados legales hasta p_status (borrador -> enviada -> aceptada|rechazada|vencida)
create or replace function public.lb_quote(p_status text default 'borrador', p_valid date default null, p_in date default null, p_out date default null, p_lines jsonb default null, p_net int default 100000, p_total int default 119000)
returns bigint language plpgsql as $$
declare v_id bigint; begin
  insert into public.hostal_quotes (company_name, contact_email, check_in, check_out, lines, gross, net, iva, total, valid_until, status)
  values ('Empresa Ficticia S.A.', 'ana@example.invalid', coalesce(p_in, current_date + 30), coalesce(p_out, current_date + 33),
          coalesce(p_lines, '[{"occupancy":"doble","rooms":2,"nights":3}]'::jsonb), p_net, p_net, p_total - p_net, p_total, coalesce(p_valid, current_date + 10), 'borrador') returning id into v_id;
  if p_status <> 'borrador' then update public.hostal_quotes set status = 'enviada' where id = v_id; end if;
  if p_status not in ('borrador','enviada') then update public.hostal_quotes set status = p_status where id = v_id; end if;
  return v_id;
end $$;
create or replace function public.lb_set(p_k text, p_v bigint) returns void language sql as $$ insert into public.lb_ctx values (p_k, p_v) on conflict (k) do update set v = excluded.v $$;
create or replace function public.lb_get(p_k text) returns bigint language sql stable as $$ select v from public.lb_ctx where k = p_k $$;
create or replace function public.lb_h(p_t text) returns text language sql immutable as $$ select encode(sha256(convert_to(p_t, 'UTF8')), 'hex') $$;

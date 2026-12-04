-- LB-EMP-01A / LB-EMP-02A — Condiciones por empresa y control documental de salidas.
-- PROPUESTA (NO aplicada en producción). Serie propia «E»: es INDEPENDIENTE de las migraciones 02 y 03 de LB-COT-02.
--   · Depende SOLO de tablas que ya existen en producción: hostal_companies y hostal_reservations (+ el esquema público).
--   · No toca hostal_quotes ni sus RPC, ni el trigger de inventario, ni la política de RLS de SEG-03B.
--   · Puede aplicarse antes, después o sin las migraciones 02/03 (la suite aislada la prueba en las tres posiciones).
-- Todo es aditivo y reversible (ver E01_rollback.sql). Idempotente donde es razonable (if not exists / or replace).
--
-- EJECUCIÓN: transaccional (begin … commit). Si cualquier sentencia falla, no queda NADA aplicado.
--
-- Principios
--   · Tablas NUEVAS con RLS activo y SIN políticas; sin privilegios para anon/authenticated; service_role solo lee.
--     Toda escritura pasa por RPC SECURITY DEFINER ejecutables únicamente por service_role (el servidor de Next).
--   · La configuración de la empresa vive en tablas separadas de hostal_companies (esa tabla conserva su política
--     «authenticated using (true)» histórica y NO se modifica aquí; no se reabre PostgREST).
--   · Cada operación conserva SU copia de las condiciones (hostal_reservation_doc_terms): cambiar la empresa después
--     no altera una operación ya acordada. Las reservas anteriores a la activación NO tienen copia = «histórica sin revisar»
--     y no generan alertas hasta que alguien las incorpore explícitamente.
--   · Los documentos son REFERENCIAS estructuradas (sin archivos). Registrar un documento NO marca la reserva como facturada
--     ni toca invoice_status, pagos ni montos. Una cotización no es un tipo de documento: nunca satisface un requisito.

begin;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 1. Condiciones por empresa (por id; nunca por nombre)
-- ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.hostal_company_terms (
  company_id             bigint primary key references public.hostal_companies(id) on delete cascade,
  internal_quote         boolean not null default false,   -- genera cotización interna para sus reservas (se usa en la siguiente intervención)
  send_quote_to_client   boolean not null default false,   -- se le envía cotización comercial
  direct_booking         boolean not null default false,   -- reserva directa sin cotización previa
  pending_roster_allowed boolean not null default false,   -- nómina pendiente autorizada (SOLO se registra; no habilita conversión sin titular todavía)
  ceco_required          boolean not null default false,   -- exige CECO (centro de costo)
  ceco_mode              text    not null default 'reserva' check (ceco_mode in ('reserva','pasajero')), -- 'reserva': basta un CECO vigente; 'pasajero': un CECO por cada pasajero identificado
  doc_tracking           boolean not null default false,   -- seguimiento documental de salida
  notes                  text,
  version                integer not null default 1,
  updated_at             timestamptz not null default now(),
  updated_by             text,
  constraint hostal_company_terms_notes_len check (notes is null or char_length(notes) <= 500)
);

-- Documentos comerciales requeridos: GRUPOS. Todos los grupos deben cumplirse (Y); dentro de un grupo basta uno (O).
--   «OC» = un grupo [oc];  «OC o HES» = un grupo [oc,hes];  «OC y HES» = dos grupos [oc],[hes].
create table if not exists public.hostal_company_doc_groups (
  company_id bigint   not null references public.hostal_companies(id) on delete cascade,
  group_no   smallint not null check (group_no between 1 and 5),
  doc_kind   text     not null check (doc_kind in ('oc','hes','confirmacion_empresa','constancia_alojamiento','otro_respaldo')),
  primary key (company_id, group_no, doc_kind)
);

create table if not exists public.hostal_company_terms_log (
  id         bigserial primary key,
  company_id bigint not null,
  version    integer not null,
  snapshot   jsonb  not null,
  actor_ref  text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------------------------------------------------------
-- 2. Copia de las condiciones por reserva (operación)
-- ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.hostal_reservation_doc_terms (
  reservation_id        bigint primary key references public.hostal_reservations(id) on delete cascade,
  company_id            bigint not null references public.hostal_companies(id),
  origin                text   not null check (origin in ('alta','cambio_empresa','revision_historica','incorporacion_vigente')),
  tracking              boolean not null,
  ceco_required         boolean not null,
  ceco_mode             text   not null default 'reserva' check (ceco_mode in ('reserva','pasajero')),
  required_groups       jsonb  not null default '[]'::jsonb,        -- [["oc","hes"],["confirmacion_empresa"]]
  company_terms_version integer,
  snapshot_at           timestamptz not null default now(),
  snapshot_by           text,
  adjusted_at           timestamptz,
  adjusted_by           text,
  adjust_reason         text,
  constraint hostal_rdt_groups_shape check (jsonb_typeof(required_groups) = 'array')
);
create index if not exists hostal_rdt_company_idx on public.hostal_reservation_doc_terms (company_id);

-- ---------------------------------------------------------------------------------------------------------------------------
-- 3. Referencias documentales
-- ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.hostal_doc_refs (
  id             bigserial primary key,
  reservation_id bigint not null references public.hostal_reservations(id) on delete cascade,
  guest_id       bigint references public.hostal_guests(id) on delete set null,   -- alcance opcional por pasajero (p. ej. CECO por persona)
  company_id     bigint references public.hostal_companies(id),
  kind           text not null check (kind in ('oc','hes','ceco','factura','boleta','constancia_alojamiento','guia_despacho_externa','confirmacion_empresa','otro_respaldo')),
  category       text generated always as (case
                    when kind in ('oc','hes','confirmacion_empresa','otro_respaldo') then 'autorizacion_comercial'
                    when kind = 'ceco' then 'centro_costo'
                    when kind = 'constancia_alojamiento' then 'respaldo_administrativo'
                    else 'tributario' end) stored,
  reference      text not null,
  doc_date       date,
  origin         text not null check (origin in ('empresa','hostal','tributario_externo')),
  status         text not null default 'vigente' check (status in ('vigente','invalidado')),
  notes          text,
  created_by     text,
  created_at     timestamptz not null default now(),
  invalidated_at timestamptz,
  invalidated_by text,
  invalid_reason text,
  constraint hostal_doc_refs_ref_len   check (char_length(btrim(reference)) between 1 and 80),
  constraint hostal_doc_refs_notes_len check (notes is null or char_length(notes) <= 500),
  constraint hostal_doc_refs_origin_ok check (
    (category = 'tributario' and origin = 'tributario_externo')
    or (category <> 'tributario' and origin <> 'tributario_externo')),
  constraint hostal_doc_refs_invalid_ok check ((status = 'vigente') = (invalidated_at is null))
);
create index if not exists hostal_doc_refs_res_idx on public.hostal_doc_refs (reservation_id) where status = 'vigente';
-- Sin duplicados: misma reserva, EMPRESA, tipo, referencia (sin distinguir mayúsculas/espacios) y alcance. La empresa forma parte de la clave:
-- una referencia de la empresa anterior no impide registrar la equivalente legítima de la nueva (la anterior se conserva).
create unique index if not exists hostal_doc_refs_dedup_uidx on public.hostal_doc_refs
  (reservation_id, coalesce(company_id, 0), kind, lower(btrim(reference)), coalesce(guest_id, 0)) where status = 'vigente';

-- ---------------------------------------------------------------------------------------------------------------------------
-- 4. Historial append-only (sin FK a propósito: sobrevive aunque se elimine la reserva)
-- ---------------------------------------------------------------------------------------------------------------------------
create table if not exists public.hostal_emp_events (
  id             bigserial primary key,
  reservation_id bigint,
  company_id     bigint,
  event          text not null check (event in ('terms_snapshot','terms_adjusted','historical_incorporated','ref_added','ref_invalidated','checkout_review','verificacion_pendiente','verificacion_resuelta','company_change_pending','company_change_resolved','reservation_deleted','historical_entry')),
  actor_ref      text,
  detail         jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now()
);
create index if not exists hostal_emp_events_res_idx on public.hostal_emp_events (reservation_id, id);

create or replace function public.hostal_emp_events_append_only() returns trigger language plpgsql as $$
begin raise exception 'hostal_emp_events es append-only' using errcode = '42501'; end $$;
drop trigger if exists hostal_emp_events_no_change   on public.hostal_emp_events;
drop trigger if exists hostal_emp_events_no_truncate on public.hostal_emp_events;
create trigger hostal_emp_events_no_change   before update or delete on public.hostal_emp_events for each row execute function public.hostal_emp_events_append_only();
create trigger hostal_emp_events_no_truncate before truncate         on public.hostal_emp_events for each statement execute function public.hostal_emp_events_append_only();

-- ---------------------------------------------------------------------------------------------------------------------------
-- 5. Seguridad de las tablas
-- ---------------------------------------------------------------------------------------------------------------------------
alter table public.hostal_company_terms        enable row level security;
alter table public.hostal_company_doc_groups   enable row level security;
alter table public.hostal_company_terms_log    enable row level security;
alter table public.hostal_reservation_doc_terms enable row level security;
alter table public.hostal_doc_refs             enable row level security;
alter table public.hostal_emp_events           enable row level security;
revoke all on table public.hostal_company_terms, public.hostal_company_doc_groups, public.hostal_company_terms_log,
  public.hostal_reservation_doc_terms, public.hostal_doc_refs, public.hostal_emp_events from anon, authenticated, public;
revoke all on sequence public.hostal_company_terms_log_id_seq, public.hostal_doc_refs_id_seq, public.hostal_emp_events_id_seq from anon, authenticated, public;
grant select on table public.hostal_company_terms, public.hostal_company_doc_groups, public.hostal_company_terms_log,
  public.hostal_reservation_doc_terms, public.hostal_doc_refs, public.hostal_emp_events to service_role;
revoke insert, update, delete, truncate on table public.hostal_company_terms, public.hostal_company_doc_groups, public.hostal_company_terms_log,
  public.hostal_reservation_doc_terms, public.hostal_doc_refs, public.hostal_emp_events from service_role;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 6. Funciones internas
-- ---------------------------------------------------------------------------------------------------------------------------
-- ¿Una reserva es un servicio efectivo del hostal? (excluye cancelaciones, rechazos, bloqueos, pendientes y derivaciones externas)
-- Equivalencia heredada RESPALDADA por el sistema existente: «salida» = checked_out (overlap.ts y hostal_free_rooms las tratan igual: estadía terminada que no ocupa habitación).
-- «reservada» y «confirmada» NO se asumen equivalentes a confirmed (ningún módulo los interpreta); en producción todas sus estadías ya terminaron y no se normalizan datos.
create or replace function public.hostal_emp_is_service(p_status text, p_fulfillment text) returns boolean
language sql immutable as $$ select p_status in ('confirmed','checked_in','checked_out','salida') and coalesce(p_fulfillment,'INTERNAL') = 'INTERNAL' $$;

-- Valida y normaliza grupos: array de arrays de tipos permitidos, sin repetir, máx. 5 grupos de 5.
create or replace function public.hostal_emp_clean_groups(p_groups jsonb) returns jsonb
language plpgsql immutable as $$
declare g jsonb; k text; out jsonb := '[]'::jsonb; seen text[]; grp jsonb;
begin
  if p_groups is null then return out; end if;
  if jsonb_typeof(p_groups) <> 'array' or jsonb_array_length(p_groups) > 5 then raise exception 'GRUPOS_INVALIDOS' using errcode = '22023'; end if;
  for g in select * from jsonb_array_elements(p_groups) loop
    if jsonb_typeof(g) <> 'array' or jsonb_array_length(g) = 0 or jsonb_array_length(g) > 5 then raise exception 'GRUPOS_INVALIDOS' using errcode = '22023'; end if;
    grp := '[]'::jsonb; seen := '{}';
    for k in select jsonb_array_elements_text(g) loop
      if k not in ('oc','hes','confirmacion_empresa','constancia_alojamiento','otro_respaldo') then raise exception 'GRUPOS_INVALIDOS' using errcode = '22023'; end if;
      if k = any(seen) then raise exception 'GRUPOS_INVALIDOS' using errcode = '22023'; end if;
      seen := seen || k; grp := grp || to_jsonb(k);
    end loop;
    out := out || jsonb_build_array(grp);
  end loop;
  return out;
end $$;

-- Grupos requeridos por una empresa, como jsonb ordenado.
create or replace function public.hostal_emp_company_groups(p_company_id bigint) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(g.kinds order by g.group_no), '[]'::jsonb)
  from (select group_no, jsonb_agg(doc_kind order by doc_kind) kinds from public.hostal_company_doc_groups where company_id = p_company_id group by group_no) g $$;

-- Evaluación ÚNICA de lo que falta en una reserva (la usan el tablero, la ficha y la comprobación de check-out).
--  tracked          : la operación tiene copia de condiciones con seguimiento activo
--  commercial_missing: grupos sin cumplir (cada uno es la lista de alternativas aceptadas)
--  ceco_missing     : exige CECO y no hay ninguno vigente
--  tax_pending      : situación tributaria, SEPARADA (invoice_status distinto de 'invoiced'); informativa
create or replace function public.hostal_emp_missing(p_reservation_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t public.hostal_reservation_doc_terms; r public.hostal_reservations; miss jsonb := '[]'::jsonb; g jsonb; ok boolean; ceco boolean := false;
        v_tax boolean; v_review boolean := false; v_mode text := 'reserva'; v_guests jsonb := '[]'::jsonb; v_unid int := 0; v_orph int := 0;
        v_app bigint[]; v_cov bigint[]; v_none jsonb; v_named int := 0;
begin
  select * into r from public.hostal_reservations where id = p_reservation_id;
  v_none := jsonb_build_object('tracked', false, 'company_review', false, 'commercial_missing', '[]'::jsonb, 'ceco_missing', false, 'ceco_mode', 'reserva',
                               'ceco_missing_guests', '[]'::jsonb, 'ceco_unidentified', 0, 'ceco_orphan_refs', 0, 'tax_pending', false, 'invoice_status', null);
  if not found then return v_none; end if;
  v_tax := coalesce(r.invoice_status,'pending') <> 'invoiced';
  select * into t from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id;
  if not found or not t.tracking then
    return v_none || jsonb_build_object('tax_pending', v_tax, 'invoice_status', coalesce(r.invoice_status,'pending'));
  end if;
  -- Las condiciones son las de OTRA empresa (la reserva cambió de empresa y hay documentos de por medio): nada de lo registrado
  -- satisface a la empresa actualmente responsable hasta que alguien lo resuelva explícitamente (hostal_emp_resolve_company_change).
  v_review := t.company_id is distinct from r.company_id;
  for g in select * from jsonb_array_elements(t.required_groups) loop
    select (not v_review) and exists (select 1 from public.hostal_doc_refs d where d.reservation_id = p_reservation_id and d.status = 'vigente'
                    and d.company_id = t.company_id and d.kind in (select jsonb_array_elements_text(g))) into ok;
    if not ok then miss := miss || jsonb_build_array(g); end if;
  end loop;
  if t.ceco_required then
    v_mode := t.ceco_mode;
    -- Pasajeros IDENTIFICADOS de la reserva: el titular y los acompañantes con guest_id. Nunca se vincula por nombre.
    select array_agg(distinct x) into v_app from (
      select r.guest_id as x where r.guest_id is not null
      union
      select (c ->> 'guest_id')::bigint from jsonb_array_elements(case when jsonb_typeof(r.companions_json) = 'array' then r.companions_json else '[]'::jsonb end) c
       where c ->> 'guest_id' ~ '^[0-9]+$') a;
    v_app := coalesce(v_app, '{}');
    select count(*) into v_orph from public.hostal_doc_refs d where d.reservation_id = p_reservation_id and d.status = 'vigente' and d.kind = 'ceco'
       and d.guest_id is not null and d.guest_id <> all (v_app);
    if v_mode = 'pasajero' then
      -- Ocupantes DECLARADOS (adultos + niños): a cada uno corresponde un CECO. Los que no tienen registro individual quedan como «sin identificar»
      -- y el requisito NO se da por cumplido mientras falten (cubre habitaciones dobles/triples con ocupantes declarados pero sin ficha).
      select count(*) into v_named from jsonb_array_elements(case when jsonb_typeof(r.companions_json) = 'array' then r.companions_json else '[]'::jsonb end) c
       where coalesce(c ->> 'guest_id','') !~ '^[0-9]+$' and nullif(btrim(coalesce(c ->> 'name','')),'') is not null;
      v_unid := greatest(coalesce(r.adults,0) + coalesce(r.children,0) - coalesce(array_length(v_app,1),0), v_named + case when r.guest_id is null then 1 else 0 end, 0);
      select array_agg(distinct d.guest_id) into v_cov from public.hostal_doc_refs d where d.reservation_id = p_reservation_id and d.status = 'vigente'
         and d.kind = 'ceco' and d.guest_id is not null and d.company_id = t.company_id;
      v_cov := case when v_review then '{}'::bigint[] else coalesce(v_cov, '{}') end;
      select coalesce(jsonb_agg(a order by a), '[]'::jsonb) into v_guests from unnest(v_app) a where a <> all (v_cov);
      ceco := jsonb_array_length(v_guests) > 0 or v_unid > 0;
    else
      -- CECO común de la reserva: sirve uno sin pasajero asociado o de un pasajero ACTUAL; el de quien ya no pertenece a la reserva (huérfano) no basta.
      select v_review or not exists (select 1 from public.hostal_doc_refs d where d.reservation_id = p_reservation_id and d.status = 'vigente' and d.kind = 'ceco'
         and d.company_id = t.company_id and (d.guest_id is null or d.guest_id = any (v_app))) into ceco;
    end if;
  end if;
  return jsonb_build_object('tracked', true, 'company_review', v_review, 'commercial_missing', miss, 'ceco_missing', ceco, 'ceco_mode', v_mode,
     'ceco_missing_guests', v_guests, 'ceco_unidentified', v_unid, 'ceco_orphan_refs', v_orph, 'tax_pending', v_tax, 'invoice_status', coalesce(r.invoice_status,'pending'));
end $$;

create or replace function public.hostal_emp_has_missing(p jsonb) returns boolean
language sql immutable as $$ select (p->>'tracked')::boolean and (coalesce((p->>'company_review')::boolean, false) or jsonb_array_length(p->'commercial_missing') > 0 or (p->>'ceco_missing')::boolean) $$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 7. Copia automática de condiciones al crear la reserva (o al cambiar de empresa)
-- ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.hostal_emp_snapshot_reservation(p_reservation_id bigint, p_origin text, p_actor text default null) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations; ct public.hostal_company_terms; grp jsonb;
begin
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found or r.company_id is null or coalesce(r.fulfillment_type,'INTERNAL') <> 'INTERNAL' then return false; end if;
  select * into ct from public.hostal_company_terms where company_id = r.company_id;
  if not found or not ct.doc_tracking then return false; end if;
  grp := public.hostal_emp_company_groups(r.company_id);
  insert into public.hostal_reservation_doc_terms (reservation_id, company_id, origin, tracking, ceco_required, ceco_mode, required_groups, company_terms_version, snapshot_by)
  values (p_reservation_id, r.company_id, p_origin, true, ct.ceco_required, ct.ceco_mode, grp, ct.version, p_actor)
  on conflict (reservation_id) do nothing;
  if not found then return false; end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, case when p_origin in ('revision_historica','incorporacion_vigente') then 'historical_incorporated' else 'terms_snapshot' end, p_actor,
          jsonb_build_object('origin', p_origin, 'ceco_required', ct.ceco_required, 'ceco_mode', ct.ceco_mode, 'required_groups', grp, 'company_terms_version', ct.version));
  return true;
end $$;

create or replace function public.hostal_emp_snapshot_trg() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare ex public.hostal_reservation_doc_terms; v_refs boolean;
begin
  if tg_op = 'INSERT' then
    if new.company_id is not null then perform public.hostal_emp_snapshot_reservation(new.id, 'alta', 'sistema'); end if;
    return new;
  end if;
  if new.company_id is not distinct from old.company_id then return new; end if;
  select * into ex from public.hostal_reservation_doc_terms where reservation_id = new.id;
  if not found then
    if new.company_id is not null and new.check_out >= current_date then perform public.hostal_emp_snapshot_reservation(new.id, 'cambio_empresa', 'sistema'); end if;
    return new;
  end if;
  if ex.company_id is not distinct from new.company_id then
    -- volvió a la empresa de las condiciones guardadas: la revisión (si la había) se resuelve sola
    insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
    values (new.id, new.company_id, 'company_change_resolved', 'sistema', jsonb_build_object('action', 'empresa_restituida', 'from_company_id', old.company_id, 'to_company_id', new.company_id));
    return new;
  end if;
  select exists (select 1 from public.hostal_doc_refs d where d.reservation_id = new.id and d.status = 'vigente') into v_refs;
  if (not v_refs and new.check_out >= current_date) or not ex.tracking then
    -- sin documentos vigentes (o sin seguimiento) y operación no finalizada: se rehace con las condiciones de la nueva empresa; se conserva la copia anterior en el historial
    delete from public.hostal_reservation_doc_terms where reservation_id = new.id;
    insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
    values (new.id, new.company_id, 'company_change_resolved', 'sistema', jsonb_build_object('action', 'condiciones_rehechas', 'from_company_id', old.company_id, 'to_company_id', new.company_id,
            'previous_terms', jsonb_build_object('company_id', ex.company_id, 'tracking', ex.tracking, 'ceco_required', ex.ceco_required, 'ceco_mode', ex.ceco_mode, 'required_groups', ex.required_groups)));
    if new.company_id is not null then perform public.hostal_emp_snapshot_reservation(new.id, 'cambio_empresa', 'sistema'); end if;
  else
    -- hay documentos de la empresa anterior (o la estadía ya terminó): NO se borra ni se reasigna nada; queda «revisión de cambio de empresa pendiente»
    insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
    values (new.id, new.company_id, 'company_change_pending', 'sistema', jsonb_build_object('from_company_id', old.company_id, 'to_company_id', new.company_id, 'terms_company_id', ex.company_id));
  end if;
  return new;
end $$;
drop trigger if exists hostal_emp_snapshot_ins on public.hostal_reservations;
drop trigger if exists hostal_emp_snapshot_upd on public.hostal_reservations;
create trigger hostal_emp_snapshot_ins after insert on public.hostal_reservations for each row execute function public.hostal_emp_snapshot_trg();
create trigger hostal_emp_snapshot_upd after update of company_id on public.hostal_reservations for each row execute function public.hostal_emp_snapshot_trg();

-- Eliminar una reserva borra (por cascada) sus referencias vigentes y su copia de condiciones: antes de eso se ARCHIVA todo en el historial
-- append-only (que no tiene FK), para no perder evidencia administrativa. No bloquea la eliminación (el flujo actual no cambia).
create or replace function public.hostal_emp_archive_on_delete_trg() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_terms jsonb; v_refs jsonb;
begin
  select to_jsonb(t) into v_terms from public.hostal_reservation_doc_terms t where t.reservation_id = old.id;
  select coalesce(jsonb_agg(to_jsonb(d) - 'category' order by d.id), '[]'::jsonb) into v_refs from public.hostal_doc_refs d where d.reservation_id = old.id;
  if v_terms is not null or jsonb_array_length(v_refs) > 0 then
    insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
    values (old.id, old.company_id, 'reservation_deleted', 'sistema',
            jsonb_build_object('code', old.code, 'status', old.status, 'check_in', old.check_in, 'check_out', old.check_out, 'invoice_status', old.invoice_status, 'terms', v_terms, 'refs', v_refs));
  end if;
  return old;
end $$;
drop trigger if exists hostal_emp_archive_del on public.hostal_reservations;
create trigger hostal_emp_archive_del before delete on public.hostal_reservations for each row execute function public.hostal_emp_archive_on_delete_trg();

-- ---------------------------------------------------------------------------------------------------------------------------
-- 8. RPC (solo service_role). Todas validan en el servidor; el actor lo entrega el servidor (nunca el navegador).
-- ---------------------------------------------------------------------------------------------------------------------------
-- 8.1 Configuración de la empresa
create or replace function public.hostal_emp_set_company_terms(p_company_id bigint, p_terms jsonb, p_groups jsonb, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare b text[] := array['internal_quote','send_quote_to_client','direct_booking','pending_roster_allowed','ceco_required','doc_tracking']; k text; groups jsonb; ver integer; n text;
        v_it boolean; v_sq boolean; v_db boolean; v_pr boolean; v_cz boolean; v_dt boolean; v_cm text;
begin
  perform 1 from public.hostal_companies where id = p_company_id for update;
  if not found then raise exception 'EMPRESA_NO_EXISTE' using errcode = 'P0002'; end if;
  if p_terms is null or jsonb_typeof(p_terms) <> 'object' then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(p_terms) loop
    if k <> all (b || array['notes','ceco_mode']) then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  end loop;
  foreach k in array b loop
    if p_terms ? k and jsonb_typeof(p_terms->k) <> 'boolean' then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  end loop;
  if p_terms ? 'notes' and jsonb_typeof(p_terms->'notes') not in ('string','null') then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  if p_terms ? 'ceco_mode' and (jsonb_typeof(p_terms->'ceco_mode') <> 'string' or p_terms->>'ceco_mode' not in ('reserva','pasajero')) then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  v_cm := coalesce(p_terms->>'ceco_mode', 'reserva');
  n := nullif(btrim(p_terms->>'notes'), '');
  if n is not null and char_length(n) > 500 then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  groups := public.hostal_emp_clean_groups(p_groups);
  v_it := coalesce((p_terms->>'internal_quote')::boolean, false);     v_sq := coalesce((p_terms->>'send_quote_to_client')::boolean, false);
  v_db := coalesce((p_terms->>'direct_booking')::boolean, false);     v_pr := coalesce((p_terms->>'pending_roster_allowed')::boolean, false);
  v_cz := coalesce((p_terms->>'ceco_required')::boolean, false);      v_dt := coalesce((p_terms->>'doc_tracking')::boolean, false);
  -- coherencia: requisitos documentales solo tienen efecto con seguimiento activo
  if not v_dt and (v_cz or jsonb_array_length(groups) > 0) then raise exception 'REQUISITOS_SIN_SEGUIMIENTO' using errcode = '22023'; end if;
  insert into public.hostal_company_terms as ct (company_id, internal_quote, send_quote_to_client, direct_booking, pending_roster_allowed, ceco_required, ceco_mode, doc_tracking, notes, updated_by)
  values (p_company_id, v_it, v_sq, v_db, v_pr, v_cz, v_cm, v_dt, n, p_actor)
  on conflict (company_id) do update set internal_quote = excluded.internal_quote, send_quote_to_client = excluded.send_quote_to_client,
    direct_booking = excluded.direct_booking, pending_roster_allowed = excluded.pending_roster_allowed, ceco_required = excluded.ceco_required, ceco_mode = excluded.ceco_mode,
    doc_tracking = excluded.doc_tracking, notes = excluded.notes, version = ct.version + 1, updated_at = now(), updated_by = excluded.updated_by
  returning version into ver;
  delete from public.hostal_company_doc_groups where company_id = p_company_id;
  insert into public.hostal_company_doc_groups (company_id, group_no, doc_kind)
    select p_company_id, g.ord::smallint, k.kind from jsonb_array_elements(groups) with ordinality g(val, ord), jsonb_array_elements_text(g.val) k(kind);
  insert into public.hostal_company_terms_log (company_id, version, snapshot, actor_ref)
  values (p_company_id, ver, jsonb_build_object('terms', p_terms, 'groups', groups), p_actor);
  return jsonb_build_object('version', ver, 'groups', groups);
end $$;

-- 8.2 Registrar una referencia documental
create or replace function public.hostal_emp_add_doc_ref(p_reservation_id bigint, p_kind text, p_reference text, p_doc_date date, p_origin text,
  p_guest_id bigint default null, p_notes text default null, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations; tt public.hostal_reservation_doc_terms; v_id bigint; v_ref text := btrim(coalesce(p_reference,'')); v_cat text; v_org text := p_origin; v_notes text := nullif(btrim(coalesce(p_notes,'')),'');
begin
  perform pg_advisory_xact_lock(hashtext('hostal_emp_doc'), (p_reservation_id % 2147483647)::int);
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  if r.status in ('cancelled','cancelada','rechazada','blocked') then raise exception 'RESERVA_NO_APLICA' using errcode = '22023'; end if;
  select * into tt from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id;
  if found and tt.tracking and tt.company_id is distinct from r.company_id then raise exception 'REVISION_EMPRESA_PENDIENTE' using errcode = '22023'; end if;
  if p_kind is null or p_kind not in ('oc','hes','ceco','factura','boleta','constancia_alojamiento','guia_despacho_externa','confirmacion_empresa','otro_respaldo') then raise exception 'TIPO_INVALIDO' using errcode = '22023'; end if;
  if char_length(v_ref) = 0 or char_length(v_ref) > 80 then raise exception 'REFERENCIA_INVALIDA' using errcode = '22023'; end if;
  if v_notes is not null and char_length(v_notes) > 500 then raise exception 'REFERENCIA_INVALIDA' using errcode = '22023'; end if;
  if p_doc_date is not null and (p_doc_date > current_date + 1 or p_doc_date < date '2020-01-01') then raise exception 'FECHA_INVALIDA' using errcode = '22023'; end if;
  v_cat := case when p_kind in ('factura','boleta','guia_despacho_externa') then 'tributario' else 'otro' end;
  -- procedencia coherente con el tipo
  if v_org is null then
    v_org := case when v_cat = 'tributario' then 'tributario_externo' when p_kind = 'constancia_alojamiento' then 'hostal' else 'empresa' end;
  end if;
  if (v_cat = 'tributario') <> (v_org = 'tributario_externo') or v_org not in ('empresa','hostal','tributario_externo') then raise exception 'PROCEDENCIA_INVALIDA' using errcode = '22023'; end if;
  if p_kind in ('oc','hes','ceco','confirmacion_empresa') and v_org <> 'empresa' then raise exception 'PROCEDENCIA_INVALIDA' using errcode = '22023'; end if;
  if p_kind = 'constancia_alojamiento' and v_org <> 'hostal' then raise exception 'PROCEDENCIA_INVALIDA' using errcode = '22023'; end if;
  -- alcance por pasajero: solo el titular o un acompañante identificado de ESTA reserva
  if p_guest_id is not null and not (p_guest_id = r.guest_id or exists (
       select 1 from jsonb_array_elements(case when jsonb_typeof(r.companions_json) = 'array' then r.companions_json else '[]'::jsonb end) c
        where c ->> 'guest_id' ~ '^[0-9]+$' and (c ->> 'guest_id')::bigint = p_guest_id)) then raise exception 'PASAJERO_NO_PERTENECE' using errcode = '22023'; end if;
  begin
    insert into public.hostal_doc_refs (reservation_id, guest_id, company_id, kind, reference, doc_date, origin, notes, created_by)
    values (p_reservation_id, p_guest_id, r.company_id, p_kind, v_ref, coalesce(p_doc_date, current_date), v_org, v_notes, p_actor) returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('result', 'duplicada');
  end;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, 'ref_added', p_actor, jsonb_build_object('ref_id', v_id, 'kind', p_kind, 'reference', v_ref, 'guest_id', p_guest_id, 'origin', v_org));
  return jsonb_build_object('result', 'creada', 'id', v_id);
end $$;

-- 8.3 Invalidar (reactiva la alerta si el requisito vuelve a quedar sin cubrir)
create or replace function public.hostal_emp_invalidate_doc_ref(p_ref_id bigint, p_reason text, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.hostal_doc_refs; v_reason text := btrim(coalesce(p_reason,''));
begin
  select * into d from public.hostal_doc_refs where id = p_ref_id for update;
  if not found then raise exception 'DOCUMENTO_NO_EXISTE' using errcode = 'P0002'; end if;
  if char_length(v_reason) < 5 or char_length(v_reason) > 300 then raise exception 'MOTIVO_INVALIDO' using errcode = '22023'; end if;
  if d.status = 'invalidado' then return jsonb_build_object('result', 'ya_invalidado', 'reservation_id', d.reservation_id); end if;
  update public.hostal_doc_refs set status = 'invalidado', invalidated_at = now(), invalidated_by = p_actor, invalid_reason = v_reason where id = p_ref_id;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (d.reservation_id, d.company_id, 'ref_invalidated', p_actor, jsonb_build_object('ref_id', p_ref_id, 'kind', d.kind, 'reference', d.reference, 'reason', v_reason));
  return jsonb_build_object('result', 'invalidado', 'reservation_id', d.reservation_id);
end $$;

-- 8.4 Ajuste JUSTIFICADO de los requisitos de UNA operación (no cambia la empresa ni otras operaciones)
create or replace function public.hostal_emp_adjust_reservation_terms(p_reservation_id bigint, p_tracking boolean, p_ceco_required boolean, p_groups jsonb, p_reason text, p_actor text default null, p_ceco_mode text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.hostal_reservation_doc_terms; v_reason text := btrim(coalesce(p_reason,'')); groups jsonb; v_cm text;
begin
  select * into t from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id for update;
  if not found then raise exception 'SIN_CONDICIONES' using errcode = 'P0002'; end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 300 then raise exception 'MOTIVO_INVALIDO' using errcode = '22023'; end if;
  if p_tracking is null or p_ceco_required is null then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  if p_ceco_mode is not null and p_ceco_mode not in ('reserva','pasajero') then raise exception 'TERMINOS_INVALIDOS' using errcode = '22023'; end if;
  v_cm := coalesce(p_ceco_mode, t.ceco_mode);
  groups := public.hostal_emp_clean_groups(p_groups);
  update public.hostal_reservation_doc_terms set tracking = p_tracking, ceco_required = p_ceco_required, ceco_mode = v_cm, required_groups = groups,
         adjusted_at = now(), adjusted_by = p_actor, adjust_reason = v_reason where reservation_id = p_reservation_id;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, t.company_id, 'terms_adjusted', p_actor, jsonb_build_object('reason', v_reason,
     'before', jsonb_build_object('tracking', t.tracking, 'ceco_required', t.ceco_required, 'ceco_mode', t.ceco_mode, 'required_groups', t.required_groups),
     'after',  jsonb_build_object('tracking', p_tracking, 'ceco_required', p_ceco_required, 'ceco_mode', v_cm, 'required_groups', groups)));
  return jsonb_build_object('result', 'ajustado');
end $$;

-- 8.5 Incorporar una reserva anterior a la activación (revisión histórica explícita; usa las condiciones ACTUALES de la empresa)
create or replace function public.hostal_emp_incorporate_historical(p_reservation_id bigint, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations;
begin
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  if exists (select 1 from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id) then return jsonb_build_object('result', 'ya_incorporada'); end if;
  if not public.hostal_emp_is_service(r.status, r.fulfillment_type) then raise exception 'RESERVA_NO_APLICA' using errcode = '22023'; end if;
  if public.hostal_emp_snapshot_reservation(p_reservation_id, 'revision_historica', p_actor) then return jsonb_build_object('result', 'incorporada'); end if;
  return jsonb_build_object('result', 'empresa_sin_seguimiento');
end $$;

-- 8.5b Resolver EXPLÍCITAMENTE el cambio de empresa de una reserva con documentos (revisión pendiente).
--   nuevas_condiciones : la reserva adopta las condiciones de la empresa actual; los documentos anteriores se CONSERVAN con su empresa original y dejan de satisfacer requisitos.
--   sin_seguimiento    : la operación queda sin seguimiento documental (excepción justificada; la autoriza solo el superadministrador en la API).
create or replace function public.hostal_emp_resolve_company_change(p_reservation_id bigint, p_action text, p_reason text, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.hostal_reservation_doc_terms; r public.hostal_reservations; ct public.hostal_company_terms; v_reason text := btrim(coalesce(p_reason,'')); grp jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('hostal_emp_doc'), (p_reservation_id % 2147483647)::int);
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  select * into t from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id for update;
  if not found then raise exception 'SIN_CONDICIONES' using errcode = 'P0002'; end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 300 then raise exception 'MOTIVO_INVALIDO' using errcode = '22023'; end if;
  if not t.tracking or t.company_id is not distinct from r.company_id then return jsonb_build_object('result', 'sin_revision'); end if;
  if p_action = 'nuevas_condiciones' then
    if r.company_id is null then raise exception 'EMPRESA_SIN_SEGUIMIENTO' using errcode = '22023'; end if;
    select * into ct from public.hostal_company_terms where company_id = r.company_id;
    if not found or not ct.doc_tracking then raise exception 'EMPRESA_SIN_SEGUIMIENTO' using errcode = '22023'; end if;
    grp := public.hostal_emp_company_groups(r.company_id);
    update public.hostal_reservation_doc_terms set company_id = r.company_id, origin = 'cambio_empresa', tracking = true, ceco_required = ct.ceco_required, ceco_mode = ct.ceco_mode,
           required_groups = grp, company_terms_version = ct.version, snapshot_at = now(), snapshot_by = p_actor, adjusted_at = null, adjusted_by = null, adjust_reason = null
     where reservation_id = p_reservation_id;
  elsif p_action = 'sin_seguimiento' then
    update public.hostal_reservation_doc_terms set tracking = false, adjusted_at = now(), adjusted_by = p_actor, adjust_reason = v_reason where reservation_id = p_reservation_id;
  else
    raise exception 'ACCION_INVALIDA' using errcode = '22023';
  end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, 'company_change_resolved', p_actor, jsonb_build_object('action', p_action, 'reason', v_reason, 'from_company_id', t.company_id, 'to_company_id', r.company_id,
          'previous_terms', jsonb_build_object('tracking', t.tracking, 'ceco_required', t.ceco_required, 'ceco_mode', t.ceco_mode, 'required_groups', t.required_groups)));
  return jsonb_build_object('result', 'resuelto', 'action', p_action);
end $$;

-- 8.5c Incorporación SUPERVISADA de las estadías vigentes de una empresa ya configurada.
--   Alcance: operaciones INTERNAL sin copia de condiciones, de esa empresa, que siguen en curso (alojados: checked_in) o por llegar (confirmed con salida >= hoy).
--   NO incluye historia finalizada. No marca ningún documento como recibido. Se confirma con la cantidad que el usuario vio (si cambió, no se aplica).
create or replace function public.hostal_emp_incorporation_scope(p_company_id bigint) returns table (reservation_id bigint, code text, status text, check_in date, check_out date, room_code text, guest_name text)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id, x.code, x.status, x.check_in, x.check_out, rm.code, g.full_name
  from public.hostal_reservations x
  join public.hostal_company_terms ct on ct.company_id = x.company_id and ct.doc_tracking
  left join public.hostal_rooms rm on rm.id = x.room_id
  left join public.hostal_guests g on g.id = x.guest_id
  where x.company_id = p_company_id and coalesce(x.fulfillment_type,'INTERNAL') = 'INTERNAL'
    and (x.status = 'checked_in' or (x.status = 'confirmed' and x.check_out >= current_date))
    and not exists (select 1 from public.hostal_reservation_doc_terms t where t.reservation_id = x.id)
  order by x.check_in, x.id
$$;

create or replace function public.hostal_emp_incorporate_current(p_company_id bigint, p_expected integer, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ct public.hostal_company_terms; ids bigint[]; v_id bigint; v_n integer := 0;
begin
  perform 1 from public.hostal_companies where id = p_company_id for update;
  if not found then raise exception 'EMPRESA_NO_EXISTE' using errcode = 'P0002'; end if;
  select * into ct from public.hostal_company_terms where company_id = p_company_id;
  if not found or not ct.doc_tracking then raise exception 'EMPRESA_SIN_SEGUIMIENTO' using errcode = '22023'; end if;
  select coalesce(array_agg(s.reservation_id order by s.reservation_id), '{}') into ids from public.hostal_emp_incorporation_scope(p_company_id) s;
  if p_expected is null or p_expected <> coalesce(array_length(ids, 1), 0) then raise exception 'ALCANCE_CAMBIO' using errcode = '22023'; end if;
  foreach v_id in array ids loop
    if public.hostal_emp_snapshot_reservation(v_id, 'incorporacion_vigente', p_actor) then v_n := v_n + 1; end if;
  end loop;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (null, p_company_id, 'historical_incorporated', p_actor, jsonb_build_object('batch', true, 'origin', 'incorporacion_vigente', 'count', v_n, 'company_terms_version', ct.version));
  return jsonb_build_object('result', 'incorporadas', 'count', v_n);
end $$;

-- 8.6 Comprobación documental previa al check-out (la exige el servidor ANTES de cambiar el estado)
--   completo           : sin pendientes (o sin seguimiento) → continuar
--   requiere_revision  : hay pendientes y falta la revisión explícita/observación → NO continuar
--   revisado           : hay pendientes y quedó registrada la revisión con observación → continuar (la alerta permanece)
create or replace function public.hostal_emp_checkout_review(p_reservation_id bigint, p_acknowledged boolean, p_justification text, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m jsonb := public.hostal_emp_missing(p_reservation_id); v_j text := btrim(coalesce(p_justification,'')); r public.hostal_reservations;
begin
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  if not public.hostal_emp_has_missing(m) then
    perform public.hostal_emp_resolve_verification(p_reservation_id, r.company_id, m, p_actor);
    return jsonb_build_object('result', 'completo', 'missing', m);
  end if;
  if p_acknowledged is not true or char_length(v_j) < 10 or char_length(v_j) > 300 then
    return jsonb_build_object('result', 'requiere_revision', 'missing', m);
  end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, 'checkout_review', p_actor, jsonb_build_object('missing', m, 'justification', v_j));
  perform public.hostal_emp_resolve_verification(p_reservation_id, r.company_id, m, p_actor);
  return jsonb_build_object('result', 'revisado', 'missing', m);
end $$;

-- 8.5d Ingreso EXPLÍCITO y trazable de una estadía histórica ya finalizada (reserva creada directamente en checked_out): motivo y usuario en el historial.
--   No bloquea nada ni marca documentos: si la empresa tiene seguimiento, la reserva queda con su copia de condiciones y su alerta de «retirado» normal.
create or replace function public.hostal_emp_record_historical_entry(p_reservation_id bigint, p_reason text, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations; v_reason text := btrim(coalesce(p_reason,''));
begin
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  if char_length(v_reason) < 10 or char_length(v_reason) > 300 then raise exception 'MOTIVO_INVALIDO' using errcode = '22023'; end if;
  -- Respaldo de la validación del servidor: solo estadías cuya salida es ANTERIOR a hoy (hora de Magallanes). Salidas de hoy o futuras usan el check-out normal.
  if r.check_out >= (now() at time zone 'America/Punta_Arenas')::date then raise exception 'HISTORICO_NO_APLICA' using errcode = '22023'; end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, 'historical_entry', p_actor, jsonb_build_object('reason', v_reason, 'status', r.status, 'check_in', r.check_in, 'check_out', r.check_out));
  return jsonb_build_object('result', 'registrado');
end $$;

-- 8.6b Cobertura del control: cuántas empresas y reservas están realmente bajo seguimiento (evita que «0 pendientes» parezca «todo revisado»).
create or replace function public.hostal_emp_coverage() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'companies_tracking', (select count(*) from public.hostal_company_terms where doc_tracking),
    'reservations_open', (select count(*) from public.hostal_reservation_doc_terms t join public.hostal_reservations x on x.id = t.reservation_id
                           where t.tracking and x.status in ('confirmed','checked_in') and coalesce(x.fulfillment_type,'INTERNAL') = 'INTERNAL'),
    'reservations_total', (select count(*) from public.hostal_reservation_doc_terms t join public.hostal_reservations x on x.id = t.reservation_id
                            where t.tracking and public.hostal_emp_is_service(x.status, x.fulfillment_type)))
$$;

-- 8.7 Tablero: reservas con documentación pendiente (el cálculo de horas se hace en el servidor con la zona horaria del hostal)
--   p_horizon: fecha máxima de salida a considerar (hoy + 2 días); incluye TODAS las ya vencidas/retiradas sin resolver.
create or replace function public.hostal_emp_doc_control(p_horizon date, p_limit integer default 1000, p_offset integer default 0) returns table (
  reservation_id bigint, code text, status text, check_in date, check_out date, room_code text, company_id bigint, company_name text,
  guest_name text, commercial_missing jsonb, ceco_missing boolean, company_review boolean, tax_pending boolean, invoice_status text, ceco_mode text,
  ceco_missing_guests jsonb, ceco_unidentified integer, terms_origin text, adjusted boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id, x.code, x.status, x.check_in, x.check_out, rm.code, x.company_id, coalesce(c.name, x.company_name_snapshot), g.full_name,
         mm.m->'commercial_missing', (mm.m->>'ceco_missing')::boolean, (mm.m->>'company_review')::boolean, (mm.m->>'tax_pending')::boolean, mm.m->>'invoice_status',
         mm.m->>'ceco_mode', mm.m->'ceco_missing_guests', (mm.m->>'ceco_unidentified')::integer, t.origin, t.adjusted_at is not null
  from public.hostal_reservation_doc_terms t
  join public.hostal_reservations x on x.id = t.reservation_id
  left join public.hostal_rooms rm on rm.id = x.room_id
  left join public.hostal_companies c on c.id = x.company_id
  left join public.hostal_guests g on g.id = x.guest_id
  cross join lateral (select public.hostal_emp_missing(x.id) m) mm
  where t.tracking and public.hostal_emp_is_service(x.status, x.fulfillment_type)
    and ((x.check_out <= p_horizon and public.hostal_emp_has_missing(mm.m))                       -- documentación pendiente (comercial, CECO o cambio de empresa)
      or (x.status in ('checked_out','salida') and (mm.m->>'tax_pending')::boolean))                          -- facturación pendiente de una estadía finalizada (seguimiento administrativo independiente)
  order by x.check_out, x.id
  limit greatest(least(coalesce(p_limit, 1000), 5000), 1) offset greatest(coalesce(p_offset, 0), 0)
$$;

-- 8.8 Verificación documental PENDIENTE (el servidor no pudo comprobar la documentación al registrar el check-out).
--   Un fallo técnico NO equivale a documentación completa: el estado queda persistido en el historial append-only y se
--   reconstruye con el ÚLTIMO evento de la reserva (pendiente → resuelta). No hay tareas programadas: se resuelve al
--   comprobar de nuevo (hostal_emp_verify_pending) o al pasar por una comprobación de check-out exitosa.
create or replace function public.hostal_emp_ver_state(p_reservation_id bigint) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select e.event from public.hostal_emp_events e
   where e.reservation_id = p_reservation_id and e.event in ('verificacion_pendiente','verificacion_resuelta')
   order by e.id desc limit 1
$$;

create or replace function public.hostal_emp_resolve_verification(p_reservation_id bigint, p_company_id bigint, p_missing jsonb, p_actor text default null) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.hostal_emp_ver_state(p_reservation_id) is distinct from 'verificacion_pendiente' then return false; end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, p_company_id, 'verificacion_resuelta', p_actor, jsonb_build_object('missing', p_missing));
  return true;
end $$;

create or replace function public.hostal_emp_mark_verification_pending(p_reservation_id bigint, p_context text, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations; t public.hostal_reservation_doc_terms;
begin
  perform pg_advisory_xact_lock(hashtext('hostal_emp_ver'), (p_reservation_id % 2147483647)::int);
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  select * into t from public.hostal_reservation_doc_terms where reservation_id = p_reservation_id;
  -- sin condiciones guardadas (anterior a la activación) o sin seguimiento: no hay nada que verificar ni alertar
  if not found or not t.tracking or not public.hostal_emp_is_service(r.status, r.fulfillment_type) then return jsonb_build_object('result', 'no_aplica'); end if;
  if public.hostal_emp_ver_state(p_reservation_id) = 'verificacion_pendiente' then return jsonb_build_object('result', 'ya_pendiente'); end if;
  insert into public.hostal_emp_events (reservation_id, company_id, event, actor_ref, detail)
  values (p_reservation_id, r.company_id, 'verificacion_pendiente', p_actor, jsonb_build_object('context', left(btrim(coalesce(p_context, '')), 200)));
  return jsonb_build_object('result', 'registrada');
end $$;

create or replace function public.hostal_emp_verify_pending(p_reservation_id bigint, p_actor text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.hostal_reservations; m jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('hostal_emp_ver'), (p_reservation_id % 2147483647)::int);
  select * into r from public.hostal_reservations where id = p_reservation_id;
  if not found then raise exception 'RESERVA_NO_EXISTE' using errcode = 'P0002'; end if;
  if public.hostal_emp_ver_state(p_reservation_id) is distinct from 'verificacion_pendiente' then return jsonb_build_object('result', 'sin_pendiente'); end if;
  m := public.hostal_emp_missing(p_reservation_id);
  perform public.hostal_emp_resolve_verification(p_reservation_id, r.company_id, m, p_actor);
  -- la verificación terminó: lo que falte (si algo) sigue como alerta documental normal
  return jsonb_build_object('result', 'verificada', 'missing', m);
end $$;

create or replace function public.hostal_emp_pending_verifications(p_limit integer default 1000, p_offset integer default 0) returns table (
  reservation_id bigint, code text, status text, check_in date, check_out date, room_code text, company_id bigint, company_name text,
  guest_name text, pending_since timestamptz, context text)
language sql stable security definer set search_path = public, pg_temp as $$
  select x.id, x.code, x.status, x.check_in, x.check_out, rm.code, x.company_id, coalesce(c.name, x.company_name_snapshot), g.full_name, e.created_at, e.detail ->> 'context'
  from (select distinct on (ev.reservation_id) ev.reservation_id, ev.event, ev.created_at, ev.detail
          from public.hostal_emp_events ev
         where ev.event in ('verificacion_pendiente','verificacion_resuelta') and ev.reservation_id is not null
         order by ev.reservation_id, ev.id desc) e
  join public.hostal_reservations x on x.id = e.reservation_id
  join public.hostal_reservation_doc_terms t on t.reservation_id = x.id and t.tracking
  left join public.hostal_rooms rm on rm.id = x.room_id
  left join public.hostal_companies c on c.id = x.company_id
  left join public.hostal_guests g on g.id = x.guest_id
  where e.event = 'verificacion_pendiente' and x.status in ('checked_out','salida')
  order by e.created_at, x.id
  limit greatest(least(coalesce(p_limit, 1000), 5000), 1) offset greatest(coalesce(p_offset, 0), 0)
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- 9. Permisos de las funciones: solo service_role
-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on function public.hostal_emp_events_append_only(), public.hostal_emp_snapshot_trg(), public.hostal_emp_archive_on_delete_trg(), public.hostal_emp_snapshot_reservation(bigint,text,text),
  public.hostal_emp_missing(bigint), public.hostal_emp_company_groups(bigint), public.hostal_emp_clean_groups(jsonb), public.hostal_emp_is_service(text,text),
  public.hostal_emp_has_missing(jsonb), public.hostal_emp_ver_state(bigint), public.hostal_emp_resolve_verification(bigint,bigint,jsonb,text) from public, anon, authenticated;
revoke all on function public.hostal_emp_set_company_terms(bigint,jsonb,jsonb,text), public.hostal_emp_add_doc_ref(bigint,text,text,date,text,bigint,text,text),
  public.hostal_emp_invalidate_doc_ref(bigint,text,text), public.hostal_emp_adjust_reservation_terms(bigint,boolean,boolean,jsonb,text,text,text),
  public.hostal_emp_incorporate_historical(bigint,text), public.hostal_emp_resolve_company_change(bigint,text,text,text),
  public.hostal_emp_incorporation_scope(bigint), public.hostal_emp_incorporate_current(bigint,integer,text),
  public.hostal_emp_record_historical_entry(bigint,text,text), public.hostal_emp_coverage(),
  public.hostal_emp_checkout_review(bigint,boolean,text,text), public.hostal_emp_doc_control(date,integer,integer),
  public.hostal_emp_mark_verification_pending(bigint,text,text), public.hostal_emp_verify_pending(bigint,text), public.hostal_emp_pending_verifications(integer,integer)
  from public, anon, authenticated;
-- En Supabase los privilegios por defecto del esquema public conceden EXECUTE a service_role sobre toda función nueva
-- (ALTER DEFAULT PRIVILEGES de postgres/supabase_admin). Revocar a PUBLIC/anon/authenticated NO lo retira: hay que revocarlo
-- expresamente. Las 8 funciones internas solo las invocan los triggers y las RPC SECURITY DEFINER (que corren como dueño).
revoke all on function public.hostal_emp_events_append_only(), public.hostal_emp_snapshot_trg(), public.hostal_emp_archive_on_delete_trg(), public.hostal_emp_snapshot_reservation(bigint,text,text),
  public.hostal_emp_company_groups(bigint), public.hostal_emp_clean_groups(jsonb), public.hostal_emp_ver_state(bigint), public.hostal_emp_resolve_verification(bigint,bigint,jsonb,text)
  from service_role;
grant execute on function public.hostal_emp_set_company_terms(bigint,jsonb,jsonb,text), public.hostal_emp_add_doc_ref(bigint,text,text,date,text,bigint,text,text),
  public.hostal_emp_invalidate_doc_ref(bigint,text,text), public.hostal_emp_adjust_reservation_terms(bigint,boolean,boolean,jsonb,text,text,text),
  public.hostal_emp_incorporate_historical(bigint,text), public.hostal_emp_resolve_company_change(bigint,text,text,text),
  public.hostal_emp_incorporation_scope(bigint), public.hostal_emp_incorporate_current(bigint,integer,text),
  public.hostal_emp_record_historical_entry(bigint,text,text), public.hostal_emp_coverage(),
  public.hostal_emp_checkout_review(bigint,boolean,text,text), public.hostal_emp_doc_control(date,integer,integer),
  public.hostal_emp_mark_verification_pending(bigint,text,text), public.hostal_emp_verify_pending(bigint,text), public.hostal_emp_pending_verifications(integer,integer),
  public.hostal_emp_missing(bigint), public.hostal_emp_has_missing(jsonb), public.hostal_emp_is_service(text,text) to service_role;   -- las tres últimas son funciones de solo lectura / puras

commit;

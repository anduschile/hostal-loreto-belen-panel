-- ============================================================================
-- LB-COT-02 · Migración 02: aceptación electrónica, historial y máquina de estados en la base.
-- ESTADO: PREPARADA, probada solo en una base aislada. NO aplicada en producción.
-- Dependencias: NO depende de la 01 para funcionar (se aplica sola); se recomienda aplicar la 01 ANTES porque cierra el acceso directo
-- por PostgREST a hostal_quotes, que esta migración no modifica. Las tablas nuevas ya nacen con REVOKE a anon/authenticated/public.
--
-- Qué hace
--   1. Columnas nuevas en hostal_quotes (estado de conversión, respuesta, origen de la aceptación).
--   2. Tabla hostal_quote_events: historial APPEND-ONLY (trigger impide UPDATE/DELETE/TRUNCATE).
--   3. Tabla hostal_quote_access_tokens: SOLO el hash del token, ligado a una versión y a un destinatario (hash).
--   4. Trigger de guarda en hostal_quotes: la máquina de estados y la inmutabilidad del contenido enviado valen para
--      TODOS los roles, incluido service_role (un error del servidor no puede saltarse las reglas).
--   5. RPC (solo service_role): emitir/reemplazar/revocar enlaces y registrar la decisión del cliente en UNA transacción.
--
-- Lo que NO hace: no genera reservas (migración 03), no envía correos, no toca otras tablas.
--
-- Semántica: la aceptación por enlace acredita la POSESIÓN del enlace enviado al destinatario, no la identidad de quien
-- responde. Se registra como `accepted_via = 'cliente'` con huellas (hash) de IP/agente. No es firma electrónica certificada.
-- ============================================================================
begin;

-- 1) Columnas nuevas ----------------------------------------------------------------------------------------------
alter table public.hostal_quotes
  add column if not exists conversion_status text   not null default 'sin_reservas',
  add column if not exists first_sent_at     timestamptz,
  add column if not exists responded_at      timestamptz,
  add column if not exists accepted_via      text,
  add column if not exists rejection_reason  text;

alter table public.hostal_quotes drop constraint if exists hostal_quotes_conversion_status_check;
alter table public.hostal_quotes add  constraint hostal_quotes_conversion_status_check
  check (conversion_status in ('sin_reservas','pendiente_asignacion','conflicto_disponibilidad','reservas_generadas'));
alter table public.hostal_quotes drop constraint if exists hostal_quotes_accepted_via_check;
alter table public.hostal_quotes add  constraint hostal_quotes_accepted_via_check check (accepted_via is null or accepted_via in ('cliente','recepcion'));
alter table public.hostal_quotes drop constraint if exists hostal_quotes_rejection_reason_len;
alter table public.hostal_quotes add  constraint hostal_quotes_rejection_reason_len check (rejection_reason is null or char_length(rejection_reason) <= 500);
-- Las cotizaciones aceptadas ANTES de este flujo quedan con accepted_via = NULL: nunca generan reservas retroactivas.

-- 2) Historial append-only ------------------------------------------------------------------------------------------
create table if not exists public.hostal_quote_events (
  id         bigserial primary key,
  quote_id   bigint not null references public.hostal_quotes(id) on delete restrict,
  type       text   not null check (type in ('enviada','reenviada','aceptada_recepcion','aceptada_cliente','rechazada_recepcion','rechazada_cliente',
                                             'vencida','conversion_pendiente','conversion_conflicto','conversion_completada','enlace_emitido','enlace_revocado',
                                             'notificacion_reclamada','notificacion_resultado')),
  actor      text   not null check (actor in ('recepcion','cliente','sistema')),
  actor_ref  text,                                   -- p. ej. id interno del usuario del panel (nunca datos del cliente)
  detail     jsonb  not null default '{}'::jsonb,    -- datos mínimos y no sensibles
  created_at timestamptz not null default now()
);
create index if not exists hostal_quote_events_quote_idx on public.hostal_quote_events(quote_id, created_at);
-- Un aviso por correo (cotización + tipo) se RECLAMA una sola vez: garantiza que repetir una solicitud no duplica correos.
create unique index if not exists hostal_quote_events_notification_claim_uq
  on public.hostal_quote_events (quote_id, (detail->>'kind')) where type = 'notificacion_reclamada';

create or replace function public.hostal_quote_events_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'HISTORIAL_INMUTABLE: hostal_quote_events es de solo inserción' using errcode = '42501';
end $$;
drop trigger if exists hostal_quote_events_no_change on public.hostal_quote_events;
create trigger hostal_quote_events_no_change before update or delete on public.hostal_quote_events
  for each row execute function public.hostal_quote_events_append_only();
drop trigger if exists hostal_quote_events_no_truncate on public.hostal_quote_events;
create trigger hostal_quote_events_no_truncate before truncate on public.hostal_quote_events
  for each statement execute function public.hostal_quote_events_append_only();

-- 3) Tokens de acceso (solo hash) -----------------------------------------------------------------------------------
create table if not exists public.hostal_quote_access_tokens (
  id             bigserial primary key,
  quote_id       bigint not null references public.hostal_quotes(id) on delete cascade,
  token_hash     text   not null unique check (token_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 (con pepper) del token; el token jamás se guarda
  version_hash   text   not null check (version_hash ~ '^[0-9a-f]{64}$'),        -- huella del contenido comercial aceptado
  recipient_hash text   not null check (recipient_hash ~ '^[0-9a-f]{64}$'),      -- huella del destinatario autorizado (no el correo)
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz,
  revoke_reason  text,
  used_at        timestamptz,
  created_by_ref text,
  confirmed_at   timestamptz                                                      -- el envío se confirmó (correo aceptado por el proveedor y registrado)
);
alter table public.hostal_quote_access_tokens add column if not exists confirmed_at timestamptz;
create index if not exists hostal_quote_tokens_quote_idx on public.hostal_quote_access_tokens(quote_id);

-- 4) Privilegios: nada para clientes; el servidor solo lee/inserta lo imprescindible ---------------------------------
alter table public.hostal_quote_events        enable row level security;
alter table public.hostal_quote_access_tokens enable row level security;
revoke all on table public.hostal_quote_events, public.hostal_quote_access_tokens from anon, authenticated, public;
revoke all on sequence public.hostal_quote_events_id_seq, public.hostal_quote_access_tokens_id_seq from anon, authenticated, public;
grant select, insert on table public.hostal_quote_events to service_role;
grant select         on table public.hostal_quote_access_tokens to service_role;   -- se escribe SOLO mediante las RPC
grant usage, select  on sequence public.hostal_quote_events_id_seq to service_role;

-- 5) Guarda de estado e inmutabilidad (vale para todos los roles) -------------------------------------------------
create or replace function public.hostal_quotes_guard() returns trigger
language plpgsql as $$
declare
  v_actor text := coalesce(nullif(current_setting('hostal.actor', true), ''), 'recepcion');
begin
  if tg_op = 'INSERT' then
    if new.status <> 'borrador' then raise exception 'ESTADO_INVALIDO: una cotización nace en borrador' using errcode = 'P0001'; end if;
    new.conversion_status := 'sin_reservas'; new.accepted_via := null; new.responded_at := null; new.rejection_reason := null; new.first_sent_at := null;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status <> 'borrador' then raise exception 'ESTADO_INVALIDO: solo se eliminan borradores' using errcode = 'P0001'; end if;
    if exists (select 1 from public.hostal_quote_access_tokens t where t.quote_id = old.id and t.revoked_at is null and t.confirmed_at is null and t.created_at > now() - interval '10 minutes') then
      raise exception 'ENVIO_EN_CURSO: el borrador se está enviando; no se elimina' using errcode = 'P0001';
    end if;
    return old;
  end if;

  -- UPDATE ------------------------------------------------------------------
  if new.id <> old.id or new.number <> old.number then raise exception 'ID_INMUTABLE' using errcode = 'P0001'; end if;

  -- ENVÍO EN CURSO: mientras un envío tiene su enlace emitido y sin confirmar (la aplicación está esperando al proveedor de
  -- correo), un borrador no puede cambiar sus condiciones: lo enviado debe coincidir EXACTAMENTE con la versión registrada.
  -- El bloqueo caduca a los 10 minutos (un proceso caído no deja la cotización bloqueada para siempre; su enlace, ligado a la
  -- versión anterior, deja de servir si el contenido cambia).
  if old.status = 'borrador' and new.status = old.status
     and (new.company_id, new.company_name, new.company_rut, new.contact_name, new.contact_email, new.check_in, new.check_out, new.lines, new.discount_type,
          new.discount_value, new.discount_label, new.gross, new.discount, new.net, new.iva, new.total, new.validity_days, new.valid_until, new.conditions)
        is distinct from
         (old.company_id, old.company_name, old.company_rut, old.contact_name, old.contact_email, old.check_in, old.check_out, old.lines, old.discount_type,
          old.discount_value, old.discount_label, old.gross, old.discount, old.net, old.iva, old.total, old.validity_days, old.valid_until, old.conditions)
     and exists (select 1 from public.hostal_quote_access_tokens t where t.quote_id = old.id and t.revoked_at is null and t.confirmed_at is null and t.created_at > now() - interval '10 minutes') then
    raise exception 'ENVIO_EN_CURSO: la cotización se está enviando; no se puede editar hasta que termine' using errcode = 'P0001';
  end if;

  if new.status <> old.status then
    if not ((old.status = 'borrador' and new.status = 'enviada')
         or (old.status = 'enviada'  and new.status in ('aceptada','rechazada','vencida'))) then
      raise exception 'TRANSICION_INVALIDA: % -> %', old.status, new.status using errcode = 'P0001';
    end if;
    if new.status = 'enviada' then new.first_sent_at := coalesce(old.first_sent_at, now()); end if;
    if new.status in ('aceptada','rechazada') then new.responded_at := coalesce(new.responded_at, now()); end if;
    if new.status = 'aceptada' then
      -- El origen lo decide SOLO el contexto de la RPC (GUC local a la transacción), nunca un valor enviado en el UPDATE.
      new.accepted_via := case when v_actor = 'cliente' then 'cliente' else 'recepcion' end;
      new.conversion_status := 'pendiente_asignacion';
    end if;
  end if;

  -- El contenido comercial queda CONGELADO desde el primer envío (lo que el cliente ve y acepta no cambia).
  -- Única excepción: al pasar borrador -> enviada se renueva valid_until (la vigencia corre desde el envío).
  if old.status <> 'borrador' then
    if (new.company_id, new.company_name, new.company_rut, new.check_in, new.check_out, new.lines, new.discount_type, new.discount_value,
        new.gross, new.discount, new.net, new.iva, new.total, new.validity_days, new.conditions)
       is distinct from
       (old.company_id, old.company_name, old.company_rut, old.check_in, old.check_out, old.lines, old.discount_type, old.discount_value,
        old.gross, old.discount, old.net, old.iva, old.total, old.validity_days, old.conditions)
       or new.valid_until is distinct from old.valid_until then
      raise exception 'CONTENIDO_CONGELADO: una cotización enviada no se edita; duplícala como nueva' using errcode = 'P0001';
    end if;
  end if;

  -- Campos de respuesta: se fijan UNA vez, por la transición.
  if (old.accepted_via is not null and new.accepted_via is distinct from old.accepted_via)
     or (old.responded_at is not null and new.responded_at is distinct from old.responded_at)
     or (old.rejection_reason is not null and new.rejection_reason is distinct from old.rejection_reason)
     or (old.first_sent_at is not null and new.first_sent_at is distinct from old.first_sent_at) then
    raise exception 'RESPUESTA_INMUTABLE' using errcode = 'P0001';
  end if;
  if new.status <> old.status and new.status <> 'aceptada' and new.accepted_via is distinct from old.accepted_via then
    raise exception 'ORIGEN_INVALIDO' using errcode = 'P0001';
  end if;
  if new.status = old.status and (new.accepted_via is distinct from old.accepted_via) then
    raise exception 'ORIGEN_INVALIDO' using errcode = 'P0001';
  end if;

  -- Conversión: solo desde una aceptación registrada por el flujo nuevo, y solo hacia adelante.
  if new.conversion_status <> old.conversion_status then
    if new.status <> 'aceptada' or new.accepted_via is null then
      raise exception 'CONVERSION_INVALIDA: solo una cotización aceptada por el flujo nuevo puede convertirse' using errcode = 'P0001';
    end if;
    if not ((old.conversion_status = 'sin_reservas'            and new.conversion_status = 'pendiente_asignacion')
         or (old.conversion_status = 'pendiente_asignacion'    and new.conversion_status in ('conflicto_disponibilidad','reservas_generadas'))
         or (old.conversion_status = 'conflicto_disponibilidad' and new.conversion_status in ('pendiente_asignacion','reservas_generadas'))) then
      raise exception 'CONVERSION_INVALIDA: % -> %', old.conversion_status, new.conversion_status using errcode = 'P0001';
    end if;
  end if;
  -- Marca de versión: cada escritura la renueva (la base, no el reloj de la aplicación). Las comprobaciones optimistas del envío
  -- y la edición comparan contra ella, de modo que dos escrituras sobre la misma versión nunca pasan ambas.
  new.updated_at := clock_timestamp();
  return new;
end $$;
drop trigger if exists hostal_quotes_guard_trg on public.hostal_quotes;
create trigger hostal_quotes_guard_trg before insert or update or delete on public.hostal_quotes
  for each row execute function public.hostal_quotes_guard();

-- El historial de DECISIONES no puede omitirse: lo escribe un trigger AFTER, en la misma transacción.
create or replace function public.hostal_quotes_log_decision() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor  text := coalesce(nullif(current_setting('hostal.actor', true), ''), 'recepcion');
  v_ref    text := nullif(current_setting('hostal.actor_ref', true), '');
  v_detail jsonb := coalesce(nullif(current_setting('hostal.event_detail', true), '')::jsonb, '{}'::jsonb);
  v_type   text;
begin
  if new.status = old.status then return null; end if;
  v_type := case new.status
    when 'aceptada'  then case when new.accepted_via = 'cliente' then 'aceptada_cliente' else 'aceptada_recepcion' end
    when 'rechazada' then case when v_actor = 'cliente' then 'rechazada_cliente' else 'rechazada_recepcion' end
    when 'vencida'   then 'vencida'
    else null end;
  if v_type is null then return null; end if;   -- 'enviada' / 'reenviada' los registra la aplicación con destinatario e id del proveedor
  if new.status = 'rechazada' and new.rejection_reason is not null then v_detail := v_detail || jsonb_build_object('has_reason', true); end if;
  insert into public.hostal_quote_events (quote_id, type, actor, actor_ref, detail)
  values (new.id, v_type, case when v_type = 'vencida' then 'sistema' when v_type like '%_cliente' then 'cliente' else 'recepcion' end, v_ref, v_detail);
  return null;
end $$;
drop trigger if exists hostal_quotes_log_decision_trg on public.hostal_quotes;
create trigger hostal_quotes_log_decision_trg after update of status on public.hostal_quotes
  for each row execute function public.hostal_quotes_log_decision();

-- 6) RPC (solo service_role) ----------------------------------------------------------------------------------------
-- Emite un enlace: devuelve el id del registro. Solo para borrador o enviada vigente.
-- (la firma ganó un parámetro: se elimina la anterior para no dejar dos sobrecargas)
drop function if exists public.hostal_quote_issue_link(bigint,text,text,text,timestamptz,text);
create or replace function public.hostal_quote_issue_link(
  p_quote_id bigint, p_token_hash text, p_version_hash text, p_recipient_hash text, p_expires_at timestamptz, p_actor_ref text default null,
  p_expected_updated_at timestamptz default null
) returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare q public.hostal_quotes%rowtype; v_id bigint; v_today date := (now() at time zone 'America/Santiago')::date;
begin
  select * into q from public.hostal_quotes where id = p_quote_id for update;
  if not found then raise exception 'COTIZACION_NO_ENCONTRADA' using errcode = 'P0001'; end if;
  if q.status not in ('borrador','enviada') then raise exception 'ESTADO_INVALIDO: no se emiten enlaces para una cotización %', q.status using errcode = 'P0001'; end if;
  -- El enlace se liga a LA VERSIÓN que el envío leyó y reservó: si la fila cambió desde entonces (edición, otro envío, respuesta), no se emite.
  if p_expected_updated_at is not null and q.updated_at is distinct from p_expected_updated_at then
    raise exception 'VERSION_CAMBIADA: la cotización cambió desde que se preparó el envío' using errcode = 'P0001';
  end if;
  -- Un solo envío a la vez: mientras otro tiene su enlace sin confirmar, este se detiene ANTES de que salga un correo.
  if exists (select 1 from public.hostal_quote_access_tokens t where t.quote_id = p_quote_id and t.revoked_at is null and t.confirmed_at is null and t.created_at > now() - interval '10 minutes') then
    raise exception 'ENVIO_EN_CURSO: ya hay un envío de esta cotización en curso' using errcode = 'P0001';
  end if;
  if q.status = 'enviada' and q.valid_until is not null and v_today > q.valid_until then raise exception 'COTIZACION_VENCIDA' using errcode = 'P0001'; end if;
  if q.check_in < v_today then raise exception 'ESTADIA_PASADA' using errcode = 'P0001'; end if;
  if p_expires_at <= now() then raise exception 'VENCIMIENTO_INVALIDO' using errcode = 'P0001'; end if;
  insert into public.hostal_quote_access_tokens (quote_id, token_hash, version_hash, recipient_hash, expires_at, created_by_ref)
  values (p_quote_id, p_token_hash, p_version_hash, p_recipient_hash, p_expires_at, p_actor_ref) returning id into v_id;
  return v_id;
end $$;

-- Revoca todos los enlaces de la cotización salvo `p_keep` (reemplazo tras un reenvío real). Devuelve cuántos revocó.
create or replace function public.hostal_quote_replace_links(p_quote_id bigint, p_keep bigint, p_reason text default 'reemplazado')
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  perform 1 from public.hostal_quotes where id = p_quote_id for update;
  -- El enlace conservado es el del envío confirmado: deja de estar «en curso».
  if p_keep is not null then
    update public.hostal_quote_access_tokens set confirmed_at = coalesce(confirmed_at, now()) where id = p_keep and quote_id = p_quote_id;
  end if;
  update public.hostal_quote_access_tokens set revoked_at = now(), revoke_reason = left(coalesce(p_reason,'reemplazado'), 80)
   where quote_id = p_quote_id and revoked_at is null and (p_keep is null or id <> p_keep);
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.hostal_quote_events (quote_id, type, actor, detail) values (p_quote_id, 'enlace_revocado', 'sistema', jsonb_build_object('count', n, 'reason', left(coalesce(p_reason,''), 80)));
  end if;
  return n;
end $$;

-- Revoca un enlace concreto (p. ej. el correo no salió). No deja evento: nunca llegó al cliente.
create or replace function public.hostal_quote_revoke_link(p_token_id bigint, p_reason text default 'no_enviado')
returns void language sql security definer set search_path = public, pg_temp as $$
  update public.hostal_quote_access_tokens set revoked_at = coalesce(revoked_at, now()), revoke_reason = left(coalesce(p_reason,'no_enviado'), 80) where id = p_token_id;
$$;

-- Decisión del cliente. UNA transacción: bloqueo de la cotización, validaciones, estado, uso del token y evento.
create or replace function public.hostal_quote_record_decision(
  p_token_hash text, p_version_hash text, p_decision text, p_reason text default null, p_origin jsonb default '{}'::jsonb, p_now timestamptz default now()
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t public.hostal_quote_access_tokens%rowtype; q public.hostal_quotes%rowtype;
  v_today date := (p_now at time zone 'America/Santiago')::date;
  v_reason text; v_origin jsonb;
begin
  if p_decision not in ('aceptar','rechazar') then return jsonb_build_object('result','invalida'); end if;
  select * into t from public.hostal_quote_access_tokens where token_hash = p_token_hash;
  if not found then return jsonb_build_object('result','invalida'); end if;

  -- Orden de bloqueo fijo: primero la cotización, luego el token (evita interbloqueos entre dos respuestas).
  select * into q from public.hostal_quotes where id = t.quote_id for update;
  select * into t from public.hostal_quote_access_tokens where id = t.id for update;

  if q.status in ('aceptada','rechazada') then
    return jsonb_build_object('result','ya_respondida','decision', case q.status when 'aceptada' then 'aceptar' else 'rechazar' end);
  end if;
  if t.revoked_at is not null then return jsonb_build_object('result','invalida'); end if;
  if t.version_hash <> p_version_hash then return jsonb_build_object('result','conflicto'); end if;
  if t.expires_at <= p_now then return jsonb_build_object('result','invalida'); end if;
  if t.used_at is not null or q.status <> 'enviada' then return jsonb_build_object('result','conflicto'); end if;
  if (q.valid_until is not null and v_today > q.valid_until) or q.check_in < v_today then return jsonb_build_object('result','vencida'); end if;

  v_reason := nullif(btrim(regexp_replace(coalesce(p_reason,''), '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', 'g')), '');
  v_reason := left(v_reason, 500);
  -- Solo claves permitidas y valores acotados en el detalle de origen (sin datos personales en claro)
  v_origin := jsonb_strip_nulls(jsonb_build_object(
    'via', 'enlace_correo',
    'ip_hash', left(p_origin->>'ip_hash', 64),
    'ua_hash', left(p_origin->>'ua_hash', 64),
    'token_id', t.id,
    'firma_electronica_certificada', false));

  perform set_config('hostal.actor', 'cliente', true);
  perform set_config('hostal.event_detail', v_origin::text, true);
  update public.hostal_quotes
     set status = case p_decision when 'aceptar' then 'aceptada' else 'rechazada' end,
         rejection_reason = case when p_decision = 'rechazar' then v_reason else null end,
         accepted_via = case when p_decision = 'aceptar' then 'cliente' else null end,
         updated_at = now()
   where id = q.id;
  update public.hostal_quote_access_tokens set used_at = p_now where id = t.id;
  return jsonb_build_object('result','registrada','decision',p_decision,'conversion', case p_decision when 'aceptar' then 'pendiente_asignacion' else 'sin_reservas' end);
end $$;

-- Cambio manual de estado de recepción con trazabilidad del usuario (opcional: reemplaza al UPDATE directo del repositorio).
create or replace function public.hostal_quote_set_status_manual(p_quote_id bigint, p_to text, p_actor_ref text default null)
returns public.hostal_quotes language plpgsql security definer set search_path = public, pg_temp as $$
declare q public.hostal_quotes%rowtype; v_today date := (now() at time zone 'America/Santiago')::date;
begin
  select * into q from public.hostal_quotes where id = p_quote_id for update;
  if not found then raise exception 'COTIZACION_NO_ENCONTRADA' using errcode = 'P0001'; end if;
  if q.status <> 'enviada' or p_to not in ('aceptada','rechazada','vencida') then raise exception 'TRANSICION_INVALIDA: % -> %', q.status, p_to using errcode = 'P0001'; end if;
  if p_to <> 'vencida' and ((q.valid_until is not null and v_today > q.valid_until) or q.check_in < v_today) then raise exception 'COTIZACION_VENCIDA' using errcode = 'P0001'; end if;
  perform set_config('hostal.actor', 'recepcion', true);
  perform set_config('hostal.actor_ref', coalesce(p_actor_ref, ''), true);
  update public.hostal_quotes set status = p_to, updated_at = now() where id = p_quote_id returning * into q;
  return q;
end $$;

-- Avisos por correo: reclamo atómico (una vez por cotización y tipo) y registro del resultado. No envían nada.
create or replace function public.hostal_quote_notification_claim(p_quote_id bigint, p_kind text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_n int;
begin
  if p_kind not in ('aceptacion_cliente','aceptacion_interna','rechazo_interna','reservas_cliente') then raise exception 'TIPO_INVALIDO' using errcode = 'P0001'; end if;
  insert into public.hostal_quote_events (quote_id, type, actor, detail)
  values (p_quote_id, 'notificacion_reclamada', 'sistema', jsonb_build_object('kind', p_kind))
  on conflict (quote_id, (detail->>'kind')) where type = 'notificacion_reclamada' do nothing;
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;

create or replace function public.hostal_quote_notification_result(p_quote_id bigint, p_kind text, p_result text, p_provider_id text default null, p_error text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_result not in ('enviado','simulado','fallido','omitido') then raise exception 'RESULTADO_INVALIDO' using errcode = 'P0001'; end if;
  insert into public.hostal_quote_events (quote_id, type, actor, detail)
  values (p_quote_id, 'notificacion_resultado', 'sistema', jsonb_build_object('kind', left(p_kind, 40), 'result', p_result, 'provider_message_id', left(p_provider_id, 80), 'error', left(p_error, 120)));
end $$;

-- Solo service_role puede ejecutar las RPC (nunca anon/authenticated/public)
-- Funciones de trigger: no son invocables como RPC (devuelven trigger), pero se retira EXECUTE por defecto igualmente (el disparo del trigger no lo necesita).
revoke all on function public.hostal_quote_events_append_only(), public.hostal_quotes_guard(), public.hostal_quotes_log_decision() from public, anon, authenticated;
revoke all on function public.hostal_quote_notification_claim(bigint,text) from public, anon, authenticated;
revoke all on function public.hostal_quote_notification_result(bigint,text,text,text,text) from public, anon, authenticated;
grant execute on function public.hostal_quote_notification_claim(bigint,text) to service_role;
grant execute on function public.hostal_quote_notification_result(bigint,text,text,text,text) to service_role;
revoke all on function public.hostal_quote_issue_link(bigint,text,text,text,timestamptz,text,timestamptz) from public, anon, authenticated;
revoke all on function public.hostal_quote_replace_links(bigint,bigint,text)                  from public, anon, authenticated;
revoke all on function public.hostal_quote_revoke_link(bigint,text)                           from public, anon, authenticated;
revoke all on function public.hostal_quote_record_decision(text,text,text,text,jsonb,timestamptz) from public, anon, authenticated;
revoke all on function public.hostal_quote_set_status_manual(bigint,text,text)                from public, anon, authenticated;
grant execute on function public.hostal_quote_issue_link(bigint,text,text,text,timestamptz,text,timestamptz) to service_role;
grant execute on function public.hostal_quote_replace_links(bigint,bigint,text)                  to service_role;
grant execute on function public.hostal_quote_revoke_link(bigint,text)                           to service_role;
grant execute on function public.hostal_quote_record_decision(text,text,text,text,jsonb,timestamptz) to service_role;
grant execute on function public.hostal_quote_set_status_manual(bigint,text,text)                to service_role;

commit;

-- ROLLBACK (solo en una base donde aún no haya datos de respuesta que conservar):
--   drop trigger hostal_quotes_log_decision_trg on public.hostal_quotes; drop trigger hostal_quotes_guard_trg on public.hostal_quotes;
--   drop function hostal_quotes_log_decision(), hostal_quotes_guard(), hostal_quote_issue_link(bigint,text,text,text,timestamptz,text,timestamptz),
--     hostal_quote_replace_links(bigint,bigint,text), hostal_quote_revoke_link(bigint,text), hostal_quote_record_decision(text,text,text,text,jsonb,timestamptz),
--     hostal_quote_set_status_manual(bigint,text,text), hostal_quote_events_append_only(), hostal_quote_notification_claim(bigint,text), hostal_quote_notification_result(bigint,text,text,text,text);
--   drop table hostal_quote_access_tokens, hostal_quote_events;
--   alter table hostal_quotes drop column conversion_status, drop column first_sent_at, drop column responded_at, drop column accepted_via, drop column rejection_reason;

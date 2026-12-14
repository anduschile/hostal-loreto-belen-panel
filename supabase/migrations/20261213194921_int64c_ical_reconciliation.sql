-- INT-64C. Propuesta LOCAL: no aplicada a Supabase remoto.
-- Reutiliza LB35/LB37B. Ninguna coincidencia por fechas confirma identidad.
-- Todo UID nuevo requiere clasificación antes de exportarse. La ocupación interna se conserva.
begin;
set local lock_timeout = '5s';
alter table public.hostal_ical_events
 add column if not exists propagation_confirmed boolean not null default false,
 add column if not exists resolution text not null default 'pending' check (resolution in ('pending','independent','linked','copy','released')),
 add column if not exists linked_reservation_id bigint references public.hostal_reservations(id) on delete restrict,
 add column if not exists copy_of_event_id bigint references public.hostal_ical_events(id) on delete restrict,
 add column if not exists issue text,
 add column if not exists review_version bigint not null default 0;
create index if not exists hostal_ical_events_linked_idx on public.hostal_ical_events(linked_reservation_id) where linked_reservation_id is not null;
create index if not exists hostal_ical_events_copy_idx on public.hostal_ical_events(copy_of_event_id) where copy_of_event_id is not null;
create table if not exists public.hostal_ical_review_log (
 id bigint generated always as identity primary key,
 event_id bigint not null,
 at timestamptz not null default now(),
 actor uuid,
 action text not null,
 details jsonb not null default '{}'::jsonb
);
create index if not exists hostal_ical_review_log_event_idx on public.hostal_ical_review_log(event_id,id);
alter table public.hostal_ical_review_log enable row level security;
revoke all on public.hostal_ical_review_log from public,anon,authenticated,service_role;
revoke all on sequence public.hostal_ical_review_log_id_seq from public,anon,authenticated,service_role;
grant select on public.hostal_ical_review_log to service_role;

-- Conserva el motor aprobado, inaccesible directamente desde la API.
do $$ begin
 if to_regprocedure('public.hostal_ical_apply_feed_lb37b(uuid,jsonb,text)') is null then
  alter function public.hostal_ical_apply_feed(uuid,jsonb,text) rename to hostal_ical_apply_feed_lb37b;
 end if;
end $$;
revoke execute on function public.hostal_ical_apply_feed_lb37b(uuid,jsonb,text) from public,anon,authenticated,service_role;

create or replace function public.hostal_ical_review_ready()
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$ select true $$;
revoke execute on function public.hostal_ical_review_ready() from public,anon,authenticated;
grant execute on function public.hostal_ical_review_ready() to service_role;

-- Se ejecuta bajo el candado compartido; solo escribe bloqueos creados por iCal, nunca la reserva administrativa.
create or replace function public.hostal_ical_refresh_integrity(p_room_id bigint)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare e record; r public.hostal_reservations%rowtype; root record;
 v_resolution text; v_issue text; v_cancel boolean; v_restore boolean;
 v_mark text := coalesce(current_setting('hostal.ical_import',true),'');
begin
 perform set_config('hostal.ical_import','on',true);
 for e in select x.*,c.room_id from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id
           where c.room_id=p_room_id order by (x.copy_of_event_id is not null),x.id for update of x loop
  v_resolution:=e.resolution; v_issue:=e.issue; v_cancel:=false; v_restore:=false;
  -- Un bloqueo técnico borrado no debe abrir disponibilidad silenciosamente.
  if e.reservation_id is null and e.resolution<>'released' and (e.state='active' or e.resolution='pending') then
   insert into public.hostal_reservations(code,status,source,channel_note,room_id,check_in,check_out,nights,adults,children,total_price,fulfillment_type)
    select 'IC'||upper(substr(md5(e.calendar_id::text||':'||e.uid),1,12)),'blocked','ical:'||c.channel,'Bloqueo iCal recuperado',
     e.room_id,e.start_date,e.end_date,e.end_date-e.start_date,1,0,0,'INTERNAL' from public.hostal_ical_calendars c where c.id=e.calendar_id
    returning id into e.reservation_id;
   update public.hostal_ical_events set reservation_id=e.reservation_id,review_version=review_version+1 where id=e.id;
   insert into public.hostal_ical_review_log(event_id,action) values(e.id,'block_restored');
  end if;
  if e.resolution='linked' then
   select * into r from public.hostal_reservations where id=e.linked_reservation_id;
   if e.state='gone' then
    v_cancel:=true; v_issue:='external_cancelled'; -- la reserva administrativa se conserva íntegra
   elsif r.id is not null and r.fulfillment_type='INTERNAL' and r.room_id=e.room_id
     and r.check_in=e.start_date and r.check_out=e.end_date
     and r.status in ('confirmed','checked_in')
     and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()) then
    v_cancel:=true; v_issue:=null;
   else
    v_resolution:='pending'; v_issue:='reservation_changed'; v_restore:=true;
   end if;
  elsif e.resolution='copy' then
   select x.*,c.room_id into root from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where x.id=e.copy_of_event_id;
   if e.state='gone' or root.state='gone' then
    v_cancel:=true; v_issue:=case when root.state='gone' and e.state='active' then 'copy_origin_gone' else null end;
   elsif root.id is not null and root.copy_of_event_id is null and root.resolution<>'released' and root.room_id=e.room_id then
    -- La dependencia se confirmó explícitamente: una copia vieja no prolonga las fechas del origen.
    v_cancel:=true; v_issue:=case when root.start_date<>e.start_date or root.end_date<>e.end_date then 'copy_dates_changed' else null end;
   else
    v_resolution:='pending'; v_issue:='copy_changed'; v_restore:=true;
   end if;
  elsif e.resolution='released' then
   v_cancel:=true;
  elsif e.resolution='pending' then
   v_issue:=case when e.state='gone' then 'external_missing' else coalesce(e.issue,'unreviewed') end;
  end if;
  if v_cancel then
   update public.hostal_reservations set status='cancelled',updated_at=now()
    where id=e.reservation_id and status='blocked' and source like 'ical:%';
  elsif v_restore then
   update public.hostal_reservations set status='blocked',room_id=e.room_id,check_in=e.start_date,check_out=e.end_date,
     nights=e.end_date-e.start_date,updated_at=now()
    where id=e.reservation_id and status='cancelled' and source like 'ical:%';
  end if;
  if (e.resolution,e.issue) is distinct from (v_resolution,v_issue) or
    (v_resolution='pending' and (e.linked_reservation_id is not null or e.copy_of_event_id is not null)) then
   update public.hostal_ical_events set resolution=v_resolution,issue=v_issue,
    linked_reservation_id=case when v_resolution='pending' then null else linked_reservation_id end,
    copy_of_event_id=case when v_resolution='pending' then null else copy_of_event_id end,
    review_version=review_version+1 where id=e.id;
   insert into public.hostal_ical_review_log(event_id,action,details)
    values(e.id,'integrity_review',jsonb_build_object('resolution',v_resolution,'issue',v_issue,
     'previous_resolution',e.resolution,'previous_reservation_id',e.linked_reservation_id,'previous_copy_id',e.copy_of_event_id));
  end if;
 end loop;
 perform set_config('hostal.ical_import',v_mark,true);
end $$;
revoke execute on function public.hostal_ical_refresh_integrity(bigint) from public,anon,authenticated,service_role;

create or replace function public.hostal_ical_apply_feed(p_calendar_id uuid,p_events jsonb,p_trigger text default 'manual')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_room bigint; v_before jsonb; v_blocked bigint[]; v_result jsonb; e record; prior jsonb;
begin
 select room_id into v_room from public.hostal_ical_calendars where id=p_calendar_id;
 if v_room is null then raise exception 'CALENDARIO_INEXISTENTE'; end if;
 -- Mismo orden que LB37B: filas antes del candado. Incluye reservas administrativas vinculadas.
 perform 1 from (select r.id from public.hostal_reservations r where r.id in
  (select x.reservation_id from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where c.room_id=v_room
   union select x.linked_reservation_id from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where c.room_id=v_room)
  order by r.id for update of r) locked;
 perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
 perform set_config('lock_timeout','500ms',true);
 select coalesce(jsonb_object_agg(id::text,jsonb_build_object('start',start_date,'end',end_date,'state',state,'resolution',resolution)),'{}'::jsonb)
  into v_before from public.hostal_ical_events where calendar_id=p_calendar_id;
 select array_agg(r.id) into v_blocked from public.hostal_reservations r join public.hostal_ical_events x on x.reservation_id=r.id
  where x.calendar_id=p_calendar_id and r.status='blocked';
 v_result:=public.hostal_ical_apply_feed_lb37b(p_calendar_id,p_events,p_trigger);
 if (v_result->>'held_empty_feed')::boolean then return v_result; end if;
 perform set_config('hostal.ical_import','on',true);
 for e in select * from public.hostal_ical_events where calendar_id=p_calendar_id order by id for update loop
  prior:=v_before->e.id::text;
  if prior is not null and (prior->>'start',prior->>'end',prior->>'state') is distinct from (e.start_date::text,e.end_date::text,e.state) then
   update public.hostal_ical_events set review_version=review_version+1 where id=e.id;
   insert into public.hostal_ical_review_log(event_id,action) values(e.id,'feed_changed');
  end if;
  if e.resolution='released' and e.state='active' then
   update public.hostal_ical_events set resolution='pending',issue='event_changed',review_version=review_version+1 where id=e.id;
   e.resolution:='pending';
  elsif e.resolution='independent' and prior is not null and
     (prior->>'start',prior->>'end') is distinct from (e.start_date::text,e.end_date::text) then
   -- La identidad confirmada del mismo calendario/UID conserva propagación; no fusiona candidatos.
   update public.hostal_ical_events set issue='event_changed',review_version=review_version+1 where id=e.id;
  end if;
  -- Un evento sin identidad resuelta no libera fechas por desaparecer del feed.
  if e.resolution='pending' and e.state='gone' and e.reservation_id=any(coalesce(v_blocked,'{}'::bigint[])) then
   update public.hostal_reservations set status='blocked',updated_at=now() where id=e.reservation_id and status='cancelled' and source like 'ical:%';
  end if;
 end loop;
 perform public.hostal_ical_refresh_integrity(v_room);
 perform set_config('hostal.ical_import','off',true);
 v_result:=v_result||jsonb_build_object('conflicts',(select count(*) from public.hostal_ical_conflicts() where room_id=v_room),
   'pending_review',(select count(*) from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where c.room_id=v_room and (x.resolution='pending' or x.issue is not null)),
   'cancelled',(select count(*) from public.hostal_ical_events x join public.hostal_reservations r on r.id=x.reservation_id
    where x.calendar_id=p_calendar_id and r.id=any(coalesce(v_blocked,'{}'::bigint[])) and r.status='cancelled'));
 update public.hostal_ical_calendars set last_counts=v_result where id=p_calendar_id;
 update public.hostal_ical_sync_log set counts=v_result where id=(select max(id) from public.hostal_ical_sync_log where calendar_id=p_calendar_id);
 return v_result;
end $$;
revoke execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) to service_role;

-- Edición/traslado/cancelación administrativa: mantiene la ocupación externa original mientras su identidad vuelve a revisión.
create or replace function public.hostal_ical_link_changed()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_room bigint; v_timeout text:=current_setting('lock_timeout');
begin
 if (old.room_id,old.check_in,old.check_out,old.status,old.hold_expires_at,old.fulfillment_type)
   is not distinct from (new.room_id,new.check_in,new.check_out,new.status,new.hold_expires_at,new.fulfillment_type) then return new; end if;
 if exists(select 1 from public.hostal_ical_events where linked_reservation_id=new.id and resolution='linked') then
  perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
  perform set_config('lock_timeout','500ms',true);
  for v_room in select distinct c.room_id from public.hostal_ical_events e join public.hostal_ical_calendars c on c.id=e.calendar_id where e.linked_reservation_id=new.id loop
   perform public.hostal_ical_refresh_integrity(v_room);
  end loop;
  perform set_config('lock_timeout',v_timeout,true);
 end if;
 return new;
end $$;
revoke execute on function public.hostal_ical_link_changed() from public,anon,authenticated,service_role;
drop trigger if exists hostal_ical_link_changed on public.hostal_reservations;
create trigger hostal_ical_link_changed after update of room_id,check_in,check_out,status,hold_expires_at,fulfillment_type on public.hostal_reservations
 for each row execute function public.hostal_ical_link_changed();

-- Acciones solo de superadmin verificado por el servidor Y en la base. CAS evita decisiones sobre una versión vieja.
create or replace function public.hostal_ical_review_event(p_event_id bigint,p_action text,p_target_id bigint,p_expected_version bigint,p_actor uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare e record; target record; r public.hostal_reservations%rowtype; v_room bigint;
begin
 if not exists(select 1 from public.hostal_users where supabase_user_id=p_actor and role='superadmin' and is_active) then
  raise exception 'REVISION_NO_AUTORIZADA' using errcode='42501'; end if;
 if p_action not in ('link','copy','independent','reopen','release') then raise exception 'ACCION_INVALIDA'; end if;
 select c.room_id into v_room from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where x.id=p_event_id;
 if v_room is null then raise exception 'EVENTO_INEXISTENTE'; end if;
 perform 1 from (select x.id from public.hostal_reservations x where (p_action='link' and x.id=p_target_id) or x.id in
   (select z.reservation_id from public.hostal_ical_events z join public.hostal_ical_calendars c on c.id=z.calendar_id where c.room_id=v_room
    union select z.linked_reservation_id from public.hostal_ical_events z join public.hostal_ical_calendars c on c.id=z.calendar_id where c.room_id=v_room)
   order by x.id for update of x) locked;
 perform pg_advisory_xact_lock(hashtext('hostal_public_booking'));
 perform set_config('lock_timeout','500ms',true);
 select x.*,c.room_id into e from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where x.id=p_event_id for update of x;
 if p_expected_version is null or e.review_version<>p_expected_version then raise exception 'REVISION_DESACTUALIZADA' using errcode='40001'; end if;
 if p_action='link' then
  select * into r from public.hostal_reservations where id=p_target_id;
  if e.state<>'active' or r.id is null or r.room_id is distinct from e.room_id or r.check_in<>e.start_date or r.check_out<>e.end_date
   or r.fulfillment_type<>'INTERNAL' or lower(btrim(coalesce(r.source,''))) like 'ical%' or lower(btrim(coalesce(r.source,''))) like 'channel:%'
   or r.status not in ('confirmed','checked_in')
   or (r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()) then raise exception 'COINCIDENCIA_NO_CONFIRMABLE'; end if;
  update public.hostal_ical_events set resolution='linked',propagation_confirmed=true,linked_reservation_id=r.id,copy_of_event_id=null,issue=null where id=e.id;
 elsif p_action='copy' then
  -- No convertir una raíz referenciada: tampoco dejamos cadenas históricas operativas.
  if exists(select 1 from public.hostal_ical_events where copy_of_event_id=e.id) then
   raise exception 'RAIZ_CON_COPIAS_DEPENDIENTES';
  end if;
  select x.*,c.room_id into target from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where x.id=p_target_id for update of x;
  if e.state<>'active' or target.id is null or target.id=e.id or target.state<>'active' or target.copy_of_event_id is not null
   or target.resolution not in ('independent','linked') or target.room_id<>e.room_id or target.start_date<>e.start_date or target.end_date<>e.end_date then
   raise exception 'COPIA_NO_CONFIRMABLE'; end if;
  update public.hostal_ical_events set resolution='copy',propagation_confirmed=false,linked_reservation_id=null,copy_of_event_id=target.id,issue=null where id=e.id;
 elsif p_action='release' then
  if e.state<>'gone' or e.resolution<>'pending' then raise exception 'LIBERACION_NO_CONFIRMABLE'; end if;
  update public.hostal_ical_events set resolution='released',propagation_confirmed=false,issue=null where id=e.id;
 else
  if p_action='independent' and e.state<>'active' then raise exception 'EVENTO_NO_ACTIVO'; end if;
  -- Reabrir un vínculo restaura SOLO su bloqueo gestionado, nunca modifica la reserva administrativa.
  perform set_config('hostal.ical_import','on',true);
  update public.hostal_reservations set status='blocked',room_id=e.room_id,check_in=e.start_date,check_out=e.end_date,nights=e.end_date-e.start_date,updated_at=now()
   where id=e.reservation_id and status='cancelled' and source like 'ical:%';
  perform set_config('hostal.ical_import','off',true);
  update public.hostal_ical_events set resolution=case when p_action='independent' then 'independent' else 'pending' end,
   propagation_confirmed=case when p_action='independent' then true else propagation_confirmed end,
   linked_reservation_id=null,copy_of_event_id=null,issue=case when p_action='reopen' then 'reopened' else null end where id=e.id;
 end if;
 update public.hostal_ical_events set review_version=review_version+1 where id=e.id;
 insert into public.hostal_ical_review_log(event_id,actor,action,details)
 values(e.id,p_actor,p_action,jsonb_build_object('target_id',p_target_id,'previous_resolution',e.resolution,'previous_reservation_id',e.linked_reservation_id,'previous_copy_id',e.copy_of_event_id));
 perform public.hostal_ical_refresh_integrity(v_room);
 return jsonb_build_object('ok',true);
end $$;
revoke execute on function public.hostal_ical_review_event(bigint,text,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.hostal_ical_review_event(bigint,text,bigint,bigint,uuid) to service_role;

-- Datos de revisión sin UID, URLs, huéspedes, facturación ni pagos. Las fechas solo sugieren candidatos.
create or replace function public.hostal_ical_review_data()
returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'room_id',c.room_id,'room_code',room.code,'channel',c.channel,
  'start_date',e.start_date,'end_date',e.end_date,'state',e.state,'resolution',e.resolution,'issue',e.issue,'version',e.review_version,
  'block_id',e.reservation_id,'linked_reservation_id',e.linked_reservation_id,'copy_of_event_id',e.copy_of_event_id,
  'reservation_candidates',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'code',r.code,'start',r.check_in,'end',r.check_out,
    'exact',r.check_in=e.start_date and r.check_out=e.end_date,'confirmable',r.status in ('confirmed','checked_in'))),'[]'::jsonb) from public.hostal_reservations r
    where r.room_id=c.room_id and r.fulfillment_type='INTERNAL' and lower(btrim(coalesce(r.source,''))) not like 'ical%'
     and lower(btrim(coalesce(r.source,''))) not like 'channel:%' and r.status not in ('cancelled','cancelada','rechazada','checked_out','salida','blocked')
     and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()) and r.check_in<e.end_date and e.start_date<r.check_out),
  'event_candidates',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'channel',cx.channel,'exact',x.start_date=e.start_date and x.end_date=e.end_date,
    'resolution',x.resolution)),'[]'::jsonb) from public.hostal_ical_events x join public.hostal_ical_calendars cx on cx.id=x.calendar_id
    where x.id<>e.id and cx.room_id=c.room_id and x.state='active' and x.start_date<e.end_date and e.start_date<x.end_date),
  'history',(select coalesce(jsonb_agg(h),'[]'::jsonb) from (select at,actor,action,details from public.hostal_ical_review_log where event_id=e.id order by id desc limit 20) h)
 ) order by e.id desc),'[]'::jsonb)
 from public.hostal_ical_events e join public.hostal_ical_calendars c on c.id=e.calendar_id join public.hostal_rooms room on room.id=c.room_id;
$$;
revoke execute on function public.hostal_ical_review_data() from public,anon,authenticated;
grant execute on function public.hostal_ical_review_data() to service_role;

-- Todo evento nuevo/ambiguo queda retenido internamente y NO se propaga hasta clasificarse.
-- Un vínculo confirmado excluye también la reserva administrativa de su canal de origen.
create or replace function public.hostal_ical_export_events(p_token text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare cal public.hostal_ical_calendars%rowtype; v_events jsonb; v_today date:=(now() at time zone 'America/Punta_Arenas')::date;
begin
 if p_token is null or p_token!~'^[a-f0-9]{64}$' then return jsonb_build_object('found',false); end if;
 select * into cal from public.hostal_ical_calendars where export_token=p_token;
 if not found then return jsonb_build_object('found',false); end if;
 if not cal.is_active then return jsonb_build_object('found',true,'active',false,'events','[]'::jsonb); end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'check_in',r.check_in,'check_out',r.check_out) order by r.check_in,r.id),'[]'::jsonb)
 into v_events from public.hostal_reservations r
 where r.room_id=cal.room_id and r.fulfillment_type='INTERNAL' and r.status not in ('cancelled','cancelada','rechazada','checked_out','salida')
  and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()) and r.check_out>=v_today and r.check_out>r.check_in
  and coalesce(r.source,'')<>'ical:'||cal.channel
  and not exists(select 1 from public.hostal_ical_events e where e.reservation_id=r.id and not ((e.resolution='independent' and e.state='active') or (e.resolution='pending' and e.propagation_confirmed)))
  and not exists(select 1 from public.hostal_ical_events e join public.hostal_ical_calendars c on c.id=e.calendar_id
    where e.linked_reservation_id=r.id and e.resolution='linked' and e.state='active'
     and c.room_id=r.room_id and e.start_date=r.check_in and e.end_date=r.check_out
     and r.status in ('confirmed','checked_in') and c.channel=cal.channel);
 return jsonb_build_object('found',true,'active',true,'room_id',cal.room_id,'channel',cal.channel,'events',v_events);
end $$;
revoke execute on function public.hostal_ical_export_events(text) from public,anon,authenticated;
grant execute on function public.hostal_ical_export_events(text) to service_role;
commit;

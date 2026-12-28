-- INT-64E7 (LB-COORD-28). PROPUESTA LOCAL: no aplicada a ningún Supabase remoto. Requiere INT-64C.
-- Solo reemplaza funciones: no crea tablas ni columnas y no modifica NINGUNA fila al aplicarse.
--  A. Protección separada de la confirmación: un evento importado sin clasificar bloquea también en los DEMÁS canales (nunca en el suyo).
--  B. Una estadía vinculada que terminó deja de reabrir revisión; una cancelación reconocida por ambas partes deja de ser incidencia.
--  C. pending_review ignora estadías terminadas; uncovered_nights mide el riesgo real y es lo que detiene la automatización.
-- Rollback: supabase/rollback/20261228140000_int64e7_rollback.sql
begin;
set local lock_timeout='5s';
-- Solo continúa si las tres funciones son las revisadas (INT-64C en producción, o esta misma versión ya aplicada).
do $$ declare f record; begin
 for f in select v.name,v.old,v.new,(select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=v.name) cur
  from (values ('hostal_ical_refresh_integrity','ae95ad7daf8185f0e50907aa9a8662d9','2c9d290f13d454de05e79a7736afb71b'),
   ('hostal_ical_apply_feed','8e6906e84baea0cf9792ff31b341c335','fb6995fb53ba775cbaea5ddc722c787a'),
   ('hostal_ical_export_events','9b81341976ab95672630f9ce65ec7c0c','1efb22fed67052e26ea67d7335dc0843')) v(name,old,new) loop
  if f.cur is null or f.cur not in (f.old,f.new) then raise exception 'FUNCION_NO_RECONOCIDA_REVISAR_ANTES: %',f.name; end if;
 end loop;
end $$;

-- Noches futuras que un canal declara ocupadas y que NINGUNA ocupación del PANEL cubre. Distinto de cero = riesgo real de reventa.
create or replace function public.hostal_ical_uncovered_nights(p_room_id bigint)
returns integer language sql stable security definer set search_path=pg_catalog,public as $$
 select count(distinct n.d)::int
 from public.hostal_ical_events e join public.hostal_ical_calendars c on c.id=e.calendar_id
 cross join lateral generate_series(greatest(e.start_date,(now() at time zone 'America/Punta_Arenas')::date),e.end_date-1,interval '1 day') n(d)
 where c.room_id=p_room_id and e.state='active' and not exists(select 1 from public.hostal_reservations r
  where r.room_id=p_room_id and r.fulfillment_type='INTERNAL' and r.status not in ('cancelled','cancelada','rechazada','checked_out','salida')
   and not(r.status='pending' and r.hold_expires_at is not null and r.hold_expires_at<=now()) and r.check_in<=n.d::date and r.check_out>n.d::date);
$$;
revoke execute on function public.hostal_ical_uncovered_nights(bigint) from public,anon,authenticated,service_role;

create or replace function public.hostal_ical_refresh_integrity(p_room_id bigint)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
declare e record; r public.hostal_reservations%rowtype; root record;
 v_resolution text; v_issue text; v_cancel boolean; v_restore boolean;
 v_mark text := coalesce(current_setting('hostal.ical_import',true),'');
 v_today date := (now() at time zone 'America/Punta_Arenas')::date;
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
    -- La reserva administrativa se conserva íntegra. INT-64E7: si ya no ocupa, ambas partes coinciden y no queda incidencia.
    v_cancel:=true;
    v_issue:=case when r.id is null or r.status in ('cancelled','cancelada','rechazada','checked_out','salida') then null else 'external_cancelled' end;
   elsif r.id is not null and e.end_date<=v_today then
    -- INT-64E7: estadía terminada (salida exclusiva): no quedan noches que proteger. El vínculo se conserva como historial.
    v_cancel:=true; v_issue:=null;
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

create or replace function public.hostal_ical_apply_feed(p_calendar_id uuid,p_events jsonb,p_trigger text default 'manual')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_today date:=(now() at time zone 'America/Punta_Arenas')::date; v_room bigint; v_before jsonb; v_blocked bigint[]; v_result jsonb; e record; prior jsonb;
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
   'pending_review',(select count(*) from public.hostal_ical_events x join public.hostal_ical_calendars c on c.id=x.calendar_id where c.room_id=v_room and x.end_date>v_today and (x.resolution='pending' or x.issue is not null)),
   'uncovered_nights',public.hostal_ical_uncovered_nights(v_room),
   'cancelled',(select count(*) from public.hostal_ical_events x join public.hostal_reservations r on r.id=x.reservation_id
    where x.calendar_id=p_calendar_id and r.id=any(coalesce(v_blocked,'{}'::bigint[])) and r.status='cancelled'));
 update public.hostal_ical_calendars set last_counts=v_result where id=p_calendar_id;
 update public.hostal_ical_sync_log set counts=v_result where id=(select max(id) from public.hostal_ical_sync_log where calendar_id=p_calendar_id);
 return v_result;
end $$;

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
  and not exists(select 1 from public.hostal_ical_events e where e.reservation_id=r.id and not ((e.resolution='independent' and e.state='active') or e.resolution='pending'))
  and not exists(select 1 from public.hostal_ical_events e join public.hostal_ical_calendars c on c.id=e.calendar_id
    where e.linked_reservation_id=r.id and e.resolution='linked' and e.state='active'
     and c.room_id=r.room_id and e.start_date=r.check_in and e.end_date=r.check_out
     and r.status in ('confirmed','checked_in') and c.channel=cal.channel);
 return jsonb_build_object('found',true,'active',true,'room_id',cal.room_id,'channel',cal.channel,'events',v_events);
end $$;
revoke execute on function public.hostal_ical_refresh_integrity(bigint) from public,anon,authenticated,service_role;
revoke execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) to service_role;
revoke execute on function public.hostal_ical_export_events(text) from public,anon,authenticated;
grant execute on function public.hostal_ical_export_events(text) to service_role;
commit;

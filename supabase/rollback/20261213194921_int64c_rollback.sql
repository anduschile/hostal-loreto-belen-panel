-- INT-64C: reversión LOCAL propuesta. Exige calendarios inactivos y LB_ICAL_SYNC apagada en el despliegue.
-- Conserva columnas de revisión y auditoría. No borra reservas, huéspedes, pagos ni historial.
begin;
set local lock_timeout='5s';
-- Barrera contra activaciones concurrentes. Exige previamente drenar todos los invocadores.
lock table public.hostal_ical_calendars in share row exclusive mode;
do $$ begin
 if exists(select 1 from public.hostal_ical_calendars where is_active) then raise exception 'DESACTIVE_CALENDARIOS_ANTES_DEL_ROLLBACK'; end if;
end $$;
-- Restaura conservadoramente los bloqueos técnicos activos; nunca escribe reservas administrativas.
select id from public.hostal_reservations where id in(select reservation_id from public.hostal_ical_events) order by id for update;
select pg_advisory_xact_lock(hashtext('hostal_public_booking'));
select set_config('hostal.ical_import','on',true);
-- Recupera también bloques borrados. Un evento desaparecido pendiente conserva su protección.
do $$
declare e record; v_id bigint;
begin
 for e in select x.*,c.room_id,c.channel from public.hostal_ical_events x
  join public.hostal_ical_calendars c on c.id=x.calendar_id
  where x.state='active' or x.resolution='pending' order by x.id for update of x loop
  if e.reservation_id is null then
   insert into public.hostal_reservations(code,status,source,channel_note,room_id,check_in,check_out,nights,adults,children,total_price,fulfillment_type)
    values('IC'||upper(substr(md5(e.calendar_id::text||':'||e.uid),1,12)),'blocked','ical:'||e.channel,
     'Bloqueo iCal recuperado en reversión',e.room_id,e.start_date,e.end_date,e.end_date-e.start_date,1,0,0,'INTERNAL') returning id into v_id;
   update public.hostal_ical_events set reservation_id=v_id where id=e.id;
  else
   if not exists(select 1 from public.hostal_reservations r where r.id=e.reservation_id and r.source='ical:'||e.channel) then
    raise exception 'BLOQUE_TECNICO_NO_ACREDITADO';
   end if;
   update public.hostal_reservations set status='blocked',room_id=e.room_id,check_in=e.start_date,
    check_out=e.end_date,nights=e.end_date-e.start_date,updated_at=now() where id=e.reservation_id;
  end if;
 end loop;
end $$;
select set_config('hostal.ical_import','off',true);
drop trigger if exists hostal_ical_link_changed on public.hostal_reservations;
drop function if exists public.hostal_ical_link_changed();
drop function if exists public.hostal_ical_review_event(bigint,text,bigint,bigint,uuid);
drop function if exists public.hostal_ical_review_data();
drop function if exists public.hostal_ical_review_ready();
drop function if exists public.hostal_ical_refresh_integrity(bigint);
do $$ begin
 if to_regprocedure('public.hostal_ical_apply_feed_lb37b(uuid,jsonb,text)') is not null then
  drop function public.hostal_ical_apply_feed(uuid,jsonb,text);
  alter function public.hostal_ical_apply_feed_lb37b(uuid,jsonb,text) rename to hostal_ical_apply_feed;
 end if;
end $$;
revoke execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.hostal_ical_apply_feed(uuid,jsonb,text) to service_role;
create or replace function public.hostal_ical_export_events(p_token text)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare cal public.hostal_ical_calendars%rowtype; v_today date := (now() at time zone 'America/Punta_Arenas')::date; v_events jsonb;
begin
    if p_token is null or p_token !~ '^[a-f0-9]{64}$' then return jsonb_build_object('found', false); end if;
    select * into cal from public.hostal_ical_calendars where export_token = p_token;
    if not found then return jsonb_build_object('found', false); end if;
    if not cal.is_active then return jsonb_build_object('found', true, 'active', false, 'events', '[]'::jsonb); end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'check_in', x.check_in, 'check_out', x.check_out) order by x.check_in, x.id), '[]'::jsonb)
      into v_events
      from public.hostal_reservations x
     where x.room_id = cal.room_id and x.fulfillment_type = 'INTERNAL'
       and x.status not in ('cancelled', 'cancelada', 'rechazada', 'checked_out', 'salida')
       and not (x.status = 'pending' and x.hold_expires_at is not null and x.hold_expires_at <= now())
       and x.check_out >= v_today and x.check_out > x.check_in
       and coalesce(x.source, '') <> 'ical:' || cal.channel;
    return jsonb_build_object('found', true, 'active', true, 'room_id', cal.room_id, 'channel', cal.channel, 'events', v_events);
end $$;

revoke execute on function public.hostal_ical_export_events(text) from public,anon,authenticated;
grant execute on function public.hostal_ical_export_events(text) to service_role;
commit;
-- No reactivar: el exportador restaurado no tiene protección INT-64C. Revisar datos antes de cualquier activación.

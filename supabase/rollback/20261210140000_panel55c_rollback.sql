-- PANEL-55 · Bloque C — reversión. Quita el trigger de versión y restaura hostal_reservation_write_overlap_authorized de 3 argumentos (LB-37B).
-- updated_at vuelve a no mantenerse en las ediciones. Desplegar también el código anterior de la aplicación (no envía la versión esperada).
begin;
set local lock_timeout = '5s';
drop trigger if exists hostal_touch_reservation_version on public.hostal_reservations;
drop function if exists public.hostal_touch_reservation_version();
drop function if exists public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text, timestamptz);

create or replace function public.hostal_reservation_write_overlap_authorized(p_id bigint, p_row jsonb, p_actor text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_cols text; v_out jsonb;
begin
    if coalesce(btrim(p_actor), '') = '' then raise exception 'actor obligatorio'; end if;
    if p_row is null or jsonb_typeof(p_row) <> 'object' or p_row = '{}'::jsonb then raise exception 'p_row vacío'; end if;
    if exists (select 1 from jsonb_object_keys(p_row) k
                where k not in (select attname from pg_attribute where attrelid = 'public.hostal_reservations'::regclass and attnum > 0 and not attisdropped)
                   or k = 'id') then
        raise exception 'columna no permitida en p_row';
    end if;
    select string_agg(quote_ident(k), ', ') into v_cols from jsonb_object_keys(p_row) k;
    perform set_config('hostal.overlap_actor', left(btrim(p_actor), 200), true);
    perform set_config('hostal.allow_overlap', 'on', true);          -- solo esta transacción
    if p_id is null then
        execute format('insert into public.hostal_reservations (%1$s) select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1) returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row;
    else
        execute format('update public.hostal_reservations set (%1$s) = (select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1)) where id = $2 returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row, p_id;
    end if;
    perform set_config('hostal.allow_overlap', 'off', true);
    perform set_config('hostal.overlap_actor', '', true);
    return v_out;
end $$;
revoke execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text) from public, anon, authenticated;
grant execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text) to service_role;
commit;

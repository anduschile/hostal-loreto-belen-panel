-- PANEL-55 · Bloque C — control de concurrencia optimista en la edición de reservas (versión = updated_at).
--
-- PROPUESTA PARA REVISIÓN — NO APLICADA a ningún proyecto de Supabase. Aplicar DESPUÉS de 20261210120000 (A) y 20261210130000 (B). Incremental.
--
-- POR QUÉ UNA MIGRACIÓN: se comprobó en la base de testing que hostal_reservations.updated_at existe (NOT NULL, default now()) pero NADIE lo mantiene en las
-- ediciones: ni existe un trigger ni la ruta PUT lo escribe (solo lo escriben hostal_move_reservation, hostal_ical_apply_feed y la solicitud web). Sin un
-- trigger no es una versión fiable. Se reutiliza la columna existente (no se agrega ninguna) y se hace que la base la actualice SIEMPRE:
--   1. hostal_touch_reservation_version (BEFORE UPDATE): si la fila cambió, updated_at := clock_timestamp(). clock_timestamp (no now()) garantiza un valor
--      distinto aun dentro de una transacción larga. Cubre todas las rutas (edición, traslado, estado, importación iCal, pagos, scripts) sin tocar sus códigos.
--      Una actualización que no cambia ningún valor no cambia la versión.
--   2. hostal_reservation_write_overlap_authorized recibe p_expected_updated_at (opcional, al final): la edición con solapamiento autorizado por un superadmin
--      también puede comprobar la versión DENTRO de la misma sentencia. Sin ese parámetro se comporta como antes. Se reemplaza la firma de 3 argumentos por una
--      de 4 (con valor por defecto) para que PostgREST no vea dos candidatas.
-- La edición normal comprueba la versión con la propia sentencia UPDATE ... WHERE id = $1 AND updated_at = $2 (atómica: en READ COMMITTED, si otra
-- transacción cambió la fila, PostgreSQL vuelve a evaluar la condición sobre la versión nueva y ya no coincide ⇒ 0 filas). No hay consulta previa desprotegida.
--
-- Reversión: supabase/rollback/20261210140000_panel55c_rollback.sql
begin;
set local lock_timeout = '5s';

create or replace function public.hostal_touch_reservation_version()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
    if new is distinct from old then
        new.updated_at := clock_timestamp();
    end if;
    return new;
end $$;
revoke execute on function public.hostal_touch_reservation_version() from public, anon, authenticated, service_role;

drop trigger if exists hostal_touch_reservation_version on public.hostal_reservations;
create trigger hostal_touch_reservation_version
    before update on public.hostal_reservations
    for each row execute function public.hostal_touch_reservation_version();

-- Escritura con solapamiento autorizado + comprobación opcional de versión. Misma lógica que LB-37B; únicas líneas nuevas: p_expected_updated_at.
drop function if exists public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text);
create or replace function public.hostal_reservation_write_overlap_authorized(p_id bigint, p_row jsonb, p_actor text, p_expected_updated_at timestamptz default null)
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
        execute format('update public.hostal_reservations set (%1$s) = (select %1$s from jsonb_populate_record(null::public.hostal_reservations, $1)) where id = $2 and ($3::timestamptz is null or updated_at = $3::timestamptz) returning to_jsonb(hostal_reservations.*)', v_cols)
            into v_out using p_row, p_id, p_expected_updated_at;
        if v_out is null then
            if exists (select 1 from public.hostal_reservations where id = p_id) then
                raise exception 'reserva_modificada' using errcode = '40001', hint = 'La reserva cambió desde que se cargó el formulario.';
            end if;
            raise exception 'reserva_inexistente' using errcode = 'P0002';
        end if;
    end if;
    perform set_config('hostal.allow_overlap', 'off', true);
    perform set_config('hostal.overlap_actor', '', true);
    return v_out;
end $$;
revoke execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text, timestamptz) from public, anon, authenticated;
grant execute on function public.hostal_reservation_write_overlap_authorized(bigint, jsonb, text, timestamptz) to service_role;
commit;

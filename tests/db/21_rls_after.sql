-- Después de la migración 01: ningún cliente (recepción, superadmin, housekeeping, inactivo, anon) toca las tablas por PostgREST.
\set ON_ERROR_STOP on
select lb_set('q_rls', lb_quote('borrador'));
create temp table lb_roles (uid text, label text);
insert into lb_roles values ('00000000-0000-0000-0000-000000000001','superadmin'), ('00000000-0000-0000-0000-000000000002','recepcion'),
  ('00000000-0000-0000-0000-000000000003','housekeeping'), ('00000000-0000-0000-0000-000000000004','inactivo');
grant all on lb_roles to public;
do $$
declare r record; t text; op text; err text; q bigint := lb_get('q_rls');
begin
  for r in select * from lb_roles loop
    perform set_config('request.jwt.claim.sub', r.uid, false);
    execute 'set local role authenticated';
    foreach t in array array['hostal_quotes','hostal_quote_rates','hostal_quote_settings'] loop
      foreach op in array array['select','insert','update','delete'] loop
        err := lb_err(case op
          when 'select' then format('select * from public.%I limit 1', t)
          when 'insert' then case t when 'hostal_quotes' then 'insert into public.hostal_quotes (company_name, check_in, check_out) values (''x'', current_date, current_date+1)'
                                    when 'hostal_quote_rates' then 'insert into public.hostal_quote_rates (occupancy) values (''x'')' else 'insert into public.hostal_quote_settings (id) values (1)' end
          when 'update' then format('update public.%I set updated_at = now()', t)
          else format('delete from public.%I', t) end);
        perform lb_assert(err like '42501:%', format('%s / %s / %s denegado (SQLSTATE 42501)', r.label, t, op));
      end loop;
    end loop;
    execute 'reset role';
  end loop;
end $$;
-- anon
select set_config('request.jwt.claim.sub', '', false);
set role anon;
select lb_assert(lb_err('select * from public.hostal_quotes') like '42501:%', 'anon no lee cotizaciones');
select lb_assert(lb_err('update public.hostal_quotes set total = 1') like '42501:%', 'anon no escribe cotizaciones');
reset role;
-- service_role (servidor) conserva todo lo necesario
set role service_role;
select lb_assert((select count(*) from public.hostal_quote_rates) = 4, 'service_role lee tarifas');
select lb_assert(lb_err(format('update public.hostal_quotes set notes = %L where id = %s', 'nota', lb_get('q_rls'))) = '', 'service_role actualiza cotizaciones');
select lb_assert(lb_err('insert into public.hostal_quote_settings (id) values (1) on conflict (id) do update set updated_at = now()') = '', 'service_role upsert en ajustes');
reset role;
-- Alcance acotado
select lb_assert(not has_table_privilege('authenticated','public.hostal_quotes','TRUNCATE'), 'authenticated ya no tiene TRUNCATE sobre cotizaciones');
select lb_assert((select count(*) from pg_policies where tablename in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings')) = 0, 'sin políticas para clientes en las 3 tablas');
select lb_assert((select bool_and(c.relrowsecurity) from pg_class c where c.relname in ('hostal_quotes','hostal_quote_rates','hostal_quote_settings')), 'RLS sigue activo');
select lb_assert(has_table_privilege('authenticated','public.hostal_reservations','SELECT'), 'otras tablas NO se tocaron (hostal_reservations conserva sus privilegios)');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', false);
select lb_assert(public.hostal_is_panel_user() and not public.hostal_is_superadmin(), 'hostal_is_panel_user / hostal_is_superadmin intactas');
select lb_assert(public.hostal_is_superadmin() is false, 'recepcion no es superadmin');
select lb_assert(not has_sequence_privilege('authenticated','public.hostal_quote_number_seq','USAGE') and not has_sequence_privilege('anon','public.hostal_quote_number_seq','USAGE')
  and has_sequence_privilege('service_role','public.hostal_quote_number_seq','USAGE'), 'la secuencia de numeración de cotizaciones: sin acceso para authenticated/anon, con acceso para service_role');
select lb_assert(not has_table_privilege('anon','public.hostal_quotes','SELECT') and not has_table_privilege('authenticated','public.hostal_quote_rates','SELECT') and not has_table_privilege('authenticated','public.hostal_quote_settings','UPDATE'), 'sin privilegios de tabla para clientes en tarifas y ajustes');

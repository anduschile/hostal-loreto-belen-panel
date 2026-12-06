-- SEG-05 / H-06 — pruebas SECUENCIALES del trigger (base aislada). La concurrencia real (dos sesiones), los niveles de
-- aislamiento, la precondición, los privilegios y el alcance los orquesta tests/db/run-seg05.mjs.
-- Cualquier FALLO lanza una excepción y psql termina con código ≠ 0 (ON_ERROR_STOP=1).
create or replace function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$ begin if c then raise notice 'ok - %', m; else raise exception 'FALLO - %', m; end if; end $$;
create or replace function pg_temp.fails(sql text, expect text, m text) returns void language plpgsql as $$
declare msg text;
begin
  begin execute sql; msg := null; exception when others then msg := sqlerrm; end;
  if msg is null then raise exception 'FALLO - % (no falló)', m;
  elsif msg like '%'||expect||'%' then raise notice 'ok - %', m;
  else raise exception 'FALLO - % (%)', m, msg; end if;
end $$;
create or replace function pg_temp.run_as_auth(sub text, sql text, expect text, m text) returns void language plpgsql as $$
declare msg text;
begin
  perform set_config('request.jwt.claim.sub', sub, true);
  set local role authenticated;
  begin execute sql; msg := null; exception when others then msg := sqlerrm; end;
  reset role;
  if expect is null then
    if msg is null then raise notice 'ok - %', m; else raise exception 'FALLO - % (%)', m, msg; end if;
  else
    if msg like '%'||expect||'%' then raise notice 'ok - %', m; else raise exception 'FALLO - % (%)', m, coalesce(msg, 'no falló'); end if;
  end if;
end $$;

alter table hostal_users disable trigger hostal_users_guard_last_superadmin;
delete from hostal_users;
insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values
  (1,'Ficticio Uno','s1@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000001'),
  (2,'Ficticio Dos','s2@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000002'),
  (3,'Ficticio Rec','r1@prueba.invalid','recepcion',true,'00000000-0000-4000-8000-000000000003'),
  (4,'Ficticio Inactivo','s3@prueba.invalid','superadmin',false,'00000000-0000-4000-8000-000000000004');
alter table hostal_users enable trigger hostal_users_guard_last_superadmin;

select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=2, 'partida: 2 superadmins activos (+1 inactivo)');
update hostal_users set role='recepcion' where id=2;
select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=1, 'con otro activo se puede degradar');
select pg_temp.fails($$update hostal_users set role='recepcion' where id=1$$, 'ultimo_superadmin', 'degradar al último → rechazado');
select pg_temp.fails($$update hostal_users set is_active=false where id=1$$, 'ultimo_superadmin', 'desactivar al último → rechazado');
select pg_temp.fails($$delete from hostal_users where id=1$$, 'ultimo_superadmin', 'eliminar al último → rechazado');
select pg_temp.fails($$update hostal_users set role='recepcion', is_active=false where id=1$$, 'ultimo_superadmin', 'ambos cambios a la vez → rechazado');
select pg_temp.ok((select role from hostal_users where id=1)='superadmin' and (select is_active from hostal_users where id=1), 'el último sigue intacto');
update hostal_users set full_name='Nuevo Nombre' where id=1;
update hostal_users set role='superadmin' where id=1;
select pg_temp.ok((select full_name from hostal_users where id=1)='Nuevo Nombre', 'editar nombre / mantener rol del último → permitido');
select pg_temp.fails($$update hostal_users set role='recepcion' where id=1$$, 'ultimo_superadmin', 'un superadmin INACTIVO no cuenta como respaldo');
update hostal_users set role='housekeeping' where id=3;
delete from hostal_users where id in (3,4);
select pg_temp.ok((select count(*) from hostal_users)=2, 'no superadmins (o inactivos) se pueden eliminar libremente');
update hostal_users set role='superadmin' where id=2;
delete from hostal_users where id=2;
select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=1, 'con dos activos se puede eliminar uno');
select pg_temp.fails($$delete from hostal_users where role='superadmin'$$, 'ultimo_superadmin', 'DELETE masivo que vaciaría los superadmins → rechazado');

alter table hostal_users disable trigger hostal_users_guard_last_superadmin;
insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values (10,'Ficticio Diez','s10@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000010');
alter table hostal_users enable trigger hostal_users_guard_last_superadmin;
select pg_temp.fails($$delete from hostal_users where role='superadmin' and is_active$$, 'ultimo_superadmin', 'DELETE masivo de TODOS los superadmins activos (2 filas) → rechazado');
select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=2, 'tras el rechazo masivo siguen los 2');
select pg_temp.fails($$update hostal_users set role='recepcion' where role='superadmin'$$, 'ultimo_superadmin', 'UPDATE masivo que degradaría a TODOS → rechazado');
select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=2, 'tras el UPDATE masivo rechazado siguen los 2');
select pg_temp.fails($$truncate hostal_users$$, 'ultimo_superadmin', 'TRUNCATE con superadmins activos → rechazado');
select pg_temp.ok((select count(*) from hostal_users)=2, 'tras el TRUNCATE rechazado siguen las 2 filas');
-- TRUNCATE incondicional: también se rechaza aunque ya no hubiera ningún superadmin activo (sin depender de recuentos)
alter table hostal_users disable trigger hostal_users_guard_last_superadmin;
update hostal_users set role='recepcion' where role='superadmin';
select pg_temp.fails($$truncate hostal_users$$, 'ultimo_superadmin', 'TRUNCATE sin superadmins activos → rechazado igualmente (incondicional)');
update hostal_users set role='superadmin' where id in (1,10);
alter table hostal_users enable trigger hostal_users_guard_last_superadmin;

-- Con RLS: el recuento ignora las políticas del invocador (SECURITY DEFINER). El invocador solo ve su propia fila.
alter table hostal_users enable row level security;
create policy seg05_sel on hostal_users for select to authenticated using (supabase_user_id = auth.uid());
create policy seg05_upd on hostal_users for update to authenticated using (true) with check (true);
select pg_temp.run_as_auth('00000000-0000-4000-8000-000000000001', $$update hostal_users set role='recepcion' where supabase_user_id='00000000-0000-4000-8000-000000000001'$$, null, 'RLS: degradarse a sí mismo habiendo otro superadmin (invisible por RLS) → permitido');
select pg_temp.run_as_auth('00000000-0000-4000-8000-000000000010', $$update hostal_users set role='recepcion' where supabase_user_id='00000000-0000-4000-8000-000000000010'$$, 'ultimo_superadmin', 'RLS: ahora es el último → rechazado aunque el invocador no vea otras filas');
drop policy seg05_sel on hostal_users; drop policy seg05_upd on hostal_users;
alter table hostal_users disable row level security;

-- Permisos efectivos de las funciones (bajo los default grants de Supabase replicados en 01_privilegios_supabase.sql)
select pg_temp.ok(not has_function_privilege('anon','public.hostal_guard_last_superadmin()','execute') and not has_function_privilege('authenticated','public.hostal_guard_last_superadmin()','execute') and not has_function_privilege('anon','public.hostal_guard_truncate_superadmin()','execute') and not has_function_privilege('authenticated','public.hostal_guard_truncate_superadmin()','execute'), 'EXECUTE de las funciones del trigger: anon y authenticated sin acceso');
select pg_temp.ok((select count(*) from information_schema.role_routine_grants where routine_name in ('hostal_guard_last_superadmin','hostal_guard_truncate_superadmin') and grantee='PUBLIC')=0, 'ningún EXECUTE para PUBLIC');

-- SEG-05 / H-06 — pruebas SECUENCIALES del trigger (base aislada con tests/db/00_base.sql). Los casos de concurrencia
-- real (dos sesiones) los orquesta tests/db/run-seg05.mjs.
\set ON_ERROR_STOP 0
create or replace function pg_temp.ok(c boolean, m text) returns void language plpgsql as $$ begin if c then raise notice 'ok - %', m; else raise exception 'FALLO - %', m; end if; end $$;
create or replace function pg_temp.fails(sql text, expect text, m text) returns void language plpgsql as $$
begin execute sql; raise exception 'FALLO - % (no falló)', m;
exception when others then if sqlerrm like '%'||expect||'%' then raise notice 'ok - %', m; else raise exception 'FALLO - % (%)', m, sqlerrm; end if; end $$;
\set ON_ERROR_STOP 1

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
insert into hostal_users (id, full_name, email, role, is_active, supabase_user_id) values
  (10,'Ficticio Diez','s10@prueba.invalid','superadmin',true,'00000000-0000-4000-8000-000000000010');
alter table hostal_users enable trigger hostal_users_guard_last_superadmin;
select pg_temp.fails($$delete from hostal_users where role='superadmin' and is_active$$, 'ultimo_superadmin', 'DELETE masivo de TODOS los superadmins activos (2 filas) → rechazado, el estado no cambia');
select pg_temp.ok((select count(*) from hostal_users where role='superadmin' and is_active)=2, 'tras el rechazo masivo siguen los 2');

// Ensayo exclusivamente local: cluster nuevo por ejecución, socket privado, sin TCP ni .env.
// LB_PG_BIN=/ruta/postgresql/16/bin node tests/db/run-lb-release04.mjs
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

const root = resolve(new URL('../..', import.meta.url).pathname);
const bin = process.env.LB_PG_BIN || '/usr/lib/postgresql/16/bin';
const temp = mkdtempSync(join(tmpdir(), 'lb-release04-'));
const data = join(temp, 'data');
// No se heredan PGHOST, PGDATABASE, PGSERVICE, PGPASSFILE ni secretos.
const env = {PATH: process.env.PATH, HOME: temp, LANG: 'C.UTF-8', PGCONNECT_TIMEOUT: '3'};
const run = (exe, args, input) => {
  const r = spawnSync(exe, args, {cwd: root, env, input, encoding: 'utf8'});
  assert.equal(r.status, 0, `${exe}: ${r.stderr || r.error}`);
  return r.stdout.trim();
};
const q = sql => run('psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', temp, '-p', '54374', '-U', 'postgres', '-d', 'postgres'], sql);
const file = path => q(readFileSync(join(root, path), 'utf8'));
const mig = name => file('supabase/migrations/' + name + '.sql');
let checks = 0;
const check = (value, label) => { assert.ok(value, label); console.log('ok - ' + label); checks++; };
const fn = name => q(`select pg_get_functiondef(oid)||';' from pg_proc where pronamespace='public'::regnamespace and proname='${name}' order by oid`);
const signature = n => `public.hostal_public_create_request(date,date,text,integer,integer,text,text,text,text,text,integer,text${n === 13 ? ',integer' : ''})`;
const acl = n => q(`select not has_function_privilege('anon', '${signature(n)}','execute') and not has_function_privilege('authenticated','${signature(n)}','execute') and has_function_privilege('service_role','${signature(n)}','execute')`);
const dump = () => run('pg_dump', ['--schema-only', '--no-security-labels', '-h', temp, '-p', '54374', '-U', 'postgres', '-d', 'postgres'])
  .split('\n').filter(l => !l.startsWith('\\restrict ') && !l.startsWith('\\unrestrict ')).join('\n');
const state = () => q(`select json_build_array(
  (select json_agg(t order by id) from hostal_reservations t),
  (select json_agg(t order by id) from hostal_guests t),
  (select json_agg(t order by id) from hostal_rooms t),
  (select json_agg(t order by sequencename) from pg_sequences t where schemaname='public' and sequencename not like 'hostal_public_rates%'))`);
const names = ['20261216120000_lb_tar_01_tarifas_publicas', '20261216130000_lb_tar_01_web67a_total_price',
  '20261216210000_web67a_fase5f_candado_tarifa_administrativa', '20261216220000_web67a_fase5d_5e_tarifa_congelada'];
const restoreCreate = (definition, n) => q(`begin;
  drop function ${signature(n)};
  ${definition}
  revoke all on function ${signature(12)} from public, anon, authenticated;
  grant execute on function ${signature(12)} to service_role;
  commit;`);
// Operación de recepción sintética, siempre abortada: no invoca la creación pública.
const reception = () => q(`begin; set local role service_role;
  update hostal_reservations set notes='ensayo recepcion', status='confirmed' where code='LB04-FICTICIA';
  select 1 / (count(*)=1)::int from hostal_reservations where code='LB04-FICTICIA' and notes='ensayo recepcion'; rollback;`);
let started = false;
try {
  run(join(bin, 'initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8']);
  run(join(bin, 'pg_ctl'), ['-D', data, '-l', join(temp, 'server.log'), '-o', `-k ${temp} -p 54374 -c listen_addresses=''`, '-w', 'start']);
  started = true;
  console.log('PostgreSQL local ' + q('show server_version'));
  file('tests/db/00_base.sql'); file('tests/db/01_privilegios_supabase.sql');
  // Sustituye el stub del arnés por la definición versionada anterior a LB-TAR-01.
  mig('20261125_idempotencia_solicitudes_web');
  mig('20261202230000_seg01_h01_revocar_ejecucion_rpc_solicitudes_web');
  q(`insert into hostal_reservations(code,status,source,check_in,check_out,nights,adults,children,room_id,guest_id,total_price,notes)
    values ('LB04-FICTICIA','confirmed','direct',current_date+90,current_date+92,2,2,0,1,1,123456,'preservar');`);
  const beforeSchema = dump(), beforeState = state(), originalCreate = fn('hostal_public_create_request');
  reception(); check(state() === beforeState && acl(12) === 't', 'preestado: recepción operable y ACL pública cerrada');
  let before4, before3, stage2Schema, stage2State;
  for (let i = 0; i < names.length; i++) {
    if (i === 2) { before3 = [fn('hostal_admin_upsert_public_rate'), fn('hostal_admin_clear_public_rate')]; stage2Schema = dump(); stage2State = state(); }
    if (i === 3) before4 = fn('hostal_public_create_request');
    mig(names[i]); reception();
    check(state() === beforeState, `migración ${i+1}: reservas/huéspedes/habitaciones/secuencias intactos, recepción operable`);
    check(acl(i === 3 ? 13 : 12) === 't', `migración ${i+1}: sin EXECUTE anon/authenticated; service_role conservado`);
  }
  check(q("select count(*)=1 and min(pronargs)=13 from pg_proc where proname='hostal_public_create_request'") === 't', 'firma única de 13 argumentos');
  check(q("select string_agg(room_type||':'||nightly_rate_clp||':'||currency,',' order by room_type) from hostal_public_rates") === 'cuadruple:188000:CLP,doble:108000:CLP,matrimonial:108000:CLP,triple:148000:CLP', 'cuatro tarifas canónicas');
  check(q(`select bool_and(prosecdef and proconfig @> array['search_path=public'] and not has_function_privilege('anon',oid,'execute') and not has_function_privilege('authenticated',oid,'execute') and has_function_privilege('service_role',oid,'execute')) from pg_proc where proname in ('hostal_public_create_request','hostal_public_rate_clp','hostal_admin_upsert_public_rate','hostal_admin_clear_public_rate')`) === 't', 'funciones: SECURITY DEFINER, search_path fijo y ACL restringidas');
  check(q(`select bool_and(relrowsecurity and not has_table_privilege('anon',oid,'select') and not has_table_privilege('authenticated',oid,'select')) from pg_class where relname in ('hostal_public_rates','hostal_public_rates_history')`) === 't', 'tablas de tarifas: RLS y lectura directa revocada');
  const call12 = `select * from hostal_public_create_request(current_date+40,current_date+42,'doble',2,0,'Persona Ficticia','lb04@example.invalid',null,null,null,48,'lb04-legacy')`;
  check(q(`select lb_err($q$${call12}$q$)`) === 'P0001:TARIFA_NO_ACEPTADA', 'llamada antigua resuelve a 13 pero falla por tarifa ausente');
  check(state() === beforeState, 'rechazo antiguo sin cambios de reservas/huéspedes/secuencias');
  check(fn('hostal_public_create_request').includes("hashtext(('hostal_public_rate:'::text || v_type))") || fn('hostal_public_create_request').includes("hashtext('hostal_public_rate:' || v_type)"), 'candado por tipo conservado');
  // Rollback parcial exacto a la etapa 2: definición de 12 y administrativas sin candado.
  restoreCreate(before4, 13);
  q('begin;\n' + before3.join('\n') + '\ncommit;');
  check(dump() === stage2Schema && state() === stage2State, 'rollback 4+3: esquema completo (DDL/ACL/RLS/owner/comentarios) idéntico a etapa 2');
  reception(); check(acl(12) === 't', 'rollback parcial: recepción operable y ACL restringida');
  // Rollback total: restaura definición PRE-1, después retira dependencias nuevas sin CASCADE.
  restoreCreate(originalCreate, 12);
  file('supabase/rollback/20261216120000_lb_tar_01_rollback.sql');
  check(dump() === beforeSchema, 'rollback total: esquema completo, funciones, permisos y estructura idénticos al preestado');
  reception(); check(state() === beforeState && acl(12) === 't', 'rollback total: datos/secuencias intactos, recepción operable, ACL restringida');
  // Ensaya también recuperación hacia delante tras rollback completo.
  for (const name of names) mig(name);
  check(state() === beforeState && acl(13) === 't', 'reaplicación de las cuatro: datos intactos y ACL final segura');
  console.log(`PASS: ${checks} comprobaciones; ninguna conexión remota ni reserva real.`);
} finally {
  if (started) run(join(bin, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
  rmSync(temp, {recursive: true, force: true});
}

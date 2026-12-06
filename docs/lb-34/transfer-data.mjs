// LB34: data-only package. Run only on trusted Linux/WSL with PostgreSQL 17 clients.
// No direct invocation of source writes, no --clean, no disabling triggers.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE = 'khryuvmashcqwsuhhsdd';
export const TARGET = 'uwvwxrjmbmpxvmjfltvr';
export const TABLES = Object.freeze('audit audit_log companies guests housekeeping housekeeping_tasks meal_consumption meal_services menu_prices menus payments quote_rates quote_settings quotes rate_plans reservation_guests reservation_notes reservations rooms users'.split(' ').map(s => 'hostal_'+s));
export const SEQUENCES = Object.freeze([...TABLES.filter(t => !['hostal_quote_rates','hostal_quote_settings'].includes(t)).map(t=>t+'_id_seq'),'hostal_quote_number_seq']);

export function connection(side, env=process.env) {
  if (!['SOURCE','TARGET'].includes(side)) throw Error('Lado no permitido');
  const ref=side==='SOURCE'?SOURCE:TARGET;
  const host=env['LB34_'+side+'_HOST'], user=env['LB34_'+side+'_USER'];
  const direct=host==='db.'+ref+'.supabase.co' && user==='postgres';
  const pooler=/^aws-[0-9]+-us-east-1\.pooler\.supabase\.com$/.test(host??'') && user==='postgres.'+ref;
  if (!direct&&!pooler) throw Error('Host/usuario no pertenece al destino explícito: '+side);
  const pass=env['LB34_'+side+'_PGPASSFILE'], ca=env.LB34_SSLROOTCERT;
  if (!pass||!ca||!path.isAbsolute(pass)||!path.isAbsolute(ca)) throw Error('Se requieren rutas absolutas PGPASSFILE y CA');
  const stat=fs.statSync(pass); if(!stat.isFile() || (stat.mode&0o077)!==0 || stat.uid!==process.getuid()) throw Error('PGPASSFILE debe ser privado y propio (0600)');
  if(!fs.statSync(ca).isFile()) throw Error('CA no es fichero');
  // Drop all inherited PG* environment including PGSERVICE, PGDATABASE, PGPASSWORD, PGOPTIONS.
  const clean=Object.fromEntries(Object.entries(env).filter(([k])=>!k.startsWith('PG')&&!k.startsWith('LB34_')));
  return {...clean, PGHOST:host, PGPORT:'5432', PGDATABASE:'postgres', PGUSER:user,
    PGPASSFILE:pass, PGSSLMODE:'verify-full', PGSSLROOTCERT:ca, PGCONNECT_TIMEOUT:'10',
    ...(side==='SOURCE'?{PGOPTIONS:'-c default_transaction_read_only=on'}:{})};
}

export function verifyToc(toc) {
  const expected=new Set([...TABLES.map(n=>'TABLE DATA '+n),...SEQUENCES.map(n=>'SEQUENCE SET '+n)]);
  for(const line of toc.split(/\r?\n/)) {
    if(!line.trim()||line.startsWith(';')) continue;
    const m=line.match(/^\d+;\s+\d+\s+\d+\s+(TABLE DATA|SEQUENCE SET)\s+public\s+([a-z_]+)\s+postgres\s*$/);
    if(!m || !expected.delete(m[1]+' '+m[2])) throw Error('TOC inesperado o duplicado: se cancela');
  }
  if(expected.size) throw Error('TOC incompleto: se cancela');
}

function run(cmd,args,env,read=false) {
  const r=spawnSync(cmd,args,{env,encoding:'utf8',stdio:['ignore',read?'pipe':'ignore','ignore'],maxBuffer:8*1024*1024});
  if(r.status!==0||r.error) throw Error(cmd+' falló (salida '+(r.status??'sin ejecución')+'); no se muestran detalles sensibles');
  return r.stdout;
}
function sha(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function privateDir(dir) {
  if(process.platform==='win32'||!process.getuid) throw Error('Usar Linux/WSL en sistema de archivos Linux, no disco Windows');
  if(!dir||!path.isAbsolute(dir)) throw Error('Indicar carpeta privada absoluta fuera de Git');
  const real=fs.realpathSync(dir), st=fs.statSync(real);
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)!==0) throw Error('Carpeta privada propia 0700 requerida');
  for(let p=real;;p=path.dirname(p)) { if(fs.existsSync(path.join(p,'.git'))) throw Error('No almacenar datos dentro de Git');if(p===path.dirname(p))break; }
  return real;
}
function assertClients(env) {
  for(const c of ['psql','pg_dump','pg_restore']) if(!/\b17\./.test(run(c,['--version'],env,true)))throw Error('Clientes PostgreSQL 17 requeridos');
}
function psql(env,sql) {return run('psql',['-X','-w','-A','-t','-v','ON_ERROR_STOP=1','-c',sql],env,true).trim();}
const exactRelations = (names,kind,scope='') => "(SELECT array_agg(relname::text ORDER BY relname::text) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind "+kind+scope+") IS NOT DISTINCT FROM ARRAY["+names.slice().sort().map(n=>"'"+n+"'").join(',')+"]::text[]";
const zeroRows=TABLES.map(t=>'NOT EXISTS(SELECT 1 FROM public.'+t+')').join(' AND ');

export function main(args=process.argv.slice(2), env=process.env) {
  const [mode,dirArg,gate,...rest]=args;
  // No default write/export; explicit gate. Production authorization remains an operational requirement.
  if(rest.length||!['export','restore'].includes(mode)||gate!==(mode==='export'?'EXPORTAR-LORETO-AUTORIZADO':'RESTAURAR-LORETO-AUTORIZADO')) throw Error('Uso: export|restore /ruta/privada CONFIRMACIÓN EXACTA; exige autorización independiente');
  const dir=privateDir(dirArg), file=path.join(dir,'hostal-data.dump'), sums=path.join(dir,'hostal-data.sha256');
  process.umask(0o077);
  if(mode==='export'){
    const con=connection('SOURCE',env);assertClients(con);
    if(fs.existsSync(file)||fs.existsSync(sums))throw Error('No sobrescribir respaldo previo');
    if(psql(con,"SELECT current_user='postgres' AND current_setting('default_transaction_read_only')='on' AND "+exactRelations(TABLES,"= 'r'"," AND left(relname,7)='hostal_'")+" AND "+exactRelations(SEQUENCES,"= 'S'"," AND left(relname,7)='hostal_'"))!=='t')throw Error('Origen no verificado en solo lectura');
    run('pg_dump',['-w','--format=custom','--data-only','--strict-names','--no-owner','--no-privileges',...TABLES.concat(SEQUENCES).flatMap(t=>['--table=public.'+t]),'--file='+file],con);
    verifyToc(run('pg_restore',['--list',file],con,true));
    fs.writeFileSync(sums,sha(file)+'\n',{flag:'wx',mode:0o600});
    console.log('Exportación selectiva validada: 20 tablas, 19 secuencias. Cifrar y verificar restauración. No se exportó Auth ni Storage.');
  }else{
    const con=connection('TARGET',env);assertClients(con);
    for(const f of [file,sums]) {const st=fs.lstatSync(f); if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)!==0)throw Error('Archivo no privado o enlace');}
    if(fs.readFileSync(sums,'utf8').trim()!==sha(file))throw Error('Hash no coincide');
    verifyToc(run('pg_restore',['--list',file],con,true));
    // Identity export/import is deliberately separate. Requires exactly 4 real users already verified in destination.
    if(psql(con,"SELECT current_user='postgres' AND "+exactRelations(TABLES,"= 'r'")+" AND "+exactRelations(SEQUENCES,"= 'S'")+" AND "+zeroRows+" AND (SELECT count(*) FROM auth.users)=4")!=='t')throw Error('Destino no dedicado/vacío o Auth no preparado');
    run('pg_restore',['-w','--data-only','--no-owner','--no-privileges','--single-transaction','--exit-on-error','--dbname=postgres',file],con);
    if(psql(con,"SELECT (SELECT count(*) FROM auth.users)=4 AND (SELECT count(*) FROM public.hostal_users)=4 AND (SELECT count(*) FROM public.hostal_users WHERE role='superadmin' AND is_active)>=1 AND NOT EXISTS(SELECT 1 FROM public.hostal_users h LEFT JOIN auth.users a ON a.id=h.supabase_user_id WHERE a.id IS NULL OR lower(a.email) IS DISTINCT FROM lower(h.email))")!=='t')throw Error('Datos cargados, conciliación Auth falló: NO cortar; revisar destino');
    console.log('Carga SQL ejecutada. Exigir manifiestos, bytes Storage y pruebas funcionales antes del corte.');
  }
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try{main()}catch(e){console.error(e.message);process.exitCode=1;}
}

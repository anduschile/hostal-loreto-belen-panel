-- INT-64E7 (LB-COORD-28). NO ES UNA MIGRACIÓN y NO está aplicado: requiere autorización expresa.
-- Reloj puntual con pg_cron + pg_net (incluidos en Supabase). Solo pide a GitHub ejecutar los workflows ya existentes: SHA aprobado,
-- armado, exclusión mutua, circuito y watchdog siguen decidiendo. No conoce el token del PANEL ni toca reservas.
-- Previo: guardar en Supabase > Vault el secreto «ical_github_dispatch» (token de GitHub limitado a este repositorio, permiso Actions: escritura).
-- Apagado: supabase/operacion/int64e7_disparador_desactivar.sql
begin;
create extension if not exists pg_net;
create extension if not exists pg_cron;
create schema if not exists hostal_ops;
revoke all on schema hostal_ops from public,anon,authenticated,service_role;
create or replace function hostal_ops.ical_dispatch(p_workflow text)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_token text; v_op text:=case p_workflow when 'ical-sync.yml' then 'sync' when 'ical-watchdog.yml' then 'check' end;
begin
 if v_op is null then raise exception 'WORKFLOW_NO_AUTORIZADO'; end if;
 select decrypted_secret into v_token from vault.decrypted_secrets where name='ical_github_dispatch';
 if coalesce(v_token,'')='' then raise exception 'FALTA_SECRETO_EN_VAULT'; end if;
 return net.http_post(
  url:='https://api.github.com/repos/anduschile/hostal-loreto-belen-panel/actions/workflows/'||p_workflow||'/dispatches',
  body:=jsonb_build_object('ref','master','inputs',jsonb_build_object('operation',v_op)),
  headers:=jsonb_build_object('Authorization','Bearer '||v_token,'Accept','application/vnd.github+json','Content-Type','application/json','User-Agent','hostal-ical-scheduler'),
  timeout_milliseconds:=10000);
end $$;
revoke all on function hostal_ops.ical_dispatch(text) from public,anon,authenticated,service_role;
select cron.schedule('hostal-ical-sync','7,37 * * * *',$$select hostal_ops.ical_dispatch('ical-sync.yml')$$);
select cron.schedule('hostal-ical-watchdog','22,52 * * * *',$$select hostal_ops.ical_dispatch('ical-watchdog.yml')$$);
commit;

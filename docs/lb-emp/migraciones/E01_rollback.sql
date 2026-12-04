-- Rollback de E01 (LB-EMP-01A / LB-EMP-02A) — ÚLTIMO RECURSO.
--
-- ESTRATEGIA PRINCIPAL DE REVERSIÓN: apagar LB_EMP_DOC_CONTROL (variable de entorno; sin bandera la aplicación no consulta nada de E01) y
-- CONSERVAR los datos. Con la bandera apagada los triggers de E01 siguen instalados pero son inertes mientras ninguna empresa tenga
-- seguimiento configurado (la configuración solo se escribe a través de la API protegida por la bandera): al crear o cambiar la empresa de
-- una reserva solo hacen una lectura de hostal_company_terms; si esa tabla no tiene filas con doc_tracking, no escriben nada. El único trigger
-- que escribe siempre que haya datos es el de eliminación de reservas, que ARCHIVA las referencias en el historial en vez de perderlas.
--
-- Este archivo ELIMINA estructuras y datos (condiciones por empresa, referencias, historial). Por eso se NIEGA a ejecutarse si existe
-- cualquier dato, salvo que la sesión declare explícitamente  set lb.emp_rollback_confirmar = 'ELIMINAR DATOS';  tras respaldar y evaluar.
-- No recomendado con datos reales sin un respaldo previo (pg_dump de las 6 tablas hostal_company_* / hostal_reservation_doc_terms /
-- hostal_doc_refs / hostal_emp_events). No afecta a hostal_quotes ni a las migraciones 01-03. Es transaccional.
begin;

do $$
declare n bigint := 0; t text;
begin
  foreach t in array array['hostal_company_terms','hostal_company_doc_groups','hostal_company_terms_log','hostal_reservation_doc_terms','hostal_doc_refs','hostal_emp_events'] loop
    if to_regclass('public.' || t) is not null then
      execute format('select count(*) from public.%I', t) into n;
      if n > 0 and coalesce(current_setting('lb.emp_rollback_confirmar', true), '') <> 'ELIMINAR DATOS' then
        raise exception 'ROLLBACK_BLOQUEADO: % contiene % filas. Apague LB_EMP_DOC_CONTROL en su lugar, o respalde y confirme con: set lb.emp_rollback_confirmar = ''ELIMINAR DATOS''', t, n
          using errcode = '42501';
      end if;
    end if;
  end loop;
end $$;

drop trigger if exists hostal_emp_snapshot_ins on public.hostal_reservations;
drop trigger if exists hostal_emp_snapshot_upd on public.hostal_reservations;
drop trigger if exists hostal_emp_archive_del on public.hostal_reservations;
drop function if exists public.hostal_emp_snapshot_trg();
drop function if exists public.hostal_emp_archive_on_delete_trg();
drop function if exists public.hostal_emp_doc_control(date,integer,integer);
drop function if exists public.hostal_emp_pending_verifications(integer,integer);
drop function if exists public.hostal_emp_verify_pending(bigint,text);
drop function if exists public.hostal_emp_mark_verification_pending(bigint,text,text);
drop function if exists public.hostal_emp_resolve_verification(bigint,bigint,jsonb,text);
drop function if exists public.hostal_emp_ver_state(bigint);
drop function if exists public.hostal_emp_checkout_review(bigint,boolean,text,text);
drop function if exists public.hostal_emp_record_historical_entry(bigint,text,text);
drop function if exists public.hostal_emp_coverage();
drop function if exists public.hostal_emp_incorporate_current(bigint,integer,text);
drop function if exists public.hostal_emp_incorporation_scope(bigint);
drop function if exists public.hostal_emp_resolve_company_change(bigint,text,text,text);
drop function if exists public.hostal_emp_incorporate_historical(bigint,text);
drop function if exists public.hostal_emp_adjust_reservation_terms(bigint,boolean,boolean,jsonb,text,text,text);
drop function if exists public.hostal_emp_invalidate_doc_ref(bigint,text,text);
drop function if exists public.hostal_emp_add_doc_ref(bigint,text,text,date,text,bigint,text,text);
drop function if exists public.hostal_emp_set_company_terms(bigint,jsonb,jsonb,text);
drop function if exists public.hostal_emp_snapshot_reservation(bigint,text,text);
drop function if exists public.hostal_emp_has_missing(jsonb);
drop function if exists public.hostal_emp_missing(bigint);
drop function if exists public.hostal_emp_company_groups(bigint);
drop function if exists public.hostal_emp_clean_groups(jsonb);
drop function if exists public.hostal_emp_is_service(text,text);
drop table if exists public.hostal_emp_events;
drop function if exists public.hostal_emp_events_append_only();
drop table if exists public.hostal_doc_refs;
drop table if exists public.hostal_reservation_doc_terms;
drop table if exists public.hostal_company_terms_log;
drop table if exists public.hostal_company_doc_groups;
drop table if exists public.hostal_company_terms;

commit;

-- Privilegios finales (esquema completo): ninguna función privilegiada de LB-COT-02 es ejecutable por PUBLIC, anon ni authenticated;
-- las tablas de historial y tokens no son accesibles para clientes; service_role conserva lo necesario.
\set ON_ERROR_STOP on
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'hostal\_quote%' or p.proname in ('hostal_quotes_guard','hostal_quotes_log_decision','hostal_reservations_inventory_guard','hostal_rooms_status_lock'))) = 13, 'se revisan las 13 funciones de LB-COT-02 (8 RPC + 5 de trigger)');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and (p.proname like 'hostal\_quote%' or p.proname in ('hostal_quotes_guard','hostal_quotes_log_decision','hostal_reservations_inventory_guard','hostal_rooms_status_lock'))
     and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE')
          or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))) = 0,
  'ninguna función de LB-COT-02 es ejecutable por PUBLIC, anon ni authenticated');
select lb_assert((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('hostal_quote_issue_link','hostal_quote_replace_links','hostal_quote_revoke_link','hostal_quote_record_decision','hostal_quote_set_status_manual','hostal_quote_notification_claim','hostal_quote_notification_result','hostal_quote_generate_reservations')
     and has_function_privilege('service_role', p.oid, 'EXECUTE')) = 8, 'las 8 RPC quedan ejecutables solo por service_role');
select lb_assert(not has_table_privilege('authenticated','public.hostal_quote_events','SELECT') and not has_table_privilege('anon','public.hostal_quote_events','SELECT')
  and not has_table_privilege('authenticated','public.hostal_quote_access_tokens','SELECT') and not has_table_privilege('anon','public.hostal_quote_access_tokens','SELECT'), 'historial y tokens: sin acceso para clientes');
select lb_assert(not has_table_privilege('service_role','public.hostal_quote_access_tokens','INSERT') and not has_table_privilege('service_role','public.hostal_quote_access_tokens','UPDATE'), 'los tokens solo se escriben mediante las RPC (ni service_role inserta ni actualiza directo)');
select lb_assert(not has_table_privilege('service_role','public.hostal_quote_events','UPDATE') and not has_table_privilege('service_role','public.hostal_quote_events','DELETE'), 'el historial es append-only también a nivel de privilegios');

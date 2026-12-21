-- TESTING ONLY. Deliberately OUTSIDE supabase/migrations: never include in release R2.
-- Operator must verify the real connection identity before setting this sentinel.
begin;
do $$ begin
  if current_setting('lb.release02.testing_project', true) is distinct from 'fswcpfscdanufxqlubut' then
    raise exception 'TESTING_TARGET_NOT_CONFIRMED';
  end if;
end $$;

-- One slot, forever occupied after issuance (also after expiry/consumption).
-- No renew/reset/delete RPC: another issuance requires a new explicit intervention.
create table public.lb_release02_direct_grant (
  singleton boolean primary key default true check (singleton),
  token_hash text not null check (token_hash ~ '^[a-f0-9]{64}$'),
  request_hash text not null check (request_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key text not null,
  issuer uuid not null,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > issued_at and expires_at <= issued_at + interval '300 seconds')
);
alter table public.lb_release02_direct_grant enable row level security;
revoke all on public.lb_release02_direct_grant from public, anon, authenticated, service_role;

create function public.lb_release02_issue(p_token_hash text, p_request_hash text,
  p_idempotency_key text, p_ttl_seconds integer, p_actor uuid)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := clock_timestamp(); v_expiry timestamptz;
begin
  if p_ttl_seconds is null or p_ttl_seconds not between 1 and 300 or
     p_idempotency_key is null or p_idempotency_key !~ '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' then
    raise exception 'INVALID_GRANT';
  end if;
  if exists (select 1 from public.hostal_reservations where source_idempotency_key = p_idempotency_key) then
    raise exception 'IDEMPOTENCY_ALREADY_PRESENT';
  end if;
  v_expiry := v_now + make_interval(secs => p_ttl_seconds);
  insert into public.lb_release02_direct_grant
    (token_hash, request_hash, idempotency_key, issuer, issued_at, expires_at)
    values (p_token_hash, p_request_hash, p_idempotency_key, p_actor, v_now, v_expiry);
  return v_expiry;
end $$;

create function public.lb_release02_consume(p_token_hash text, p_request_hash text, p_idempotency_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.lb_release02_direct_grant set consumed_at = clock_timestamp()
  where singleton and consumed_at is null and expires_at > clock_timestamp()
    and token_hash = p_token_hash and request_hash = p_request_hash and idempotency_key = p_idempotency_key;
  get diagnostics n = row_count;
  return n = 1;
end $$;
revoke all on function public.lb_release02_issue(text,text,text,integer,uuid) from public, anon, authenticated;
revoke all on function public.lb_release02_consume(text,text,text) from public, anon, authenticated;
grant execute on function public.lb_release02_issue(text,text,text,integer,uuid) to service_role;
grant execute on function public.lb_release02_consume(text,text,text) to service_role;
commit;

-- B, after session.sql. Every variable is synthetic and approved; no secrets in variables.
SAVEPOINT request_attempt;
SELECT * FROM public.hostal_public_create_request(
  p_check_in => :'check_in'::date, p_check_out => :'check_out'::date,
  p_room_type => :'room_type', p_adults => 2, p_children => 0,
  p_full_name => :'full_name', p_email => :'email', p_phone => NULL,
  p_notes => :'marker', p_client_ref => :'client_ref', p_hold_hours => 48,
  p_idempotency_key => :'idem', p_accepted_nightly_rate_clp => :accepted_rate::integer
);
-- No automatic commit. On expected rejection: ROLLBACK TO SAVEPOINT request_attempt; ROLLBACK;

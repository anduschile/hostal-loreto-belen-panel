-- A, after session.sql; variables room_type/rate_next/actor/marker approved for this run.
SELECT public.hostal_admin_upsert_public_rate(
  :'room_type', :rate_next::integer, :'actor', :'marker'
);
-- A keeps transaction open; B now invokes request.sql. Then A runs observe.sql.

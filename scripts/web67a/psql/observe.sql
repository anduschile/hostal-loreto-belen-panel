-- A, while B is waiting. aid/bid must be the two PIDs captured by session.sql in THIS run.
SELECT pg_stat_clear_snapshot();
SELECT clock_timestamp(), pid, application_name, state, wait_event_type, wait_event,
       pg_blocking_pids(pid) AS blocked_by
FROM pg_stat_activity
WHERE datname = current_database() AND pid IN (:aid::integer, :bid::integer);
SELECT pid, locktype, mode, granted, classid, objid, objsubid
FROM pg_locks
WHERE locktype = 'advisory' AND pid IN (:aid::integer, :bid::integer);
-- Require B waiting on advisory Lock, blocked_by includes A, matching granted/ungranted keys.
-- If absent: NOT ACCREDITED; cancel only B's command, ROLLBACK own sessions; stop this run.

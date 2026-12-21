-- Include after verifying the private libpq service targets testing; never standalone -f.
-- Two interactive psql processes stay open. Disconnecting rolls back this transaction.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '20s';
SET LOCAL statement_timeout = '30s';
SET LOCAL idle_in_transaction_session_timeout = '60s';
SELECT pg_backend_pid() AS own_pid, clock_timestamp(), current_user,
       current_setting('application_name') AS session_name,
       current_setting('transaction_isolation') AS isolation;
-- Leave open. Do not COMMIT until observe.sql has proved the expected blocking relation.

-- INT-64E7: apaga el reloj. No toca reservas, calendarios, extensiones ni el secreto. Se puede repetir.
begin;
select cron.unschedule(jobid) from cron.job where jobname in ('hostal-ical-sync','hostal-ical-watchdog');
drop function if exists hostal_ops.ical_dispatch(text);
drop schema if exists hostal_ops;
commit;

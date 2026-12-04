-- LB-EMP — Reancla las fechas de las reservas ficticias PRB-* para que PRB-001 vuelva a salir HOY (America/Punta_Arenas).
-- Úselo si pasaron días desde la semilla o si el día cambió durante las pruebas. Solo toca códigos PRB-%. Solo para el entorno de PRUEBAS.
do $$ begin
  if (select count(*) from public.hostal_reservations) > 50 then raise exception 'ABORTADO: base con más de 50 reservas'; end if;
end $$;
update public.hostal_reservations set check_in = check_in + d.n, check_out = check_out + d.n
from (select (timezone('America/Punta_Arenas', now())::date - (select check_out from public.hostal_reservations where code='PRB-001')) as n) d
where code like 'PRB-%' and d.n <> 0;

-- LB-36: reversión del traslado atómico. Elimina SOLO la función hostal_move_reservation.
-- No toca tablas ni datos. Las notas «Traslado de habitación: …» ya escritas en reservas quedan (son historial).
-- Tras revertir, desplegar también el código anterior (sin la ruta /api/reservations/[id]/move) o el traslado responderá 503.
begin;
drop function if exists public.hostal_move_reservation(bigint, bigint, bigint, date, date, text);
commit;

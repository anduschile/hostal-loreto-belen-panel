-- LB-COORD-42A — limpieza OPCIONAL (destructiva, requiere autorización expresa). SOLO testing fswcpfscdanufxqlubut.
-- Afecta únicamente códigos PRB42-% y huéspedes 'Persona Ficticia 42-%'. Antes, comprobar los conteos con los SELECT.
-- select count(*) from hostal_reservations where code like 'PRB42-%';   -- esperado 12
-- select count(*) from hostal_guests where full_name like 'Persona Ficticia 42-%'; -- esperado 12
delete from hostal_reservations where code like 'PRB42-%';
delete from hostal_guests where full_name like 'Persona Ficticia 42-%';

-- Reversión de SEG-05 / H-06: elimina SOLO los 2 triggers y las 2 funciones propios (hostal_*). No toca datos ni otros objetos.
-- Tras revertir, la API conserva su comprobación previa (sin garantía atómica).
begin;
drop trigger if exists hostal_users_guard_last_superadmin on public.hostal_users;
drop trigger if exists hostal_users_guard_truncate on public.hostal_users;
drop function if exists public.hostal_guard_last_superadmin();
drop function if exists public.hostal_guard_truncate_superadmin();
commit;

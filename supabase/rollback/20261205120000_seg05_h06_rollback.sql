-- Reversión de SEG-05 / H-06: elimina el trigger y su función. La API conserva su comprobación (sin garantía atómica).
begin;
drop trigger if exists hostal_users_guard_last_superadmin on public.hostal_users;
drop function if exists public.hostal_guard_last_superadmin();
commit;

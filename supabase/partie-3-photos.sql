-- Courses mensuelles — PARTIE 3 : photo facultative sur les dépenses
-- À lancer une seule fois dans Supabase > SQL Editor (après les parties 1 et 2).
-- Le script peut être relancé sans risque (il ne supprime aucune donnée).

-- ---------- Colonne photo sur les dépenses ---------------------------
-- Chemin du fichier dans le stockage, de la forme "<id du logement>/<nom>.jpg"

alter table public.expenses add column if not exists photo_path text;

alter table public.expenses drop constraint if exists expenses_photo_path_check;
alter table public.expenses add constraint expenses_photo_path_check
  check (photo_path is null or (photo_path like household_id::text || '/%' and char_length(photo_path) <= 200));

-- ---------- Espace de stockage privé pour les photos -----------------
-- 5 Mo max par fichier, images uniquement (l'appli compresse avant l'envoi).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Le premier dossier du chemin est l'id du logement : seuls ses membres y ont accès.
create or replace function public.can_access_receipt(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members
    where household_id::text = split_part(p_name, '/', 1) and user_id = auth.uid()
  )
$$;

revoke execute on function public.can_access_receipt(text) from public, anon;
grant execute on function public.can_access_receipt(text) to authenticated;

drop policy if exists receipts_select on storage.objects;
create policy receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.can_access_receipt(name));

drop policy if exists receipts_insert on storage.objects;
create policy receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and public.can_access_receipt(name));

-- Chacun ne peut supprimer que ses propres photos
drop policy if exists receipts_delete on storage.objects;
create policy receipts_delete on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and owner_id = auth.uid()::text);

-- Partie 3 terminée ✅

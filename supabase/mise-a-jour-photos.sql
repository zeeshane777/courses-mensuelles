-- Mise à jour : photo facultative + dépenses modifiables par tous les colocataires.
-- À coller dans Supabase > SQL Editor > Run. Peut être relancé sans risque.

alter table public.expenses add column if not exists photo_path text;

-- Tout membre peut corriger une dépense du logement (les mois clos restent verrouillés).
drop policy if exists ex_update on public.expenses;
create policy ex_update on public.expenses for update to authenticated
  using (public.is_member(household_id)) with check (public.is_member(household_id));

-- Espace privé pour les photos (5 Mo max par image)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('receipts', 'receipts', false, 5242880, array['image/jpeg'])
  on conflict (id) do nothing;

-- Les photos sont rangées par logement : <id du logement>/<fichier>.jpg
drop policy if exists receipts_select on storage.objects;
create policy receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and exists (select 1 from public.members m
    where m.user_id = auth.uid() and m.household_id::text = (storage.foldername(name))[1]));

drop policy if exists receipts_insert on storage.objects;
create policy receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and exists (select 1 from public.members m
    where m.user_id = auth.uid() and m.household_id::text = (storage.foldername(name))[1]));

-- Suppression : interdite pour les photos des mois clôturés
drop policy if exists receipts_delete on storage.objects;
create policy receipts_delete on storage.objects for delete to authenticated
  using (bucket_id = 'receipts'
    and exists (select 1 from public.members m
      where m.user_id = auth.uid() and m.household_id::text = (storage.foldername(name))[1])
    and not exists (select 1 from public.expenses e
      where e.photo_path = storage.objects.name and e.month <> public.paris_month()));

notify pgrst, 'reload schema';

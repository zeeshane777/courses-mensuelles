-- =====================================================================
--  Courses mensuelles — schéma de base de données (Supabase / Postgres)
--  À coller tel quel dans Supabase > SQL Editor > New query > Run.
--  Le script peut être relancé sans risque (il ne supprime aucune donnée).
-- =====================================================================

-- ---------- Fonctions utilitaires -----------------------------------

-- Premier jour du mois d'une date
create or replace function public.month_of(d date)
returns date language sql immutable as $$
  select make_date(extract(year from d)::int, extract(month from d)::int, 1)
$$;

-- Mois en cours, heure de Paris
create or replace function public.paris_month()
returns date language sql stable as $$
  select public.month_of((now() at time zone 'Europe/Paris')::date)
$$;

-- ---------- Tables ---------------------------------------------------

create table if not exists public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  invite_code text not null unique,
  created_by  uuid not null references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  start_month date not null
);

create table if not exists public.members (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40),
  joined_at    timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table if not exists public.contributions (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  amount       numeric(10,2) not null check (amount > 0 and amount <= 100000),
  day          date not null,
  month        date generated always as (public.month_of(day)) stored,
  note         text check (note is null or char_length(note) <= 120),
  created_at   timestamptz not null default now()
);

create table if not exists public.expenses (
  id           uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  amount       numeric(10,2) not null check (amount > 0 and amount <= 100000),
  day          date not null,
  month        date generated always as (public.month_of(day)) stored,
  description  text not null check (char_length(btrim(description)) between 1 and 200),
  created_at   timestamptz not null default now()
);

create index if not exists contributions_hh_month on public.contributions (household_id, month);
create index if not exists expenses_hh_month      on public.expenses (household_id, month);
create index if not exists members_user           on public.members (user_id);

-- ---------- Appartenance --------------------------------------------

create or replace function public.is_member(hh uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.members where household_id = hh and user_id = auth.uid())
$$;

-- ---------- Règles métier (appliquées côté serveur) ------------------
--  1. Seul le mois en cours est modifiable (mois clos = lecture seule).
--  2. La cagnotte ne peut jamais passer sous 0 €.
--  3. On ne peut pas déplacer une saisie vers un autre logement ou un autre auteur.

create or replace function public.guard_entry()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  cur_month date := public.paris_month();
  hh        uuid;
  delta     numeric := 0;
  balance   numeric;
  sign      int := case when tg_table_name = 'contributions' then 1 else -1 end;
begin
  if tg_op = 'DELETE' then
    hh := old.household_id;
    if public.month_of(old.day) <> cur_month then
      raise exception 'Ce mois est clôturé : il n''est plus modifiable.';
    end if;
    delta := sign * (0 - old.amount);
  elsif tg_op = 'UPDATE' then
    hh := new.household_id;
    if new.household_id <> old.household_id or new.user_id <> old.user_id then
      raise exception 'Modification non autorisée.';
    end if;
    if public.month_of(old.day) <> cur_month or public.month_of(new.day) <> cur_month then
      raise exception 'Ce mois est clôturé : il n''est plus modifiable.';
    end if;
    delta := sign * (new.amount - old.amount);
  else -- INSERT
    hh := new.household_id;
    if public.month_of(new.day) <> cur_month then
      raise exception 'La date doit être dans le mois en cours.';
    end if;
    delta := sign * new.amount;
  end if;

  if delta < 0 then
    -- verrou par logement : deux dépenses simultanées ne peuvent pas vider la cagnotte deux fois
    perform pg_advisory_xact_lock(hashtext(hh::text));
    select coalesce((select sum(amount) from public.contributions where household_id = hh), 0)
         - coalesce((select sum(amount) from public.expenses      where household_id = hh), 0)
      into balance;
    if balance + delta < 0 then
      raise exception 'Cagnotte insuffisante : il ne reste que % €.',
        replace(to_char(greatest(balance, 0), 'FM999999990.00'), '.', ',');
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists guard_contributions on public.contributions;
create trigger guard_contributions before insert or update or delete on public.contributions
  for each row execute function public.guard_entry();

drop trigger if exists guard_expenses on public.expenses;
create trigger guard_expenses before insert or update or delete on public.expenses
  for each row execute function public.guard_entry();

-- ---------- Sécurité : Row Level Security ---------------------------

alter table public.households    enable row level security;
alter table public.members       enable row level security;
alter table public.contributions enable row level security;
alter table public.expenses      enable row level security;

revoke all on public.households, public.members, public.contributions, public.expenses from anon;
revoke insert, update, delete on public.households from authenticated;
revoke insert, update, delete on public.members from authenticated;
grant select on public.households, public.members to authenticated;
grant update (display_name) on public.members to authenticated;
grant select, insert, update, delete on public.contributions, public.expenses to authenticated;

drop policy if exists hh_select on public.households;
create policy hh_select on public.households for select to authenticated using (public.is_member(id));

drop policy if exists mb_select on public.members;
create policy mb_select on public.members for select to authenticated using (public.is_member(household_id));
drop policy if exists mb_update on public.members;
create policy mb_update on public.members for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists ct_select on public.contributions;
create policy ct_select on public.contributions for select to authenticated using (public.is_member(household_id));
drop policy if exists ct_insert on public.contributions;
create policy ct_insert on public.contributions for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(household_id));
drop policy if exists ct_update on public.contributions;
create policy ct_update on public.contributions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ct_delete on public.contributions;
create policy ct_delete on public.contributions for delete to authenticated using (user_id = auth.uid());

drop policy if exists ex_select on public.expenses;
create policy ex_select on public.expenses for select to authenticated using (public.is_member(household_id));
drop policy if exists ex_insert on public.expenses;
create policy ex_insert on public.expenses for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(household_id));
drop policy if exists ex_update on public.expenses;
create policy ex_update on public.expenses for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists ex_delete on public.expenses;
create policy ex_delete on public.expenses for delete to authenticated using (user_id = auth.uid());

-- ---------- Logement : création, invitation, adhésion ----------------

create or replace function public.new_invite_code()
returns text language plpgsql volatile as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  b bytea := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
  code text := '';
begin
  for i in 0..7 loop
    code := code || substr(alphabet, (get_byte(b, i) % 31) + 1, 1);
  end loop;
  return code;
end $$;

create or replace function public.create_household(p_name text, p_display_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare hid uuid; code text;
begin
  if auth.uid() is null then raise exception 'Connexion requise.'; end if;
  loop
    code := public.new_invite_code();
    exit when not exists (select 1 from public.households where invite_code = code);
  end loop;
  insert into public.households (name, invite_code, created_by, start_month)
    values (btrim(p_name), code, auth.uid(), public.paris_month())
    returning id into hid;
  insert into public.members (household_id, user_id, display_name)
    values (hid, auth.uid(), btrim(p_display_name));
  return hid;
end $$;

create or replace function public.invite_info(p_code text)
returns table (name text, member_count int) language sql stable security definer set search_path = public as $$
  select h.name, (select count(*)::int from public.members m where m.household_id = h.id)
  from public.households h where h.invite_code = upper(btrim(p_code))
$$;

create or replace function public.join_household(p_code text, p_display_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Connexion requise.'; end if;
  select id into hid from public.households where invite_code = upper(btrim(p_code));
  if hid is null then raise exception 'Code d''invitation invalide.'; end if;
  if exists (select 1 from public.members where household_id = hid and user_id = auth.uid()) then
    return hid;
  end if;
  if (select count(*) from public.members where household_id = hid) >= 20 then
    raise exception 'Ce logement est complet (20 colocataires maximum).';
  end if;
  insert into public.members (household_id, user_id, display_name)
    values (hid, auth.uid(), btrim(p_display_name));
  return hid;
end $$;

-- Change le code d'invitation (réservé au créateur du logement)
create or replace function public.regenerate_invite(p_household uuid)
returns text language plpgsql security definer set search_path = public as $$
declare code text;
begin
  if not exists (select 1 from public.households where id = p_household and created_by = auth.uid()) then
    raise exception 'Seul le créateur du logement peut changer le code.';
  end if;
  loop
    code := public.new_invite_code();
    exit when not exists (select 1 from public.households where invite_code = code);
  end loop;
  update public.households set invite_code = code where id = p_household;
  return code;
end $$;

revoke execute on function public.create_household(text, text), public.join_household(text, text),
  public.invite_info(text), public.regenerate_invite(uuid) from public, anon;
grant execute on function public.create_household(text, text), public.join_household(text, text),
  public.invite_info(text), public.regenerate_invite(uuid) to authenticated;

-- ---------- Temps réel ----------------------------------------------

do $$
declare t text;
begin
  foreach t in array array['contributions', 'expenses', 'members', 'households'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------- Photos des dépenses (facultatives) ---------------------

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

-- Terminé ✅

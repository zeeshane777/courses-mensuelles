-- Courses mensuelles — PARTIE 1 / 2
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

-- Partie 1 terminée ✅ Lance maintenant la partie 2.

-- Courses mensuelles — PARTIE 2 / 2 (à lancer après la partie 1)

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

-- Terminé ✅

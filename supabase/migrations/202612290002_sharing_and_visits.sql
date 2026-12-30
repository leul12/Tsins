-- Visits are generated with suggested dates; this marks the ones a member has
-- replaced with a real appointment.
alter table public.checkups
  add column date_confirmed boolean not null default false;

-- Owners can remove a partner, and a partner can leave.
create policy "Owners remove partners and partners leave" on public.members
  for delete to authenticated
  using (
    role = 'partner'
    and (
      user_id = auth.uid()
      or exists (
        select 1 from public.pregnancies p
        where p.id = members.pregnancy_id and p.owner_user_id = auth.uid()
      )
    )
  );
grant delete on public.members to authenticated;

create policy "Owners cancel invites" on public.pregnancy_invites
  for delete to authenticated
  using (
    exists (
      select 1 from public.pregnancies p
      where p.id = pregnancy_invites.pregnancy_id and p.owner_user_id = auth.uid()
    )
  );
grant delete on public.pregnancy_invites to authenticated;

-- Names and emails of the people on a pregnancy, visible only to its members.
-- Pending invitations are visible only to the owner.
create or replace function public.pregnancy_people(target_id uuid)
returns table (kind text, id uuid, name text, email text, role text)
language sql
stable
security definer
set search_path = public
as $$
  select 'member', u.id, u.name, u.email, m.role
  from public.members m
  join public.users u on u.id = m.user_id
  where m.pregnancy_id = target_id
    and public.is_pregnancy_member(target_id)
  union all
  select 'invite', i.id, '', i.email, 'partner'
  from public.pregnancy_invites i
  join public.pregnancies p on p.id = i.pregnancy_id
  where i.pregnancy_id = target_id
    and p.owner_user_id = auth.uid();
$$;
revoke all on function public.pregnancy_people(uuid) from public, anon;
grant execute on function public.pregnancy_people(uuid) to authenticated;

-- Due-date changes should reach the partner's phone live, like visits and logs.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pregnancies'
  ) then
    alter publication supabase_realtime add table public.pregnancies;
  end if;
end;
$$;

-- A visit's reminders are stored by visit id, so remove them with the visit.
create or replace function public.delete_checkup_reminders()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.reminders
  where pregnancy_id = old.pregnancy_id and milestone_key = old.id::text;
  return old;
end;
$$;
revoke all on function public.delete_checkup_reminders() from public, anon, authenticated;

create trigger checkups_delete_reminders
  after delete on public.checkups
  for each row execute function public.delete_checkup_reminders();

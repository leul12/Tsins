create extension if not exists pgcrypto;

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  name text not null default '',
  auth_provider text not null default 'email',
  created_at timestamptz not null default now()
);

create table public.pregnancies (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references public.users(id) on delete cascade,
  due_date date not null,
  lmp_date date,
  guideline_set text not null default 'ethiopia',
  created_at timestamptz not null default now()
);

create table public.members (
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  role text not null check (role in ('owner', 'partner')),
  joined_at timestamptz not null default now(),
  primary key (pregnancy_id, user_id)
);

create table public.guideline_items (
  id uuid primary key default gen_random_uuid(),
  guideline_set text not null,
  week_start integer not null check (week_start between 1 and 42),
  week_end integer not null check (week_end between week_start and 42),
  visit_type text not null,
  label text not null,
  items_json jsonb not null default '[]'::jsonb,
  reminder_offset_days integer not null default 2 check (reminder_offset_days >= 0),
  cadence_days integer,
  unique (guideline_set, week_start, week_end, visit_type)
);

create table public.checkups (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  scheduled_at timestamptz not null,
  label text not null default 'Pregnancy checkup',
  reminder_offset_days integer not null default 2 check (reminder_offset_days >= 0),
  location text,
  clinician text,
  notes text,
  results_json jsonb not null default '{}'::jsonb,
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'missed')),
  unique (pregnancy_id, scheduled_at)
);

create table public.checkup_items (
  id uuid primary key default gen_random_uuid(),
  checkup_id uuid not null references public.checkups(id) on delete cascade,
  item_key text not null,
  label text not null,
  done boolean not null default false,
  result_text text,
  unique (checkup_id, item_key)
);

create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  checkup_id uuid not null references public.checkups(id) on delete cascade,
  file_url text not null,
  type text not null,
  unique (checkup_id, file_url)
);

create table public.log_entries (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  type text not null check (type in ('weight', 'bp', 'fundal_height', 'symptom', 'note', 'movement')),
  value_json jsonb not null default '{}'::jsonb,
  logged_at timestamptz not null default now()
);

create table public.milestones (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  key text not null,
  week_start integer not null,
  week_end integer not null,
  label text not null,
  status text not null default 'upcoming' check (status in ('upcoming', 'completed', 'skipped')),
  unique (pregnancy_id, key)
);

create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  milestone_key text,
  fire_at timestamptz not null,
  sent_at timestamptz,
  unique (pregnancy_id, user_id, milestone_key)
);

create table public.pregnancy_invites (
  id uuid primary key default gen_random_uuid(),
  pregnancy_id uuid not null references public.pregnancies(id) on delete cascade,
  email text not null,
  invited_by uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (pregnancy_id, email)
);

create index checkups_pregnancy_scheduled_idx on public.checkups (pregnancy_id, scheduled_at);
create index logs_pregnancy_logged_idx on public.log_entries (pregnancy_id, logged_at desc);
create index reminders_user_fire_idx on public.reminders (user_id, fire_at);

create or replace function public.is_pregnancy_member(target_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members
    where pregnancy_id = target_id and user_id = auth.uid()
  );
$$;

create or replace function public.checkup_pregnancy_id(target_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select pregnancy_id from public.checkups where id = target_id;
$$;

create or replace function public.add_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.users (id, email, name, auth_provider)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data ->> 'name', ''),
    coalesce(new.raw_app_meta_data ->> 'provider', 'email')
  )
  on conflict (id) do update set email = excluded.email;

  insert into public.members (pregnancy_id, user_id, role)
  select i.pregnancy_id, new.id, 'partner'
  from public.pregnancy_invites i
  where lower(i.email) = lower(coalesce(new.email, ''))
  on conflict do nothing;

  delete from public.pregnancy_invites
  where lower(email) = lower(coalesce(new.email, ''));
  return new;
end;
$$;

create trigger auth_user_profile_created
after insert on auth.users
for each row execute procedure public.add_user_profile();

insert into public.users (id, email, name, auth_provider)
select
  id,
  lower(coalesce(email, '')),
  coalesce(raw_user_meta_data ->> 'name', ''),
  coalesce(raw_app_meta_data ->> 'provider', 'email')
from auth.users
on conflict (id) do nothing;

create or replace function public.initialize_pregnancy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  item record;
  visit_date date;
  pregnancy_start date := new.due_date - 280;
  first_week integer;
  last_week integer;
  step_days integer;
  visit_id uuid;
begin
  insert into public.members (pregnancy_id, user_id, role)
  values (new.id, new.owner_user_id, 'owner');

  for item in
    select * from public.guideline_items where guideline_set = new.guideline_set
  loop
    step_days := coalesce(item.cadence_days, (item.week_end - item.week_start + 1) * 7);
    if item.cadence_days is null then
      first_week := (item.week_start + item.week_end) / 2;
      last_week := first_week;
    else
      first_week := item.week_start;
      last_week := item.week_end;
    end if;

    for visit_date in
      select pregnancy_start + ((week_number - 1) * 7)
      from generate_series(first_week, last_week, greatest(1, ceil(step_days::numeric / 7)::integer)) as weeks(week_number)
    loop
      insert into public.checkups (pregnancy_id, scheduled_at, label, reminder_offset_days)
      values (new.id, (visit_date + time '12:00') at time zone 'UTC', item.label, item.reminder_offset_days)
      on conflict (pregnancy_id, scheduled_at) do update
      set reminder_offset_days = least(checkups.reminder_offset_days, excluded.reminder_offset_days);

      select id into visit_id
      from public.checkups
      where pregnancy_id = new.id and scheduled_at = (visit_date + time '12:00') at time zone 'UTC';

      update public.checkups
      set label = case
        when label = 'Pregnancy checkup' then item.label
        when position(item.label in label) = 0 then label || ' / ' || item.label
        else label
      end
      where id = visit_id;

      insert into public.checkup_items (checkup_id, item_key, label)
      select visit_id,
             lower(regexp_replace(checklist.label, '[^a-zA-Z0-9]+', '_', 'g')),
             checklist.label
      from jsonb_array_elements_text(item.items_json) as checklist(label)
      on conflict (checkup_id, item_key) do nothing;
    end loop;
  end loop;

  for first_week in 1..41 loop
    insert into public.milestones (pregnancy_id, key, week_start, week_end, label)
    values (new.id, 'week-' || first_week, first_week, first_week, 'Week ' || first_week);
  end loop;
  return new;
end;
$$;

create trigger pregnancy_created_initialize
after insert on public.pregnancies
for each row execute procedure public.initialize_pregnancy();

create or replace function public.preserve_log_author()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.user_id <> old.user_id then
    raise exception 'Log entry author cannot be changed';
  end if;
  return new;
end;
$$;

create trigger log_entry_author_immutable
before update on public.log_entries
for each row execute procedure public.preserve_log_author();

alter table public.users enable row level security;
alter table public.pregnancies enable row level security;
alter table public.members enable row level security;
alter table public.checkups enable row level security;
alter table public.checkup_items enable row level security;
alter table public.attachments enable row level security;
alter table public.log_entries enable row level security;
alter table public.milestones enable row level security;
alter table public.reminders enable row level security;
alter table public.guideline_items enable row level security;
alter table public.pregnancy_invites enable row level security;

create policy "Users read own profile" on public.users for select to authenticated using (id = auth.uid());
create policy "Users update own profile" on public.users for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "Pregnancy members read" on public.pregnancies for select to authenticated using (public.is_pregnancy_member(id));
create policy "Users create owned pregnancy" on public.pregnancies for insert to authenticated with check (owner_user_id = auth.uid());
create policy "Owners update pregnancy" on public.pregnancies for update to authenticated using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());
create policy "Owners delete pregnancy" on public.pregnancies for delete to authenticated using (owner_user_id = auth.uid());
create policy "Members read membership" on public.members for select to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members read checkups" on public.checkups for select to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members create checkups" on public.checkups for insert to authenticated with check (public.is_pregnancy_member(pregnancy_id));
create policy "Members update checkups" on public.checkups for update to authenticated using (public.is_pregnancy_member(pregnancy_id)) with check (public.is_pregnancy_member(pregnancy_id));
create policy "Members delete checkups" on public.checkups for delete to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members read checkup items" on public.checkup_items for select to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members create checkup items" on public.checkup_items for insert to authenticated with check (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members update checkup items" on public.checkup_items for update to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id))) with check (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members delete checkup items" on public.checkup_items for delete to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members read attachments" on public.attachments for select to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members create attachments" on public.attachments for insert to authenticated with check (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members update attachments" on public.attachments for update to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id))) with check (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members delete attachments" on public.attachments for delete to authenticated using (public.is_pregnancy_member(public.checkup_pregnancy_id(checkup_id)));
create policy "Members read logs" on public.log_entries for select to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members create logs as self" on public.log_entries for insert to authenticated with check (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid());
create policy "Members update logs" on public.log_entries for update to authenticated using (public.is_pregnancy_member(pregnancy_id)) with check (public.is_pregnancy_member(pregnancy_id));
create policy "Members delete logs" on public.log_entries for delete to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members read milestones" on public.milestones for select to authenticated using (public.is_pregnancy_member(pregnancy_id));
create policy "Members update milestones" on public.milestones for update to authenticated using (public.is_pregnancy_member(pregnancy_id)) with check (public.is_pregnancy_member(pregnancy_id));
create policy "Members read own reminders" on public.reminders for select to authenticated using (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid());
create policy "Members create own reminders" on public.reminders for insert to authenticated with check (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid());
create policy "Members update own reminders" on public.reminders for update to authenticated using (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid()) with check (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid());
create policy "Members delete own reminders" on public.reminders for delete to authenticated using (public.is_pregnancy_member(pregnancy_id) and user_id = auth.uid());
create policy "Authenticated read guideline items" on public.guideline_items for select to authenticated using (true);
create policy "Owners read own pending invites" on public.pregnancy_invites for select to authenticated using (public.is_pregnancy_member(pregnancy_id) and exists (select 1 from public.members m where m.pregnancy_id = pregnancy_invites.pregnancy_id and m.user_id = auth.uid() and m.role = 'owner'));

insert into storage.buckets (id, name, public)
values ('checkup-attachments', 'checkup-attachments', false)
on conflict (id) do nothing;

create policy "Members read checkup files" on storage.objects for select to authenticated
using (bucket_id = 'checkup-attachments' and public.is_pregnancy_member((storage.foldername(name))[1]::uuid));
create policy "Members upload checkup files" on storage.objects for insert to authenticated
with check (bucket_id = 'checkup-attachments' and public.is_pregnancy_member((storage.foldername(name))[1]::uuid));
create policy "Members delete checkup files" on storage.objects for delete to authenticated
using (bucket_id = 'checkup-attachments' and public.is_pregnancy_member((storage.foldername(name))[1]::uuid));

do $$
declare
  table_name text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  foreach table_name in array array['checkups', 'checkup_items', 'attachments', 'log_entries'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname::text = 'public'
        and tablename::text = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end;
$$;

grant select, update on public.users to authenticated;
grant select, insert, update, delete on public.pregnancies to authenticated;
grant select on public.members to authenticated;
grant select, insert, update, delete on public.checkups to authenticated;
grant select, insert, update, delete on public.checkup_items to authenticated;
grant select, insert, update, delete on public.attachments to authenticated;
grant select, insert, update, delete on public.log_entries to authenticated;
grant select, update on public.milestones to authenticated;
grant select, insert, update, delete on public.reminders to authenticated;
grant select on public.guideline_items to authenticated;
grant select on public.pregnancy_invites to authenticated;

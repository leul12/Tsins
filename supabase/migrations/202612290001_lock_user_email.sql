-- invite-partner looks accounts up by public.users.email, so users must not be
-- able to change it themselves. They may still edit their display name.
revoke update on public.users from anon, authenticated;
grant update (name) on public.users to authenticated;

-- Restore any profile email that no longer matches the verified auth record.
update public.users as profile
set email = lower(coalesce(account.email, ''))
from auth.users as account
where account.id = profile.id
  and profile.email is distinct from lower(coalesce(account.email, ''));

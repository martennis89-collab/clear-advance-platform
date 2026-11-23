-- 0037_newsletter_default_on.sql - the newsletter module is on for every clinic.
--
-- Decided by Martin on 22 November 2026: patient education is part of what
-- every client gets, not something an operator switches on one clinic at a
-- time. So every existing clinic gets a settings row with the module on, and
-- every clinic created from now on gets one at birth.
--
-- What this turns on is the SCREENS and the form opt-in. It turns on no
-- sending. Each row arrives with `sending_enabled = false`, no sender address
-- and `sender_verified = false`, the global switch stays as it is (paused), and
-- an issue still needs a clinician's review and the clinic's own approval. An
-- operator can still switch the module off for one clinic, and that is kept:
-- an existing row is never overwritten here.
--
-- Clinics only. An e-commerce client has no patients and no clinic dashboard.
--
-- Re-runnable.

insert into public.newsletter_settings (organization_id, enabled)
select o.id, true
from public.organizations o
where o.client_type <> 'ecommerce'
on conflict (organization_id) do nothing;

create or replace function app.newsletter_default_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.client_type <> 'ecommerce' then
    insert into public.newsletter_settings (organization_id, enabled)
    values (new.id, true)
    on conflict (organization_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists organizations_newsletter_default on public.organizations;
create trigger organizations_newsletter_default
  after insert on public.organizations
  for each row execute function app.newsletter_default_settings();

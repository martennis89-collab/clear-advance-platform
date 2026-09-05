-- 0003_pipeline.sql — V0.3 CRM pipeline.
--
-- This is the milestone that turns a lead list into conversion signal. Until a
-- lead can move New -> Contacted -> Qualified -> Booked -> Attended -> Won/Lost,
-- the only event we could ever send back to Meta or Google is "someone filled in
-- a form" - which is exactly the signal that makes ad platforms chase junk.
--
-- Every transition is recorded, by the database rather than by the application,
-- so the timeline is trustworthy enough to become an ad-platform event later.

-- ---------------------------------------------------------------- leads
alter table public.leads
  add column updated_at timestamptz not null default now();

-- Where the clinic's "you have a new lead" email goes. Null = notifications off.
alter table public.organizations
  add column notification_email text;

-- ------------------------------------------------------- status history
create table public.lead_status_history (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,
  from_status     public.lead_status,
  to_status       public.lead_status not null,
  -- Null when the row was written by the ingestion route, which has an API key
  -- rather than a user session.
  changed_by      uuid references auth.users (id) on delete set null,
  note            text,
  created_at      timestamptz not null default now()
);

create index lead_status_history_lead_idx
  on public.lead_status_history (lead_id, created_at desc);

-- A trigger, not application code: a transition that happens through psql, a
-- script or a future endpoint must still land in the timeline. There is exactly
-- one way for history to be written and it cannot be bypassed.
create function app.record_lead_status_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.lead_status_history
      (organization_id, lead_id, from_status, to_status, changed_by)
    values (new.organization_id, new.id, null, new.status, auth.uid());
    return new;
  end if;

  if new.status is distinct from old.status then
    insert into public.lead_status_history
      (organization_id, lead_id, from_status, to_status, changed_by)
    values (new.organization_id, new.id, old.status, new.status, auth.uid());
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create trigger leads_status_history_insert
  after insert on public.leads
  for each row execute function app.record_lead_status_change();

create trigger leads_status_history_update
  before update on public.leads
  for each row execute function app.record_lead_status_change();

-- --------------------------------------------------------- appointments
create type public.appointment_status as enum (
  'scheduled', 'attended', 'no_show', 'cancelled'
);

create table public.appointments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,
  scheduled_at    timestamptz not null,
  status          public.appointment_status not null default 'scheduled',
  note            text,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index appointments_org_scheduled_idx
  on public.appointments (organization_id, scheduled_at desc);
create index appointments_lead_idx on public.appointments (lead_id);

-- -------------------------------------------------------------------- RLS
alter table public.lead_status_history enable row level security;
alter table public.appointments        enable row level security;

create policy "status history readable by org members and platform admins"
  on public.lead_status_history for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- No insert policy: history is written by the trigger (security definer), never
-- by hand. Nobody gets to author a transition that did not happen.

create policy "appointments readable by org members and platform admins"
  on public.appointments for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

create policy "appointments writable by org members and platform admins"
  on public.appointments for insert to authenticated
  with check (app.is_org_member(organization_id) or app.is_platform_admin());

create policy "appointments updatable by org members and platform admins"
  on public.appointments for update to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin())
  with check (app.is_org_member(organization_id) or app.is_platform_admin());

-- Leads captured before this migration never fired the trigger. They were all
-- created as 'new', so give them the opening entry rather than an empty timeline.
insert into public.lead_status_history (organization_id, lead_id, from_status, to_status, created_at)
select l.organization_id, l.id, null, 'new'::public.lead_status, l.created_at
from public.leads l
where not exists (
  select 1 from public.lead_status_history h where h.lead_id = l.id
);

-- 0008_delivery.sql — V0.6 delivery.
--
-- Where the conversion stream finally leaves the building:
--
--   tracking_events -> event_deliveries -> the client's Stape container
--                                       -> Meta, Google, GA4
--
-- Two tables, and the split between them matters. `tracking_events` stays
-- immutable - it is the record of what happened, and we report it to ad
-- platforms as fact. Delivery is mutable by nature (attempts, failures,
-- retries), so it lives in its own table rather than being allowed to mutate
-- the event stream.
--
-- Credentials: an integration holds an endpoint and a shared secret, not a Meta
-- CAPI token or a Google refresh token. The client's Stape container holds
-- those and fans the event out. A dump of this database therefore does not hand
-- anyone the ability to write conversions into a client's ad account.

create table public.integrations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,

  provider        text not null default 'stape',
  -- The client's own first-party endpoint, e.g. https://t.diamondclinic.bg/ca.
  -- It must sit on the same registrable domain as their landing page or the
  -- cookies stop being first-party and the whole exercise is pointless.
  endpoint_url    text not null check (endpoint_url ~ '^https://'),
  -- Sent as a bearer token so the container can reject anything that is not us.
  -- A webhook secret, not an ad-platform credential.
  secret          text,

  enabled         boolean not null default false,
  -- Routes events to the container's test path so a new client can be proved
  -- before real conversions start moving.
  test_mode       boolean not null default false,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- One destination per organisation. The container fans out to Meta, Google
  -- and GA4; we do not need to know about them individually.
  constraint integrations_organization_key unique (organization_id)
);

create type public.delivery_status as enum (
  'pending',
  'delivered',
  'failed',
  'skipped_no_consent',
  'skipped_no_integration'
);

create table public.event_deliveries (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  tracking_event_id uuid not null references public.tracking_events (id) on delete cascade,

  status            public.delivery_status not null default 'pending',
  attempts          integer not null default 0,
  last_error        text,
  next_attempt_at   timestamptz not null default now(),
  delivered_at      timestamptz,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint event_deliveries_event_key unique (tracking_event_id)
);

create index event_deliveries_due_idx
  on public.event_deliveries (status, next_attempt_at)
  where status in ('pending', 'failed');
create index event_deliveries_org_idx on public.event_deliveries (organization_id, status);

-- ------------------------------------------------- queue on event creation
-- Consent is decided here, once, and recorded. A lead who refused marketing
-- consent gets a delivery row marked skipped_no_consent rather than no row at
-- all: "we deliberately did not send this" is a different fact from "we forgot",
-- and only one of them is defensible if anyone ever asks.
create function app.queue_event_delivery()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  has_consent boolean;
  has_integration boolean;
  queued public.delivery_status;
begin
  select l.consent_marketing into has_consent
  from public.leads l
  where l.id = new.lead_id;

  select exists (
    select 1 from public.integrations i
    where i.organization_id = new.organization_id and i.enabled
  ) into has_integration;

  if not coalesce(has_consent, false) then
    queued := 'skipped_no_consent';
  elsif not has_integration then
    queued := 'skipped_no_integration';
  else
    queued := 'pending';
  end if;

  insert into public.event_deliveries
    (organization_id, tracking_event_id, status)
  values (new.organization_id, new.id, queued)
  on conflict (tracking_event_id) do nothing;

  return new;
end;
$$;

create trigger tracking_events_queue_delivery
  after insert on public.tracking_events
  for each row execute function app.queue_event_delivery();

-- -------------------------------------------------------------------- RLS
alter table public.integrations     enable row level security;
alter table public.event_deliveries enable row level security;

-- Integrations are Clear Advance's plumbing, not the clinic's. A clinic user
-- has no reason to read an endpoint or a secret, so they cannot.
create policy "integrations readable by platform admins"
  on public.integrations for select to authenticated
  using (app.is_platform_admin());

-- Delivery state is legitimately interesting to the clinic: it is the honest
-- answer to "is my tracking working?". The event it points at is already
-- visible to them.
create policy "deliveries readable by org members and platform admins"
  on public.event_deliveries for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- No insert, update or delete for `authenticated` on either table. Integrations
-- are provisioned with the service role; delivery state is written only by the
-- dispatcher.

-- ------------------------------------------------------------------ backfill
-- Events that already exist deserve a delivery row too, decided by the same
-- rules. Without this the stream we built in V0.5 would never be sent.
insert into public.event_deliveries (organization_id, tracking_event_id, status)
select
  e.organization_id,
  e.id,
  case
    when not coalesce(l.consent_marketing, false) then 'skipped_no_consent'
    when not exists (
      select 1 from public.integrations i
      where i.organization_id = e.organization_id and i.enabled
    ) then 'skipped_no_integration'
    else 'pending'
  end::public.delivery_status
from public.tracking_events e
join public.leads l on l.id = e.lead_id
on conflict (tracking_event_id) do nothing;

-- 0007_tracking_events.sql — V0.5 event engine.
--
-- The stream that V0.6 will eventually send to Stape, Meta and Google. Nothing
-- here talks to an ad platform; this milestone is only about producing a
-- correct, complete, append-only record of what actually happened.
--
-- Events are derived by trigger from the rows that already prove the fact -
-- lead_status_history and sales - rather than being written by application
-- code. That matters more here than anywhere else in the schema: an event
-- stream we send to Meta and Google as ground truth must not be something an
-- endpoint can invent. There is no insert policy at all; the only way in is a
-- transition or a sale that really occurred.

create type public.tracking_event_name as enum (
  'lead_created',
  'lead_qualified',
  'appointment_booked',
  'appointment_attended',
  'sale'
);

create table public.tracking_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,

  event_name      public.tracking_event_name not null,
  -- When the thing happened, not when we noticed. Ad platforms attribute on this.
  occurred_at     timestamptz not null,

  -- Only a sale carries money. Everything else is a milestone without a value,
  -- and a nullable column says that far more honestly than a zero would.
  value_minor     bigint check (value_minor is null or value_minor > 0),
  currency        text check (currency is null or currency ~ '^[A-Z]{3}$'),

  -- Deduplication key sent alongside the event. For lead_created this is the
  -- landing page's own event id, so the server copy and the browser pixel
  -- collapse into one conversion instead of counting twice.
  event_id        text not null,

  -- The row that proves this event: a lead_status_history id, or a sales id.
  source_id       uuid,

  created_at      timestamptz not null default now(),

  constraint tracking_events_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade,

  constraint tracking_events_value_requires_currency
    check ((value_minor is null) = (currency is null)),

  constraint tracking_events_org_event_id_key unique (organization_id, event_id)
);

create index tracking_events_org_occurred_idx
  on public.tracking_events (organization_id, occurred_at desc);
create index tracking_events_lead_idx on public.tracking_events (lead_id);
create index tracking_events_name_idx on public.tracking_events (organization_id, event_name);

-- --------------------------------------------------- events from transitions
-- Every pipeline movement already lands in lead_status_history. Deriving from
-- that table rather than from `leads` means one code path produces both the
-- human timeline and the machine event stream, and they cannot drift apart.
--
-- Note what is absent: `won` emits nothing. A won lead with no sale row has no
-- value, and a valueless conversion is precisely the signal that teaches ad
-- platforms to buy cheap rubbish. The sale event below carries the money.
create function app.emit_event_from_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  emitted public.tracking_event_name;
  lead_event_id text;
begin
  if new.from_status is null and new.to_status = 'new' then
    emitted := 'lead_created';
  elsif new.to_status = 'qualified' then
    emitted := 'lead_qualified';
  elsif new.to_status = 'booked' then
    emitted := 'appointment_booked';
  elsif new.to_status = 'attended' then
    emitted := 'appointment_attended';
  else
    return new;
  end if;

  -- Reuse the landing page's event id for lead_created so Meta deduplicates the
  -- browser pixel against our server copy. Later events have no browser
  -- counterpart, so they get an id of their own.
  if emitted = 'lead_created' then
    select l.event_id into lead_event_id from public.leads l where l.id = new.lead_id;
  end if;

  insert into public.tracking_events
    (organization_id, lead_id, event_name, occurred_at, event_id, source_id)
  values (
    new.organization_id,
    new.lead_id,
    emitted,
    new.created_at,
    coalesce(lead_event_id, gen_random_uuid()::text),
    new.id
  )
  on conflict (organization_id, event_id) do nothing;

  return new;
end;
$$;

create trigger lead_status_history_emit_event
  after insert on public.lead_status_history
  for each row execute function app.emit_event_from_status();

-- --------------------------------------------------------- events from sales
create function app.emit_event_from_sale()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.tracking_events
    (organization_id, lead_id, event_name, occurred_at, value_minor, currency,
     event_id, source_id)
  values (
    new.organization_id,
    new.lead_id,
    'sale',
    new.occurred_at,
    new.amount_minor,
    new.currency,
    gen_random_uuid()::text,
    new.id
  );

  return new;
end;
$$;

create trigger sales_emit_event
  after insert on public.sales
  for each row execute function app.emit_event_from_sale();

-- -------------------------------------------------------------------- RLS
alter table public.tracking_events enable row level security;

create policy "tracking events readable by org members and platform admins"
  on public.tracking_events for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Deliberately no insert, update or delete policy for `authenticated`. The
-- stream is append-only and trigger-written. Nobody edits history that we are
-- about to report to an ad platform as fact.

-- ------------------------------------------------------------------ backfill
-- Transitions and sales that happened before this migration are just as real as
-- the ones after it. Derived the same way, from the same source rows.
insert into public.tracking_events
  (organization_id, lead_id, event_name, occurred_at, event_id, source_id)
select
  h.organization_id,
  h.lead_id,
  case
    when h.from_status is null and h.to_status = 'new' then 'lead_created'
    when h.to_status = 'qualified' then 'lead_qualified'
    when h.to_status = 'booked' then 'appointment_booked'
    when h.to_status = 'attended' then 'appointment_attended'
  end::public.tracking_event_name,
  h.created_at,
  case
    when h.from_status is null and h.to_status = 'new'
      then coalesce(l.event_id, gen_random_uuid()::text)
    else gen_random_uuid()::text
  end,
  h.id
from public.lead_status_history h
join public.leads l on l.id = h.lead_id
where (h.from_status is null and h.to_status = 'new')
   or h.to_status in ('qualified', 'booked', 'attended')
on conflict (organization_id, event_id) do nothing;

insert into public.tracking_events
  (organization_id, lead_id, event_name, occurred_at, value_minor, currency,
   event_id, source_id)
select
  s.organization_id,
  s.lead_id,
  'sale',
  s.occurred_at,
  s.amount_minor,
  s.currency,
  gen_random_uuid()::text,
  s.id
from public.sales s
on conflict (organization_id, event_id) do nothing;

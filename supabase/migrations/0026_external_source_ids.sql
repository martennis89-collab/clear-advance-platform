-- Idempotency for facts written by another system.
--
-- A person typing a sale into the console cannot easily submit it twice. A CRM
-- retrying a webhook does it routinely -- and today a retry creates a second
-- sale, a second tracking event with a different id, and therefore a second
-- Purchase in Meta. Revenue would be reported twice and the bidding algorithm
-- would learn that a patient is worth double.
--
-- So a fact that originated elsewhere carries the id it had there. The unique
-- constraint is what makes a retry safe: the second write collides instead of
-- duplicating, and the caller is handed the record that already exists.
--
-- Scoped per organisation, because two clinics may both call their first sale
-- "1" and neither should be able to collide with, or read, the other's.

alter table public.sales
  add column if not exists source_system text
    check (source_system is null or source_system ~ '^[a-z0-9_-]{1,32}$'),
  add column if not exists source_event_id text
    check (source_event_id is null or length(source_event_id) between 1 and 200);

alter table public.appointments
  add column if not exists source_system text
    check (source_system is null or source_system ~ '^[a-z0-9_-]{1,32}$'),
  add column if not exists source_event_id text
    check (source_event_id is null or length(source_event_id) between 1 and 200);

-- Partial, so the console's own rows -- which have no external id -- are
-- unaffected and can still be created freely.
create unique index if not exists sales_source_event_key
  on public.sales (organization_id, source_system, source_event_id)
  where source_event_id is not null;

create unique index if not exists appointments_source_event_key
  on public.appointments (organization_id, source_system, source_event_id)
  where source_event_id is not null;

-- The same for the lead itself, so a CRM forwarding an enquiry twice links to
-- the one lead rather than splitting one patient into two.
alter table public.leads
  add column if not exists source_system text
    check (source_system is null or source_system ~ '^[a-z0-9_-]{1,32}$'),
  add column if not exists source_lead_id text
    check (source_lead_id is null or length(source_lead_id) between 1 and 200);

create unique index if not exists leads_source_lead_key
  on public.leads (organization_id, source_system, source_lead_id)
  where source_lead_id is not null;

comment on column public.sales.source_event_id is
  'The originating system''s own id for this operation. Its uniqueness is what makes a retried webhook safe.';

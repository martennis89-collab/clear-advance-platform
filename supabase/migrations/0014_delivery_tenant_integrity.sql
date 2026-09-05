-- 0014_delivery_tenant_integrity.sql — make cross-tenant delivery impossible.
--
-- event_deliveries used to reference its organisation and tracking event with
-- two independent foreign keys. The queue trigger always copies the event's
-- organisation correctly, but an application running with the service role
-- could still create or update a row that paired organisation A's destination
-- with organisation B's event. The dispatcher would then have enough
-- privilege to read both sides.
--
-- Tie the two values together in one foreign key. This turns tenant routing
-- into a database invariant, including for service-role code and migrations.

alter table public.tracking_events
  add constraint tracking_events_id_organization_key
  unique (id, organization_id);

alter table public.event_deliveries
  drop constraint event_deliveries_tracking_event_id_fkey;

alter table public.event_deliveries
  add constraint event_deliveries_event_organization_fkey
  foreign key (tracking_event_id, organization_id)
  references public.tracking_events (id, organization_id)
  on delete cascade;

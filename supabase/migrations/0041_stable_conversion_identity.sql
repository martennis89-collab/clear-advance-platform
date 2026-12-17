-- One conversion per lead per stage, however often the stage is re-entered.
--
-- `lead_status_history` is an activity log: every move a receptionist makes is
-- kept, including a correction such as Booked -> Contacted -> Booked. Until now
-- the event engine treated each of those moves as a new conversion and gave it
-- a fresh random event id, so Meta received a second `Schedule` for a booking it
-- had already counted. Production showed 16 booking events for about six
-- booked leads.
--
-- Activity and conversions are different things. The history keeps every row;
-- the stream now emits `lead_qualified`, `appointment_booked` and
-- `appointment_attended` once per lead, under a deterministic event id
-- `<lead id>:<event name>`. The unique (organization_id, event_id) constraint
-- that already exists makes that idempotent in the database, and the explicit
-- existence check covers leads whose first event was recorded before this
-- migration, under a random id the deterministic one would not collide with.
--
-- Why per lead and not per appointment. A second appointment on a lead that is
-- already Booked or Attended never changed its stage, so it never emitted a
-- conversion, and still does not: that behaviour is unchanged. A reschedule is
-- the same booking. A patient who comes back with a new enquiry arrives as a new
-- lead, with its own conversion chain. Independent sales are untouched: every
-- sale is still its own Purchase, because two treatments paid separately are two
-- facts.
--
-- The trigger runs inside the transaction that updated the lead, which holds
-- that lead's row lock, so two concurrent moves on one lead cannot both pass the
-- existence check. Existing events, deliveries and history are not modified.

create or replace function app.emit_event_from_status()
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

  if emitted = 'lead_created' then
    -- Unchanged: reuse the landing page's event id so Meta deduplicates the
    -- browser pixel against the server copy.
    select l.event_id into lead_event_id from public.leads l where l.id = new.lead_id;

    insert into public.tracking_events
      (organization_id, lead_id, event_name, occurred_at, event_id, source_id)
    values (
      new.organization_id, new.lead_id, emitted, new.created_at,
      coalesce(lead_event_id, gen_random_uuid()::text), new.id
    )
    on conflict (organization_id, event_id) do nothing;
    return new;
  end if;

  -- A stage this lead has already converted on is activity, not a conversion.
  if exists (
    select 1 from public.tracking_events e
    where e.lead_id = new.lead_id
      and e.organization_id = new.organization_id
      and e.event_name = emitted
  ) then
    return new;
  end if;

  insert into public.tracking_events
    (organization_id, lead_id, event_name, occurred_at, event_id, source_id)
  values (
    new.organization_id, new.lead_id, emitted, new.created_at,
    new.lead_id::text || ':' || emitted::text, new.id
  )
  on conflict (organization_id, event_id) do nothing;

  return new;
end;
$$;

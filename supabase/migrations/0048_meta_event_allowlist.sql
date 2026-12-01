-- 0048_meta_event_allowlist.sql — each client approves what leaves the platform.
--
-- Until now every integration sent all five conversion events, the sale amount
-- included, to its destination the moment it was enabled. The CRM events and the
-- attribution stay exactly as they are (tracking_events is untouched); this only
-- decides which of them an external destination may receive.
--
--   approved_events  NULL      legacy: an integration that existed before this
--                              migration. Behaviour is unchanged (all five events
--                              are sent) until a platform admin reviews it. The
--                              console flags it as unreviewed. Nothing is enabled
--                              or disabled by this migration.
--                    '{}'      reviewed, nothing approved, or a NEW integration.
--                              Nothing is sent. This is the default, so a new
--                              integration fails closed.
--                    {…}       only the listed events are sent.
--
-- 'sale' is the Purchase event and carries the amount. Meta rejects a Purchase
-- without value and currency, so there is no useful "sale without its amount":
-- approving 'sale' is the explicit approval to transmit the sale amount, and
-- leaving it out keeps the amount internal.

alter type public.delivery_status add value if not exists 'skipped_event_not_approved';

-- Added with no default so that existing rows stay NULL (legacy, unreviewed).
alter table public.integrations
  add column approved_events text[],
  add column event_policy_approved_by uuid references auth.users (id) on delete set null,
  add column event_policy_approved_at timestamptz;

-- From here on a new row fails closed.
alter table public.integrations alter column approved_events set default '{}';

alter table public.integrations
  add constraint integrations_approved_events_known
  check (
    approved_events is null
    or approved_events <@ array[
      'lead_created', 'lead_qualified', 'appointment_booked', 'appointment_attended', 'sale'
    ]::text[]
  );

comment on column public.integrations.approved_events is
  'NULL = legacy, unreviewed: all events are sent. {} = nothing is sent. Otherwise only the listed tracking_event_name values.';

-- The database, not the caller, decides what counts as legacy and who approved:
--   * an INSERT can never create a legacy (NULL) row, whatever the caller sends;
--   * a reviewed row can never go back to NULL;
--   * a change of approved_events is stamped with the session user and the time.
create function app.guard_event_policy()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.approved_events := coalesce(new.approved_events, '{}'::text[]);
    if new.approved_events <> '{}'::text[] then
      new.event_policy_approved_by := auth.uid();
      new.event_policy_approved_at := now();
    else
      new.event_policy_approved_by := null;
      new.event_policy_approved_at := null;
    end if;
    return new;
  end if;

  if old.approved_events is not null and new.approved_events is null then
    raise exception 'a reviewed integration cannot be returned to the unreviewed state';
  end if;

  if new.approved_events is distinct from old.approved_events then
    new.event_policy_approved_by := auth.uid();
    new.event_policy_approved_at := now();
  else
    -- Not editable except through a change of the list itself.
    new.event_policy_approved_by := old.event_policy_approved_by;
    new.event_policy_approved_at := old.event_policy_approved_at;
  end if;
  return new;
end;
$$;

create trigger integrations_guard_event_policy
  before insert or update on public.integrations
  for each row execute function app.guard_event_policy();

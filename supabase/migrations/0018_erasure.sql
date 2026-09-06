-- Deletion, for the two cases that genuinely need it.
--
-- Everything here is deliberately narrow. Ordinary code still cannot delete a
-- lead, an order or an event: leads have no delete policy, and commerce history
-- raises an exception on update or delete. This adds one privileged path, used
-- by two functions and nothing else.
--
-- The two cases:
--
--   Test data. Setting a client up produces leads and Stripe test payments that
--   are not facts about anybody. Left in place they distort the client's own
--   numbers and sit in the console looking like patients.
--
--   Erasure. A person asks to be forgotten. `commerce_orders.match_data` holds
--   hashed identifiers, and a hash of a known individual is pseudonymised, not
--   anonymous - still personal data. Immutability that cannot yield to an
--   erasure request is not a safety property, it is a liability.

alter table public.leads
  add column if not exists is_test boolean not null default false;

comment on column public.leads.is_test is
  'Recorded at ingestion from the destination''s test mode. Never inferred later: a real patient must never become deletable because a setting changed.';

create index if not exists leads_is_test_idx on public.leads (organization_id) where is_test;

-- Immutability now distinguishes altering a fact from removing it entirely.
-- An UPDATE is still refused unconditionally - a financial record must never be
-- quietly edited. A DELETE is refused too, unless it happens inside one of the
-- erasure functions below, which announce themselves with a session flag no
-- ordinary caller sets.
create or replace function app.immutable_commerce_fact() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('app.erasing', true), '') = 'on' then
    return old;
  end if;
  raise exception 'commerce history is immutable; append a void decision instead';
end $$;

/**
 * Remove a client's test data. Only rows that recorded themselves as test at
 * the time they arrived: `leads.is_test`, and Stripe payments that were not
 * livemode. A real lead and a live payment can never be reached from here.
 */
create or replace function app.purge_test_data(p_org uuid)
returns table (leads_deleted integer, orders_deleted integer)
language plpgsql security definer set search_path = public as $$
declare
  v_leads integer;
  v_orders integer;
begin
  if not app.is_platform_admin() then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);

  -- Events first: tracking_events references commerce_orders without a cascade,
  -- so the order cannot go while its event still points at it.
  delete from public.tracking_events e
    using public.commerce_orders o
   where e.commerce_order_id = o.id
     and o.organization_id = p_org
     and o.livemode = false;

  delete from public.commerce_order_voids v
   using public.commerce_orders o
   where v.order_id = o.id
     and o.organization_id = p_org
     and o.livemode = false;

  delete from public.commerce_orders
   where organization_id = p_org and livemode = false;
  get diagnostics v_orders = row_count;

  -- Leads cascade: appointments, status history, sales, tracking events and
  -- their delivery rows all go with them.
  delete from public.leads where organization_id = p_org and is_test;
  get diagnostics v_leads = row_count;

  perform set_config('app.erasing', '', true);
  return query select v_leads, v_orders;
end $$;

/**
 * Erase one lead and everything derived from it, for a person exercising their
 * right to be forgotten. Takes the organisation as well as the lead so a
 * mistyped id cannot reach into another tenant.
 */
create or replace function app.erase_lead(p_lead uuid, p_org uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_deleted integer;
begin
  if not app.is_platform_admin() then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);
  delete from public.leads where id = p_lead and organization_id = p_org;
  get diagnostics v_deleted = row_count;
  perform set_config('app.erasing', '', true);
  return v_deleted;
end $$;

revoke all on function app.purge_test_data(uuid) from public;
revoke all on function app.erase_lead(uuid, uuid) from public;
grant execute on function app.purge_test_data(uuid) to authenticated;
grant execute on function app.erase_lead(uuid, uuid) to authenticated;

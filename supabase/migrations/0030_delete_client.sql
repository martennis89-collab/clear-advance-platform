-- Deleting a client outright.
--
-- Until now an organisation could never be removed: `purge_test_data` clears
-- test rows and `erase_lead` removes one person, but nothing removes the client
-- itself. A client set up by mistake, or one that has left, stayed in the
-- console forever.
--
-- This is deliberately not `delete from organizations`. Most tables cascade from
-- an organisation, but the commerce tables do not (0016 declares those
-- references without `on delete cascade`, on purpose: an order must not vanish
-- because someone deleted a parent), and commerce history, tracking events
-- included, raises on any delete unless `app.erasing` is set. So a bare cascade
-- would be refused part-way through. The order below is the dependency order,
-- and the whole function is one transaction: it either removes the client
-- completely or changes nothing.
--
-- Anything that is added later with a non-cascading reference to
-- `organizations` will make this fail loudly (a foreign key error, rolled
-- back) rather than leave a half-deleted client. tests/delete-client.test.mts
-- pins the list of such references so that failure is noticed in review, not in
-- production.
--
-- Logins. Deleting the organisation removes its memberships, which would leave
-- the people behind them as accounts that can sign in and see nothing. So the
-- logins that exist only for this client are returned for the caller to remove
-- through the Auth API (SQL does not own that schema). Which ones is decided
-- here, before the memberships disappear and inside the same transaction, rather
-- than reconstructed afterwards: a platform admin, or anyone who also belongs to
-- another client, is never on the list.
--
-- Only a signed-in platform admin may call it. Unlike the erasure functions
-- there is no "trusted server code, no user" path: nothing in this codebase
-- needs to delete a client without a person asking, so none is offered.

create or replace function public.delete_client(p_org uuid, p_slug text)
returns table (leads_deleted integer, orders_deleted integer, orphaned_user_ids uuid[])
language plpgsql security definer set search_path = public as $$
declare
  v_slug    text;
  v_leads   integer;
  v_orders  integer;
  v_orphans uuid[];
begin
  if auth.uid() is null or not app.is_platform_admin() then
    raise exception 'not authorised';
  end if;

  select o.slug into v_slug from public.organizations o where o.id = p_org;
  if not found then
    raise exception 'unknown organisation';
  end if;

  -- The caller has typed the slug to confirm. Checking it here as well means a
  -- stale or mistyped id cannot delete a client the person did not name.
  if v_slug is distinct from p_slug then
    raise exception 'slug does not match';
  end if;

  select coalesce(array_agg(m.user_id), '{}') into v_orphans
    from public.organization_members m
   where m.organization_id = p_org
     and not exists (
       select 1 from public.organization_members other
        where other.user_id = m.user_id and other.organization_id <> p_org)
     and not exists (
       select 1 from public.profiles p
        where p.id = m.user_id and p.is_platform_admin);

  perform set_config('app.erasing', 'on', true);

  -- Delivery rows and events first: events reference commerce orders without a
  -- cascade, and deliveries hang off events.
  delete from public.event_deliveries where organization_id = p_org;
  delete from public.tracking_events where organization_id = p_org;

  delete from public.commerce_order_voids where organization_id = p_org;
  delete from public.commerce_orders where organization_id = p_org;
  get diagnostics v_orders = row_count;

  -- Connections reference the destination they deliver to, so they go before it.
  delete from public.commerce_connections where organization_id = p_org;
  delete from public.integrations where organization_id = p_org;

  -- Leads cascade: appointments, status history and sales go with them.
  delete from public.leads where organization_id = p_org;
  get diagnostics v_leads = row_count;

  -- Members, API keys and the organisation itself.
  delete from public.organizations where id = p_org;

  perform set_config('app.erasing', '', true);
  return query select v_leads, v_orders, v_orphans;
end $$;

revoke all on function public.delete_client(uuid, text) from public, anon;
grant execute on function public.delete_client(uuid, text) to authenticated;

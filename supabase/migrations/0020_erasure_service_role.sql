-- Trusted server code must be able to erase, or the feature cannot be tested
-- and no scheduled retention job could ever run.
--
-- This does not widen who may delete. A signed-in user - clinic operator or
-- otherwise - authenticates as `authenticated`, never `service_role`, so the
-- platform-admin check is still the only way in from a browser. The service
-- role already bypasses RLS entirely and could delete leads directly; what it
-- could not do is get past the commerce immutability trigger, which is the only
-- capability actually added here.

create or replace function public.purge_test_data(p_org uuid)
returns table (leads_deleted integer, orders_deleted integer)
language plpgsql security definer set search_path = public as $$
declare
  v_leads integer;
  v_orders integer;
begin
  if not app.is_platform_admin() and current_user <> 'service_role' then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);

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

  delete from public.leads where organization_id = p_org and is_test;
  get diagnostics v_leads = row_count;

  perform set_config('app.erasing', '', true);
  return query select v_leads, v_orders;
end $$;

create or replace function public.erase_lead(p_lead uuid, p_org uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_deleted integer;
begin
  if not app.is_platform_admin() and current_user <> 'service_role' then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);
  delete from public.leads where id = p_lead and organization_id = p_org;
  get diagnostics v_deleted = row_count;
  perform set_config('app.erasing', '', true);
  return v_deleted;
end $$;

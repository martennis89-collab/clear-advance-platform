-- Correcting the authorisation rule.
--
-- 0020 tested `current_user <> 'service_role'`, which is wrong inside a
-- SECURITY DEFINER function: there `current_user` is the function's owner, not
-- the caller, so the branch could never be true and trusted server code was
-- refused along with everyone else.
--
-- The honest question is not "which role is this" but "is a person doing this".
-- A browser call always carries a JWT with a subject. Server-side code does
-- not. So: if there is a signed-in user, they must be a platform admin; if
-- there is no user at all, this is our own code and may proceed.

create or replace function public.purge_test_data(p_org uuid)
returns table (leads_deleted integer, orders_deleted integer)
language plpgsql security definer set search_path = public as $$
declare
  v_leads integer;
  v_orders integer;
begin
  if auth.uid() is not null and not app.is_platform_admin() then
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
  if auth.uid() is not null and not app.is_platform_admin() then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);
  delete from public.leads where id = p_lead and organization_id = p_org;
  get diagnostics v_deleted = row_count;
  perform set_config('app.erasing', '', true);
  return v_deleted;
end $$;

-- The erasure functions have to be reachable by the console, and PostgREST only
-- exposes `public`. Being callable is not the same as being permitted: each one
-- re-checks platform admin itself, so exposure changes who can *call* it, not
-- who can *use* it. A signed-in clinic operator invoking it directly gets an
-- exception, not a deletion.

drop function if exists app.purge_test_data(uuid);
drop function if exists app.erase_lead(uuid, uuid);

create or replace function public.purge_test_data(p_org uuid)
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
  if not app.is_platform_admin() then
    raise exception 'not authorised';
  end if;

  perform set_config('app.erasing', 'on', true);
  delete from public.leads where id = p_lead and organization_id = p_org;
  get diagnostics v_deleted = row_count;
  perform set_config('app.erasing', '', true);
  return v_deleted;
end $$;

revoke all on function public.purge_test_data(uuid) from public;
revoke all on function public.erase_lead(uuid, uuid) from public;
grant execute on function public.purge_test_data(uuid) to authenticated;
grant execute on function public.erase_lead(uuid, uuid) to authenticated;

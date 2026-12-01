-- Voiding a sale is a correction of the revenue record, so it is narrower than
-- recording one. Members can still record sales (0006); only a platform admin, an
-- organisation owner or an organisation admin can void one. The immutability guard
-- of 0042 already makes the void permanent and stamps voided_by / voided_at, and the
-- sales_void_reason_pair constraint requires a reason, so that trio is the audit trail.
--
-- Postgres RLS is the boundary here, not the Server Action: requireSaleVoider in
-- lib/auth.ts is only the friendly error and the hidden button.

create function app.can_void_sale(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_platform_admin() or exists (
    select 1
    from public.organization_members m
    where m.organization_id = org
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin')
  );
$$;

grant execute on function app.can_void_sale(uuid) to authenticated;

drop policy if exists "sales updatable by org operators and platform admins" on public.sales;
create policy "sales updatable by org admins and platform admins"
  on public.sales for update to authenticated
  using (app.can_void_sale(organization_id))
  with check (app.can_void_sale(organization_id));

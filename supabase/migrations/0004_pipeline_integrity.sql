-- 0004_pipeline_integrity.sql — make V0.3 permissions and signals trustworthy.
--
-- A viewer may read a pipeline but never change it. Appointment writes also
-- move the lead inside the same database transaction, so the operational row
-- and the conversion signal cannot disagree after a partial application flow.

-- ------------------------------------------------------ operator permission
create function app.can_manage_org(org uuid)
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
      and m.role in ('owner', 'admin', 'member')
  );
$$;

grant execute on function app.can_manage_org(uuid) to authenticated;

drop policy "leads updatable by org members and platform admins" on public.leads;
create policy "leads updatable by org operators and platform admins"
  on public.leads for update to authenticated
  using (app.can_manage_org(organization_id))
  with check (app.can_manage_org(organization_id));

drop policy "appointments writable by org members and platform admins" on public.appointments;
create policy "appointments writable by org operators and platform admins"
  on public.appointments for insert to authenticated
  with check (app.can_manage_org(organization_id));

drop policy "appointments updatable by org members and platform admins" on public.appointments;
create policy "appointments updatable by org operators and platform admins"
  on public.appointments for update to authenticated
  using (app.can_manage_org(organization_id))
  with check (app.can_manage_org(organization_id));

-- ---------------------------------------------- cross-row tenant integrity
-- The single-column lead FK proves the lead exists. This composite FK also
-- proves it belongs to the organisation written on the appointment.
alter table public.leads
  add constraint leads_id_organization_key unique (id, organization_id);

alter table public.appointments
  add constraint appointments_lead_organization_fkey
  foreign key (lead_id, organization_id)
  references public.leads (id, organization_id)
  on delete cascade;

-- ------------------------------------------------ atomic pipeline movement
create function app.advance_lead_from_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' and new.status = 'scheduled' then
    update public.leads
    set status = 'booked'
    where id = new.lead_id
      and organization_id = new.organization_id
      and status in ('new', 'contacted', 'qualified');
  end if;

  if new.status = 'attended'
     and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    update public.leads
    set status = 'attended'
    where id = new.lead_id
      and organization_id = new.organization_id
      and status in ('new', 'contacted', 'qualified', 'booked');
  end if;

  return new;
end;
$$;

create trigger appointments_advance_lead
  after insert or update of status on public.appointments
  for each row execute function app.advance_lead_from_appointment();

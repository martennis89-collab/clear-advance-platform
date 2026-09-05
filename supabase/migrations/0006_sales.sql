-- 0006_sales.sql — V0.4 revenue.
--
-- The last missing number before an event engine is worth building. A `sale`
-- event with no value tells Meta and Google that something good happened; a
-- sale event carrying 4000 EUR tells them which click was worth buying more of.
-- Value-based bidding is the entire reason this table exists.
--
-- `occurred_at` is deliberately separate from `created_at`: Google's offline
-- conversion import wants the time the sale happened, not the time somebody got
-- round to typing it in.

create table public.sales (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null references public.leads (id) on delete cascade,

  -- Minor units (stotinki, cents). Money never touches a float: 4000.00 EUR is
  -- 400000, and the only place a decimal point exists is the user interface.
  amount_minor    bigint not null check (amount_minor > 0),
  currency        text not null check (currency ~ '^[A-Z]{3}$'),

  occurred_at     timestamptz not null default now(),
  note            text,
  created_by      uuid references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- Same guarantee as appointments: prove the lead exists AND that it belongs
  -- to the organisation written on this row.
  constraint sales_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index sales_org_occurred_idx on public.sales (organization_id, occurred_at desc);
create index sales_lead_idx on public.sales (lead_id);

-- ------------------------------------------------ atomic pipeline movement
-- Recording a sale is what "won" means. Done in the database, in the same
-- transaction, so the revenue row and the conversion signal cannot disagree
-- after a half-completed request - the same reasoning as appointments in 0004.
create function app.advance_lead_from_sale()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.leads
  set status = 'won'
  where id = new.lead_id
    and organization_id = new.organization_id
    and status <> 'won';

  return new;
end;
$$;

create trigger sales_advance_lead
  after insert on public.sales
  for each row execute function app.advance_lead_from_sale();

-- -------------------------------------------------------------------- RLS
alter table public.sales enable row level security;

create policy "sales readable by org members and platform admins"
  on public.sales for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

create policy "sales writable by org operators and platform admins"
  on public.sales for insert to authenticated
  with check (app.can_manage_org(organization_id));

create policy "sales updatable by org operators and platform admins"
  on public.sales for update to authenticated
  using (app.can_manage_org(organization_id))
  with check (app.can_manage_org(organization_id));

create policy "sales deletable by org operators and platform admins"
  on public.sales for delete to authenticated
  using (app.can_manage_org(organization_id));

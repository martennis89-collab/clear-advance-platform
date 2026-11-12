-- 0032_ad_spend.sql - monthly outcome reporting (REPORTING-PLAN.md).
--
-- Every report a clinic can buy elsewhere stops at the form: spend, clicks,
-- cost per lead. This platform knows what happened after it. The one input it
-- lacked was what the leads cost, so this migration adds Meta campaign spend by
-- day and the two read functions that join it to the outcome stream.
--
-- Spend is a fact Meta owns and restates (recent days move for a while), so the
-- sync upserts it. That is deliberate and is the opposite of tracking_events,
-- which nobody may author. Nothing here writes to, or reads differently from,
-- the conversion stream.
--
-- Clients read their own rows; only the service role writes. A clinic must not be
-- able to edit what it was told it spent.
--
-- Re-runnable throughout, for the same reason as 0029.

-- ------------------------------------------------------- organisation config
alter table public.organizations
  -- The Meta ad account whose spend belongs to this client. Null = no reporting.
  add column if not exists meta_ad_account_id text,
  -- One recipient for the monthly report email. Null = the page only.
  add column if not exists report_email text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'organizations_meta_ad_account_id_check'
  ) then
    alter table public.organizations
      add constraint organizations_meta_ad_account_id_check
      check (meta_ad_account_id is null or meta_ad_account_id ~ '^act_[0-9]{5,25}$');
  end if;
end $$;

comment on column public.organizations.meta_ad_account_id is
  'Meta ad account (act_...) whose campaign spend is synced for the monthly report. Null disables reporting.';
comment on column public.organizations.report_email is
  'Single recipient of the monthly outcome report email. Null = report page only.';

-- ------------------------------------------------------------ spend by day
create table if not exists public.ad_spend_daily (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  provider        text not null default 'meta' check (provider in ('meta')),
  -- As synced, so pointing a client at a new account never rewrites history.
  ad_account_id   text not null,
  -- The ad account's own calendar day, exactly as Meta reports it. Shifting it
  -- into the organisation's timezone would invent a split Meta never made.
  spend_date      date not null,
  campaign_id     text not null,
  -- Latest name seen. Names change; the id is what leads carry.
  campaign_name   text not null,
  spend_minor     bigint not null check (spend_minor >= 0),
  currency        text not null check (currency ~ '^[A-Z]{3}$'),
  impressions     bigint check (impressions >= 0),
  clicks          bigint check (clicks >= 0),
  fetched_at      timestamptz not null default now(),
  primary key (organization_id, provider, ad_account_id, spend_date, campaign_id)
);

create index if not exists ad_spend_daily_org_date_idx
  on public.ad_spend_daily (organization_id, spend_date);

-- --------------------------------------------------------------- sync log
-- One row per attempt, so "last synced" in the console is a fact and an expired
-- token shows up as a failure rather than as a month of zero spend.
create table if not exists public.ad_spend_syncs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  ad_account_id    text not null,
  started_at       timestamptz not null default now(),
  finished_at      timestamptz,
  status           text not null check (status in ('ok', 'failed')),
  rows_upserted    integer not null default 0,
  -- Meta's numeric error code only. Its message text can echo request details,
  -- and this table is readable by the client.
  error_code       text,
  account_currency text,
  account_timezone text
);

create index if not exists ad_spend_syncs_org_idx
  on public.ad_spend_syncs (organization_id, started_at desc);

-- ------------------------------------------------------------ report sends
-- The monthly email goes once per client per month. Inserting the row is the
-- claim, exactly like leads.clinic_alerted_at; a failed send deletes it so the
-- next run retries.
create table if not exists public.report_sends (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  report_month    date not null check (extract(day from report_month) = 1),
  recipient       text not null,
  sent_at         timestamptz not null default now(),
  primary key (organization_id, report_month)
);

-- -------------------------------------------------------------------- RLS
alter table public.ad_spend_daily enable row level security;
alter table public.ad_spend_syncs enable row level security;
alter table public.report_sends   enable row level security;

drop policy if exists "ad spend readable by org members and platform admins" on public.ad_spend_daily;
create policy "ad spend readable by org members and platform admins"
  on public.ad_spend_daily for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "spend syncs readable by org members and platform admins" on public.ad_spend_syncs;
create policy "spend syncs readable by org members and platform admins"
  on public.ad_spend_syncs for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "report sends readable by org members and platform admins" on public.report_sends;
create policy "report sends readable by org members and platform admins"
  on public.report_sends for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Select only. No insert, update or delete grant and no write policy: the sync
-- and the email run as the service role, and nobody signed in edits spend.
grant select on table public.ad_spend_daily, public.ad_spend_syncs, public.report_sends to authenticated;
grant all privileges on table public.ad_spend_daily, public.ad_spend_syncs, public.report_sends to service_role;

-- ------------------------------------------------------- report functions
-- Security invoker on purpose: called by a signed-in user they see only what RLS
-- already lets them see, so the report cannot become a way around isolation.
--
-- Leads are counted in the calendar month (organisation timezone) they were
-- created, and their outcomes to date. October's row answers "what did October's
-- spend produce", and keeps filling in as October's leads book in November.

-- Spend for the month, by campaign and currency. Currency stays a column rather
-- than an assumption: an ad account billed in GBP for a EUR clinic is shown as
-- such, never converted.
create or replace function public.report_month_spend(p_org uuid, p_month date)
returns table (
  campaign_id   text,
  campaign_name text,
  currency      text,
  spend_minor   bigint,
  impressions   bigint,
  clicks        bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    s.campaign_id,
    (array_agg(s.campaign_name order by s.spend_date desc))[1],
    s.currency,
    sum(s.spend_minor)::bigint,
    sum(s.impressions)::bigint,
    sum(s.clicks)::bigint
  from public.ad_spend_daily s
  where s.organization_id = p_org
    and s.spend_date >= date_trunc('month', p_month)::date
    and s.spend_date < (date_trunc('month', p_month) + interval '1 month')::date
  group by s.campaign_id, s.currency;
$$;

-- The month's leads and how far each one has got. "Reached" is read from the
-- status history, not the current status: a lead that was booked and later lost
-- was still booked, and the report must not quietly un-book it.
--
-- campaign_id is the column the landing page sends. Where a page only put Meta's
-- {{campaign.id}} into utm_campaign, that value is a bare number and is used; a
-- human-readable utm_campaign is never guessed into an id.
create or replace function public.report_month_cohort(p_org uuid, p_month date)
returns table (
  campaign_id   text,
  leads         bigint,
  qualified     bigint,
  booked        bigint,
  attended      bigint,
  won           bigint,
  revenue_minor bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with org as (
    select o.id, o.timezone, o.currency
    from public.organizations o
    where o.id = p_org
  ),
  cohort as (
    select
      l.id,
      coalesce(
        nullif(btrim(l.campaign_id), ''),
        case when btrim(l.utm_campaign) ~ '^[0-9]{6,25}$' then btrim(l.utm_campaign) end
      ) as campaign_id
    from public.leads l
    join org on org.id = l.organization_id
    where l.is_test = false
      and l.created_at >= (date_trunc('month', p_month)::timestamp at time zone org.timezone)
      and l.created_at < ((date_trunc('month', p_month) + interval '1 month')::timestamp at time zone org.timezone)
  ),
  furthest as (
    select c.id, c.campaign_id,
      max(case h.to_status
            when 'qualified' then 3
            when 'booked'    then 4
            when 'attended'  then 5
            when 'won'       then 6
            else 0
          end) as reached
    from cohort c
    left join public.lead_status_history h on h.lead_id = c.id
    group by c.id, c.campaign_id
  ),
  revenue as (
    select s.lead_id, sum(s.amount_minor)::bigint as amount_minor
    from public.sales s
    join org on org.id = s.organization_id
    where s.lead_id in (select id from cohort)
      -- Revenue in another currency would be a sum of unlike things.
      and s.currency = org.currency
    group by s.lead_id
  )
  select
    f.campaign_id,
    count(*)::bigint,
    count(*) filter (where f.reached >= 3)::bigint,
    count(*) filter (where f.reached >= 4)::bigint,
    count(*) filter (where f.reached >= 5)::bigint,
    count(*) filter (where f.reached >= 6)::bigint,
    coalesce(sum(r.amount_minor), 0)::bigint
  from furthest f
  left join revenue r on r.lead_id = f.id
  group by f.campaign_id;
$$;

revoke all on function public.report_month_spend(uuid, date) from public, anon;
revoke all on function public.report_month_cohort(uuid, date) from public, anon;
grant execute on function public.report_month_spend(uuid, date) to authenticated, service_role;
grant execute on function public.report_month_cohort(uuid, date) to authenticated, service_role;

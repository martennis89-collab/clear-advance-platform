-- Dashboard numbers come from Postgres, not from rows tallied in the browser's
-- server component.
--
-- Until now the client overview, the admin client list and the conversion
-- signal each selected every row and counted in memory. Supabase returns at
-- most 1,000 rows per request (config.toml max_rows), so past 1,000 leads,
-- sales or tracking events every one of those numbers silently stopped
-- growing. Test leads were counted as patients, and a sale recorded against a
-- test lead was counted as revenue.
--
-- Both functions are SECURITY INVOKER: they read through the caller's RLS, so
-- a clinic login sees its own organisation and nothing else, and a platform
-- admin sees every organisation, exactly as a plain select would. They add no
-- access, only arithmetic.
--
-- Definitions, shared by the clinic dashboard and the admin console so the two
-- cannot disagree:
--   leads             real leads (is_test = false). Test leads are counted
--                     separately and never mixed in.
--   <status> columns  real leads currently at that stage.
--   booked_or_later   real leads currently at booked, attended or won (the
--                     column the admin list has always called "Booked").
--   sales / revenue   active (not voided, 0042) sales on real leads, in the
--                     organisation's own currency. A sale in another currency
--                     is counted in other_currency_sales and never summed into
--                     a figure labelled in the organisation's currency.
--   won_without_sale  real leads at won with no active sale: revenue that is
--                     missing, not revenue that is zero.

create or replace function public.funnel_summary(p_organization_id uuid default null)
returns table (
  organization_id uuid,
  leads bigint,
  test_leads bigint,
  status_new bigint,
  status_contacted bigint,
  status_qualified bigint,
  status_booked bigint,
  status_attended bigint,
  status_won bigint,
  status_lost bigint,
  booked_or_later bigint,
  won_without_sale bigint,
  sales bigint,
  revenue_minor bigint,
  other_currency_sales bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  with lead_counts as (
    select
      l.organization_id,
      count(*) filter (where not l.is_test) as leads,
      count(*) filter (where l.is_test) as test_leads,
      count(*) filter (where not l.is_test and l.status = 'new') as status_new,
      count(*) filter (where not l.is_test and l.status = 'contacted') as status_contacted,
      count(*) filter (where not l.is_test and l.status = 'qualified') as status_qualified,
      count(*) filter (where not l.is_test and l.status = 'booked') as status_booked,
      count(*) filter (where not l.is_test and l.status = 'attended') as status_attended,
      count(*) filter (where not l.is_test and l.status = 'won') as status_won,
      count(*) filter (where not l.is_test and l.status = 'lost') as status_lost,
      count(*) filter (
        where not l.is_test and l.status in ('booked', 'attended', 'won')
      ) as booked_or_later,
      count(*) filter (
        where not l.is_test
          and l.status = 'won'
          and not exists (
            select 1 from public.sales s
            where s.lead_id = l.id and s.voided_at is null
          )
      ) as won_without_sale
    from public.leads l
    where p_organization_id is null or l.organization_id = p_organization_id
    group by l.organization_id
  ),
  sale_totals as (
    select
      s.organization_id,
      count(*) filter (where s.currency = o.currency) as sales,
      coalesce(sum(s.amount_minor) filter (where s.currency = o.currency), 0)::bigint as revenue_minor,
      count(*) filter (where s.currency <> o.currency) as other_currency_sales
    from public.sales s
    join public.leads l on l.id = s.lead_id and not l.is_test
    join public.organizations o on o.id = s.organization_id
    where s.voided_at is null
      and (p_organization_id is null or s.organization_id = p_organization_id)
    group by s.organization_id
  )
  select
    o.id,
    coalesce(lc.leads, 0),
    coalesce(lc.test_leads, 0),
    coalesce(lc.status_new, 0),
    coalesce(lc.status_contacted, 0),
    coalesce(lc.status_qualified, 0),
    coalesce(lc.status_booked, 0),
    coalesce(lc.status_attended, 0),
    coalesce(lc.status_won, 0),
    coalesce(lc.status_lost, 0),
    coalesce(lc.booked_or_later, 0),
    coalesce(lc.won_without_sale, 0),
    coalesce(st.sales, 0),
    coalesce(st.revenue_minor, 0),
    coalesce(st.other_currency_sales, 0)
  from public.organizations o
  left join lead_counts lc on lc.organization_id = o.id
  left join sale_totals st on st.organization_id = o.id
  where p_organization_id is null or o.id = p_organization_id
$$;

-- The conversion signal table on the admin client page: one row per event
-- name, counted in Postgres. Test leads' events are excluded like their leads;
-- shop orders (lead_id null) are counted, test orders are excluded by livemode.
create or replace function public.conversion_signal_summary(p_organization_id uuid)
returns table (event_name text, events bigint, value_minor bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select
    e.event_name::text,
    count(*),
    coalesce(sum(e.value_minor), 0)::bigint
  from public.tracking_events e
  left join public.leads l on l.id = e.lead_id
  left join public.commerce_orders c on c.id = e.commerce_order_id
  where e.organization_id = p_organization_id
    and (l.id is null or not l.is_test)
    and (c.id is null or c.livemode)
  group by e.event_name
$$;

revoke all on function public.funnel_summary(uuid) from public, anon;
revoke all on function public.conversion_signal_summary(uuid) from public, anon;
grant execute on function public.funnel_summary(uuid) to authenticated, service_role;
grant execute on function public.conversion_signal_summary(uuid) to authenticated, service_role;

comment on function public.funnel_summary(uuid) is
  'Per-organisation dashboard counts and revenue, computed in SQL under the caller''s RLS. Real leads only; active sales in the organisation''s currency only. See 0043.';
comment on function public.conversion_signal_summary(uuid) is
  'Per-event-name counts and value for one organisation, under the caller''s RLS, excluding test leads and test orders. See 0043.';

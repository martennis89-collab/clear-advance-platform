-- READ-ONLY. Safe to run against production in the Supabase SQL editor.
-- One row per integration: what it sends today and whether anyone has reviewed it.
-- This file is not a migration and is never applied automatically.
select
  o.slug,
  i.provider,
  i.enabled,
  i.test_mode,
  case
    when i.approved_events is null then 'LEGACY - unreviewed, sends all five events incl. sale amount'
    when cardinality(i.approved_events) = 0 then 'reviewed - nothing is sent'
    else 'reviewed - only the approved events are sent'
  end as state,
  coalesce(i.approved_events, array['lead_created','lead_qualified','appointment_booked','appointment_attended','sale']) as events_sent_today,
  i.event_policy_approved_by,
  i.event_policy_approved_at
from public.integrations i
join public.organizations o on o.id = i.organization_id
order by o.slug;

-- What the allowlist has held back (last 30 days), per client and event.
select
  o.slug,
  e.event_name,
  count(*) as skipped_not_approved
from public.event_deliveries d
join public.tracking_events e on e.id = d.tracking_event_id
join public.organizations o on o.id = d.organization_id
where d.status = 'skipped_event_not_approved'
  and d.created_at > now() - interval '30 days'
group by 1, 2
order by 1, 2;

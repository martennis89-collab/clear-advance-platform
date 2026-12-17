-- Tracking health, counted in Postgres.
--
-- The admin client page selected every event_deliveries row and tallied it in
-- memory (lib/delivery/health.ts). Past 1,000 deliveries Supabase's row cap
-- truncated the read, so "Delivered", "Failed" and the last error stopped
-- describing the client, and a failure past row 1,000 was invisible.
--
-- SECURITY INVOKER: the existing select policy decides what each caller sees
-- (org members their own organisation, platform admins all), exactly as the
-- plain select did.
--
-- Same buckets as lib/delivery/health.ts:
--   failed      failed and retryable: what "Failing" means
--   unsendable  failed permanently: no retry will change it
--   skipped     every skipped_* status
-- Plus one the in-memory version could not see:
--   stalled     pending or retryable deliveries whose next attempt is more
--               than 15 minutes overdue - the queue is not being drained (the
--               per-minute dispatch job is missing or failing).

create or replace function public.delivery_health_summary(p_organization_id uuid default null)
returns table (
  organization_id uuid,
  delivered bigint,
  pending bigint,
  failed bigint,
  unsendable bigint,
  skipped bigint,
  stalled bigint,
  last_delivered_at timestamptz,
  oldest_waiting_at timestamptz,
  last_error text,
  last_unsendable_error text
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    d.organization_id,
    count(*) filter (where d.status = 'delivered'),
    count(*) filter (where d.status = 'pending'),
    count(*) filter (where d.status = 'failed' and not d.permanent_failure),
    count(*) filter (where d.status = 'failed' and d.permanent_failure),
    count(*) filter (where d.status::text like 'skipped%'),
    count(*) filter (
      where (d.status = 'pending' or (d.status = 'failed' and not d.permanent_failure))
        and d.next_attempt_at < now() - interval '15 minutes'
    ),
    max(d.delivered_at) filter (where d.status = 'delivered'),
    min(d.created_at) filter (
      where d.status = 'pending' or (d.status = 'failed' and not d.permanent_failure)
    ),
    (array_agg(d.last_error order by d.updated_at desc)
      filter (where d.status = 'failed' and not d.permanent_failure and d.last_error is not null))[1],
    (array_agg(d.last_error order by d.updated_at desc)
      filter (where d.status = 'failed' and d.permanent_failure and d.last_error is not null))[1]
  from public.event_deliveries d
  where p_organization_id is null or d.organization_id = p_organization_id
  group by d.organization_id
$$;

revoke all on function public.delivery_health_summary(uuid) from public, anon;
grant execute on function public.delivery_health_summary(uuid) to authenticated, service_role;

comment on function public.delivery_health_summary(uuid) is
  'Per-organisation delivery queue health under the caller''s RLS: delivered, pending, retryable and permanent failures, skipped, stalled, latest errors. See 0045.';

-- 0013_delivery_claims.sql — make delivery recoverable and concurrency-safe.
--
-- A destination can be configured after events already exist. Those events
-- must become due instead of remaining permanently skipped. Queue workers also
-- need to claim rows atomically so a cron run and an immediate lead delivery
-- cannot send the same conversion at the same time.

create function app.requeue_deliveries_when_integration_enabled()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not new.enabled then
    return new;
  end if;

  if tg_op = 'UPDATE' and old.enabled then
    return new;
  end if;

  update public.event_deliveries d
  set
    status = 'pending',
    next_attempt_at = now(),
    last_error = null,
    updated_at = now()
  where d.organization_id = new.organization_id
    and d.status = 'skipped_no_integration';

  return new;
end;
$$;

create trigger integrations_requeue_deliveries
  after insert or update of enabled on public.integrations
  for each row execute function app.requeue_deliveries_when_integration_enabled();

-- Repair any rows created between migrations 0008 and 0013.
update public.event_deliveries d
set
  status = 'pending',
  next_attempt_at = now(),
  last_error = null,
  updated_at = now()
where d.status = 'skipped_no_integration'
  and exists (
    select 1
    from public.integrations i
    where i.organization_id = d.organization_id
      and i.enabled
  );

-- Claiming advances next_attempt_at as a short lease while leaving the public
-- status vocabulary unchanged. A crashed worker becomes eligible again after
-- two minutes; another live worker cannot select the same row meanwhile.
alter table public.integrations
  add column secret_encrypted text,
  add column secret_hint text;

comment on column public.integrations.secret is
  'Deprecated plaintext container secret. Must remain null.';
comment on column public.integrations.secret_encrypted is
  'AES-256-GCM container secret. Decrypted only by the dispatcher.';

-- This project is still pre-production; discard any local plaintext value so
-- future writes cannot accidentally keep using the deprecated storage path.
update public.integrations set secret = null where secret is not null;

create function public.claim_event_deliveries(
  batch_size integer,
  only_tracking_event_id uuid default null
)
returns table (
  delivery_id uuid,
  organization_id uuid,
  tracking_event_id uuid,
  attempts integer
)
language sql
security definer
set search_path = public
as $$
  with candidates as (
    select d.id
    from public.event_deliveries d
    where d.status in ('pending', 'failed')
      and d.attempts < 8
      and d.next_attempt_at <= now()
      and (
        only_tracking_event_id is null
        or d.tracking_event_id = only_tracking_event_id
      )
    order by d.next_attempt_at, d.created_at
    for update skip locked
    limit least(greatest(coalesce(batch_size, 50), 1), 200)
  ),
  claimed as (
    update public.event_deliveries d
    set
      next_attempt_at = now() + interval '2 minutes',
      updated_at = now()
    from candidates c
    where d.id = c.id
    returning d.id, d.organization_id, d.tracking_event_id, d.attempts
  )
  select
    c.id as delivery_id,
    c.organization_id,
    c.tracking_event_id,
    c.attempts
  from claimed c;
$$;

revoke execute on function public.claim_event_deliveries(integer, uuid)
  from public, anon, authenticated;
grant execute on function public.claim_event_deliveries(integer, uuid)
  to service_role;

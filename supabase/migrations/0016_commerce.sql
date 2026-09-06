-- Verified commerce facts share the existing trigger-owned conversion stream.
alter table public.organizations
  add column client_type text not null default 'lead_generation' check (client_type in ('lead_generation', 'ecommerce')),
  add column locale text not null default 'bg' check (locale in ('bg', 'en')),
  add column default_phone_country text not null default 'BG' check (default_phone_country ~ '^[A-Z]{2}$');
alter table public.organizations alter column industry drop default;
alter table public.organizations alter column currency drop default;
alter table public.organizations alter column timezone drop default;
alter table public.organizations alter column locale drop default;
alter table public.organizations alter column default_phone_country drop default;
alter table public.organizations alter column client_type drop default;
alter table public.integrations add constraint integrations_id_org_key unique (id, organization_id);

create table public.commerce_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  integration_id uuid not null,
  provider text not null check (provider = 'stripe'),
  name text not null check (length(name) between 1 and 120),
  signing_secret_encrypted text not null,
  enabled boolean not null default false,
  livemode boolean not null default false,
  source_url text not null check (source_url ~ '^https://'),
  consent_notice_verified boolean not null default false,
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, provider, livemode),
  foreign key (integration_id, organization_id) references public.integrations(id, organization_id)
);
create table public.commerce_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  connection_id uuid not null,
  provider_event_id text not null check (length(provider_event_id) between 1 and 255),
  provider_order_id text not null check (length(provider_order_id) between 1 and 255),
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 1000000000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  currency_exponent integer not null check (currency_exponent between 0 and 3),
  occurred_at timestamptz not null,
  consent_marketing boolean not null,
  match_data jsonb not null default '{}' check (jsonb_typeof(match_data) = 'object'),
  source_url text not null,
  livemode boolean not null,
  quarantine_reason text check (quarantine_reason in ('future_event', 'expired_event', 'missing_match_data')),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  unique (connection_id, provider_event_id),
  unique (connection_id, provider_order_id),
  foreign key (connection_id, organization_id) references public.commerce_connections(id, organization_id)
);
create index commerce_orders_org_received on public.commerce_orders(organization_id, created_at desc);
-- Separate append-only decisions preserve the original fact, including after delivery.
create table public.commerce_order_voids (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  order_id uuid not null unique,
  reason text not null check (length(reason) between 3 and 500),
  created_at timestamptz not null default now(),
  foreign key (order_id, organization_id) references public.commerce_orders(id, organization_id)
);
alter table public.tracking_events alter column lead_id drop not null;
alter table public.tracking_events add column commerce_order_id uuid;
alter table public.tracking_events add constraint tracking_events_order_org_fkey
  foreign key (commerce_order_id, organization_id) references public.commerce_orders(id, organization_id);
alter table public.tracking_events add constraint tracking_event_one_source
  check ((lead_id is not null and commerce_order_id is null) or
         (lead_id is null and commerce_order_id is not null and event_name = 'sale'));
alter table public.tracking_events add constraint tracking_events_commerce_order_key unique (commerce_order_id);
alter table public.event_deliveries add column permanent_failure boolean not null default false;

create function app.guard_commerce_connection() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from organizations o join integrations i on i.organization_id = o.id
    where o.id = new.organization_id and o.client_type = 'ecommerce' and i.id = new.integration_id and i.provider = 'meta_capi') then
    raise exception 'commerce requires an ecommerce tenant and its Meta destination';
  end if;
  if tg_op = 'UPDATE' and (new.organization_id, new.integration_id, new.provider, new.livemode)
    is distinct from (old.organization_id, old.integration_id, old.provider, old.livemode) then
    raise exception 'connection identity is immutable';
  end if;
  return new;
end $$;
create trigger commerce_connection_guard before insert or update on public.commerce_connections
  for each row execute function app.guard_commerce_connection();
create function app.guard_commerce_destination() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.id, new.organization_id, new.provider, new.meta_pixel_id) is distinct from
    (old.id, old.organization_id, old.provider, old.meta_pixel_id) and exists
    (select 1 from commerce_connections where integration_id = old.id) then
    raise exception 'connected commerce destination identity is immutable';
  end if;
  return new;
end $$;
create trigger commerce_destination_guard before update on public.integrations
  for each row execute function app.guard_commerce_destination();

create function app.guard_commerce_org() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.client_type <> 'ecommerce' and exists(select 1 from commerce_connections where organization_id = old.id) then
    raise exception 'connected ecommerce client must retain its client type';
  end if;
  return new;
end $$;
create trigger commerce_org_guard before update on public.organizations for each row execute function app.guard_commerce_org();

create function app.immutable_commerce_fact() returns trigger language plpgsql as $$
begin raise exception 'commerce history is immutable; append a void decision instead'; end $$;
create trigger commerce_orders_immutable before update or delete on public.commerce_orders
  for each row execute function app.immutable_commerce_fact();
create trigger commerce_voids_immutable before update or delete on public.commerce_order_voids
  for each row execute function app.immutable_commerce_fact();
create trigger commerce_tracking_immutable before update or delete on public.tracking_events
  for each row when (old.commerce_order_id is not null) execute function app.immutable_commerce_fact();

create function app.prepare_commerce_order() returns trigger language plpgsql security definer set search_path = public as $$
declare c public.commerce_connections;
begin
  select * into c from commerce_connections where id = new.connection_id and organization_id = new.organization_id for share;
  if not found or not c.enabled or c.livemode <> new.livemode then raise exception 'inactive or mismatched connection'; end if;
  new.source_url := c.source_url;
  new.consent_marketing := new.consent_marketing and c.consent_notice_verified;
  if not new.consent_marketing then new.match_data := '{}'; end if;
  if exists (select 1 from jsonb_each_text(new.match_data) p where p.key not in ('em','ph','fn','ln','ct','st','zp','country','external_id') or p.value !~ '^[a-f0-9]{64}$') then
    raise exception 'match data must contain only normalized hashes';
  end if;
  new.quarantine_reason := case when new.occurred_at > now() then 'future_event'
    when new.occurred_at <= now() - interval '7 days' then 'expired_event'
    when new.consent_marketing and new.match_data = '{}' then 'missing_match_data' else null end;
  return new;
end $$;
create trigger commerce_orders_prepare before insert on public.commerce_orders
  for each row execute function app.prepare_commerce_order();
create function app.emit_commerce_purchase() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.quarantine_reason is null then
    insert into tracking_events(organization_id, commerce_order_id, event_name, occurred_at, value_minor, currency, event_id, source_id)
      values(new.organization_id, new.id, 'sale', new.occurred_at, new.amount_minor, new.currency, 'commerce_' || new.id::text, new.id);
  end if;
  return new;
end $$;
create trigger commerce_orders_emit after insert on public.commerce_orders for each row execute function app.emit_commerce_purchase();

create or replace function app.queue_event_delivery() returns trigger language plpgsql security definer set search_path = public as $$
declare has_consent boolean; has_integration boolean; queued public.delivery_status;
begin
  if new.commerce_order_id is not null then
    select consent_marketing into has_consent from commerce_orders where id = new.commerce_order_id and organization_id = new.organization_id;
  else
    select consent_marketing into has_consent from leads where id = new.lead_id and organization_id = new.organization_id;
  end if;
  select exists(select 1 from integrations where organization_id = new.organization_id and enabled) into has_integration;
  queued := case when not coalesce(has_consent,false) then 'skipped_no_consent'::public.delivery_status
    when not has_integration then 'skipped_no_integration'::public.delivery_status else 'pending'::public.delivery_status end;
  insert into event_deliveries(organization_id, tracking_event_id, status) values(new.organization_id, new.id, queued);
  return new;
end $$;

alter table public.commerce_connections enable row level security;
alter table public.commerce_orders enable row level security;
alter table public.commerce_order_voids enable row level security;
revoke all on public.commerce_connections, public.commerce_orders, public.commerce_order_voids from anon, authenticated;
grant select, insert, update on public.commerce_connections to authenticated;
grant select on public.commerce_orders, public.commerce_order_voids to authenticated;
grant all on public.commerce_connections, public.commerce_orders, public.commerce_order_voids to service_role;
create policy commerce_connections_admin on public.commerce_connections for all to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());
create policy commerce_orders_read on public.commerce_orders for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());
create policy commerce_voids_read on public.commerce_order_voids for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Short batches finish within the lease and serverless execution window.
create or replace function public.claim_event_deliveries(batch_size integer, only_tracking_event_id uuid default null)
returns table(delivery_id uuid, organization_id uuid, tracking_event_id uuid, attempts integer)
language sql security definer set search_path = public as $$
  with candidates as (
    select d.id from event_deliveries d where d.status in ('pending','failed') and not d.permanent_failure
      and d.next_attempt_at <= now() and (only_tracking_event_id is null or d.tracking_event_id = only_tracking_event_id)
    order by d.next_attempt_at, d.created_at for update skip locked limit least(greatest(coalesce(batch_size,5),1),5)
  ), claimed as (
    update event_deliveries d set next_attempt_at = now() + interval '2 minutes', updated_at = now()
    from candidates c where d.id = c.id returning d.id, d.organization_id, d.tracking_event_id, d.attempts
  ) select c.id, c.organization_id, c.tracking_event_id, c.attempts from claimed c;
$$;
revoke execute on function public.claim_event_deliveries(integer,uuid) from public, anon, authenticated;
grant execute on function public.claim_event_deliveries(integer,uuid) to service_role;

create function public.replay_commerce_delivery(org_id uuid, delivery_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare event_ref uuid;
begin
  if not app.is_platform_admin() then raise exception 'forbidden'; end if;
  update event_deliveries d set status = 'pending', permanent_failure = false, next_attempt_at = now(), updated_at = now()
  from tracking_events e join commerce_orders o on o.id = e.commerce_order_id and o.organization_id = e.organization_id
  join commerce_connections c on c.id = o.connection_id and c.organization_id = o.organization_id
  where d.id = delivery_id and d.organization_id = org_id and e.id = d.tracking_event_id and e.organization_id = org_id
    and d.status in ('failed','skipped_no_integration') and o.occurred_at > now() - interval '7 days'
    and o.occurred_at <= now() and o.consent_marketing and c.enabled
    and not exists(select 1 from commerce_order_voids v where v.order_id = o.id)
  returning d.tracking_event_id into event_ref;
  if event_ref is null then raise exception 'delivery is not replayable'; end if;
  return event_ref;
end $$;
revoke execute on function public.replay_commerce_delivery(uuid,uuid) from public, anon;
grant execute on function public.replay_commerce_delivery(uuid,uuid) to authenticated;

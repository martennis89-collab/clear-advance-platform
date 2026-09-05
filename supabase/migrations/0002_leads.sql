-- 0002_leads.sql — V0.2 lead ingestion.
--
-- api_keys authenticate a client's landing page; leads is where the money
-- starts. Both are tenant-scoped and both are written by the service role only:
-- an authenticated browser session can read leads, never create them.

-- The full pipeline is declared now so V0.3 needs no enum migration, but only
-- 'new' is ever set in V0.2. There is no transition logic and no history table
-- yet - see ROADMAP.md.
create type public.lead_status as enum (
  'new', 'contacted', 'qualified', 'booked', 'attended', 'won', 'lost'
);

-- --------------------------------------------------------------- api keys
create table public.api_keys (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name            text not null,
  -- First characters of the key, so a human can tell two keys apart in a list.
  key_prefix      text not null,
  -- SHA-256 of the full key. The plaintext is shown once at creation and never
  -- stored: a database dump must not hand over the ability to write leads.
  key_hash        text not null unique,
  created_at      timestamptz not null default now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz
);

create index api_keys_organization_idx on public.api_keys (organization_id);

-- ------------------------------------------------------------------ leads
create table public.leads (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  created_at       timestamptz not null default now(),

  name             text not null,
  phone_e164       text not null,
  email            text,
  consent_privacy  boolean not null default false,
  consent_marketing boolean not null default false,

  source           text not null default 'landing_page',
  status           public.lead_status not null default 'new',

  -- Shared with the landing page's Meta pixel event, and the dedupe key for a
  -- retried submission.
  event_id         text,

  landing_page     text,
  referrer         text,

  -- Stored verbatim as captured by the landing page, so a future attribution
  -- model can re-read whatever it needs.
  first_touch      jsonb not null default '{}'::jsonb,
  last_touch       jsonb not null default '{}'::jsonb,

  -- Lifted out of last_touch for indexing and grouping.
  utm_source       text,
  utm_medium       text,
  utm_campaign     text,
  utm_content      text,
  utm_term         text,
  campaign_id      text,
  adset_id         text,
  ad_id            text,
  fbclid           text,
  gclid            text
);

create index leads_org_created_idx on public.leads (organization_id, created_at desc);
create index leads_org_phone_idx on public.leads (organization_id, phone_e164);

-- Makes ingestion idempotent: the landing page retries on timeout, and a retry
-- must not produce a second lead.
create unique index leads_org_event_id_key
  on public.leads (organization_id, event_id)
  where event_id is not null;

-- -------------------------------------------------------------------- RLS
alter table public.api_keys enable row level security;
alter table public.leads    enable row level security;

-- api_keys has RLS enabled and deliberately zero policies: not even a platform
-- admin reads key hashes through the browser client. Service role only.

create policy "leads readable by org members and platform admins"
  on public.leads for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

create policy "leads updatable by org members and platform admins"
  on public.leads for update to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin())
  with check (app.is_org_member(organization_id) or app.is_platform_admin());

-- No insert policy: leads arrive only through /api/v1/leads, which uses the
-- service role after resolving the tenant from the API key.

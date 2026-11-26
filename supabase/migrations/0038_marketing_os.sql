-- 0038_marketing_os.sql - the agency's marketing operating system.
--
-- Everything here is Clear Advance's own working data ABOUT its clients: which
-- strategies exist, which client inherited which, which creatives were made,
-- which ads carry them, what was tested and what was learnt. None of it is a
-- clinic's data and no clinic user can read any of it.
--
-- Four rules shape every table below.
--
-- It is an agency workspace. Every table is readable only by marketing staff
-- (app.is_mkt_staff): platform admins, and people listed in mkt_staff. A person
-- can be marketing staff WITHOUT being a platform admin, which matters: a
-- marketing director needs the creative matrix, not every clinic's patients.
--
-- No patient is in here. The only bridge to the CRM is two functions: one
-- returns COUNTS per campaign and ad (mkt_funnel), the other the names of the
-- organisations a client can be linked to (mkt_organizations). No name, phone,
-- e-mail, note or lead id crosses into a mkt_ table.
--
-- Master knowledge is referenced, never copied. A client treatment points at a
-- playbook and pins a published version; what a client changes is one row in
-- mkt_client_overrides. Briefs and experiments keep the version they were
-- written against, so publishing a new playbook version rewrites no history.
--
-- Three statuses are three columns. What is being done (operational), what the
-- evidence says (evidence) and whether it applies to this client
-- (applicability) are derived separately in lib/marketing/status.ts and are
-- never folded into one word.
--
-- Nothing here can spend money or publish an advertisement. There is no stored
-- ad-platform credential in this schema at all (tokens live in the
-- environment), and writes to Meta are not implemented.
--
-- Re-runnable, as 0034-0037 are.

-- ------------------------------------------------------------ who is staff
create table if not exists public.mkt_staff (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  role       text not null check (role in ('owner', 'director', 'strategist', 'producer', 'analyst', 'assistant', 'reviewer')),
  active     boolean not null default true,
  added_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.mkt_staff is
  'Who works in the Marketing OS and as what. Platform admins are owners without a row.';

-- The caller's marketing role, or null. security definer for the same reason
-- app.is_org_member is: a policy on mkt_staff must not recurse into itself.
create or replace function app.mkt_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when app.is_platform_admin() then 'owner'
    else (select s.role from public.mkt_staff s where s.user_id = auth.uid() and s.active)
  end;
$$;

create or replace function app.is_mkt_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.mkt_role() is not null;
$$;

-- Permissions, not role names, are what policies and triggers ask about. The
-- matrix is here and mirrored in lib/marketing/access.ts for the screens.
--   write           create and edit working records
--   approve         approve offers, briefs, assets, campaign plans, reports
--   publish_master  approve master knowledge, publish a playbook version
--   admin           settings, prompts, automations, integrations
create or replace function app.mkt_can(perm text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case app.mkt_role()
    when 'owner'      then true
    when 'director'   then perm in ('write', 'approve', 'publish_master', 'admin')
    when 'strategist' then perm in ('write', 'approve')
    when 'producer'   then perm in ('write')
    when 'analyst'    then perm in ('write')
    when 'assistant'  then perm in ('write')
    else false
  end;
$$;

grant execute on function app.mkt_role() to authenticated;
grant execute on function app.is_mkt_staff() to authenticated;
grant execute on function app.mkt_can(text) to authenticated;

alter table public.mkt_staff enable row level security;

drop policy if exists "mkt staff readable by staff" on public.mkt_staff;
create policy "mkt staff readable by staff" on public.mkt_staff for select to authenticated
  using (app.is_mkt_staff());
drop policy if exists "mkt staff added by platform admins" on public.mkt_staff;
create policy "mkt staff added by platform admins" on public.mkt_staff for insert to authenticated
  with check (app.is_platform_admin());
drop policy if exists "mkt staff changed by platform admins" on public.mkt_staff;
create policy "mkt staff changed by platform admins" on public.mkt_staff for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());
drop policy if exists "mkt staff removed by platform admins" on public.mkt_staff;
create policy "mkt staff removed by platform admins" on public.mkt_staff for delete to authenticated
  using (app.is_platform_admin());
-- Said for this table as it is for every other one below: where new tables are
-- granted to anon by default, row level security alone would be the only thing
-- between a signed-out visitor and the staff list.
revoke all on table public.mkt_staff from anon;
grant select, insert, update, delete on table public.mkt_staff to authenticated;

-- ------------------------------------------------------------- settings
create table if not exists public.mkt_settings (
  id                 boolean primary key default true check (id),
  methodology_name   text not null default 'ClearAdvance Patient Acquisition Engine',
  agency_code        text not null default 'CA' check (agency_code ~ '^[A-Z0-9]{2,6}$'),
  -- Internal planning heuristics, not Meta requirements. Edited in Settings.
  budget_heuristics  jsonb not null default '[
    {"monthly": 400,  "min": 3, "max": 4},
    {"monthly": 500,  "min": 4, "max": 5},
    {"monthly": 750,  "min": 4, "max": 6},
    {"monthly": 1000, "min": 5, "max": 8},
    {"monthly": 1500, "min": 6, "max": 10},
    {"monthly": 3000, "min": 8, "max": 15}
  ]'::jsonb,
  -- Thresholds the decision support reads. Every one is a judgement call, so
  -- every one is a setting.
  thresholds         jsonb not null default '{
    "min_impressions_for_delivery": 1000,
    "min_spend_for_judgement": 30,
    "min_leads_for_quality": 10,
    "min_leads_for_promising": 8,
    "min_attended_for_validated": 5,
    "stale_days": 60,
    "low_qualification_rate": 0.3,
    "low_booking_rate": 0.3,
    "low_attendance_rate": 0.6,
    "low_acceptance_rate": 0.25
  }'::jsonb,
  weekly_rhythm      jsonb not null default '[]'::jsonb,
  -- What may ever be sent to an ad platform about an outcome. Empty: nothing.
  -- This module sends nothing regardless; the list exists so the review of a
  -- future integration has somewhere to be recorded.
  external_event_allowlist jsonb not null default '[]'::jsonb,
  updated_by         uuid references auth.users (id) on delete set null,
  updated_at         timestamptz not null default now()
);
insert into public.mkt_settings (id) values (true) on conflict (id) do nothing;

-- ------------------------------------------------------------- treatments
create table if not exists public.mkt_treatments (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique check (code ~ '^[A-Z0-9]{2,6}$'),
  name       text not null,
  name_bg    text,
  kind       text not null default 'treatment' check (kind in ('treatment', 'b2b')),
  sort       integer not null default 100,
  archived   boolean not null default false,
  created_at timestamptz not null default now()
);

-- -------------------------------------------------------- master knowledge
create table if not exists public.mkt_knowledge (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  title          text not null,
  body           text not null default '',
  category       text not null,
  tags           text[] not null default '{}',
  source         text,
  source_url     text,
  -- What kind of claim this is. An expert's opinion is not a platform rule.
  evidence_class text not null default 'internal_hypothesis' check (evidence_class in (
    'platform_requirement', 'official_documentation', 'external_expert',
    'operating_rule', 'internal_hypothesis', 'client_observation', 'validated_finding')),
  confidence     text not null default 'medium' check (confidence in ('low', 'medium', 'high')),
  treatments     text[] not null default '{}',
  markets        text[] not null default '{}',
  related        text[] not null default '{}',
  version        integer not null default 1,
  status         text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'archived')),
  author         uuid default auth.uid() references auth.users (id) on delete set null,
  approved_by    uuid references auth.users (id) on delete set null,
  last_reviewed  date,
  search         tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || coalesce(code, ''))) stored,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists mkt_knowledge_search_idx on public.mkt_knowledge using gin (search);
create index if not exists mkt_knowledge_category_idx on public.mkt_knowledge (category);

-- One history table for everything that is versioned: knowledge, playbooks,
-- offers, briefs, prompts. A row is what the thing looked like at that version.
create table if not exists public.mkt_versions (
  id          uuid primary key default gen_random_uuid(),
  entity_type text not null,
  entity_id   uuid not null,
  version     integer not null,
  snapshot    jsonb not null,
  note        text,
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (entity_type, entity_id, version)
);

-- --------------------------------------------------------------- playbooks
create table if not exists public.mkt_playbooks (
  id               uuid primary key default gen_random_uuid(),
  treatment_id     uuid not null unique references public.mkt_treatments (id) on delete restrict,
  title            text not null,
  -- Free-form sections: overview, objectives, restrictions, landing page,
  -- assistant knowledge, qualification, follow-up, metrics, testing priorities.
  sections         jsonb not null default '{}'::jsonb,
  -- 'starter' content was drafted to be reviewed. It is not validated
  -- marketing intelligence and every screen says so.
  maturity         text not null default 'starter' check (maturity in ('starter', 'developed')),
  published_version integer not null default 0,
  status           text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  updated_at       timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

-- Personas, motivations, objections, offer templates, formats, visual
-- directions. One table: they share a shape and a lifecycle.
create table if not exists public.mkt_playbook_items (
  id           uuid primary key default gen_random_uuid(),
  playbook_id  uuid not null references public.mkt_playbooks (id) on delete cascade,
  kind         text not null check (kind in ('persona', 'motivation', 'objection', 'offer_template', 'format', 'visual_direction')),
  code         text not null,
  title        text not null,
  body         text not null default '',
  data         jsonb not null default '{}'::jsonb,
  review_state text not null default 'needs_review' check (review_state in ('needs_review', 'reviewed')),
  sort         integer not null default 100,
  archived     boolean not null default false,
  unique (playbook_id, kind, code)
);

-- Angle: the strategic reason a patient may engage.
create table if not exists public.mkt_angles (
  id           uuid primary key default gen_random_uuid(),
  playbook_id  uuid not null references public.mkt_playbooks (id) on delete cascade,
  code         text not null unique,
  short_code   text not null,
  title        text not null,
  motivation   text not null default '',
  description  text not null default '',
  example_hook text,
  restrictions text,
  awareness    smallint[] not null default '{}',
  -- Facts a client must have verified before this angle is used ('financing').
  requires     text[] not null default '{}',
  priority     integer not null default 100,
  review_state text not null default 'needs_review' check (review_state in ('needs_review', 'reviewed')),
  archived     boolean not null default false,
  search       tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(motivation, '') || ' ' || coalesce(description, '') || ' ' || code)) stored,
  created_at   timestamptz not null default now()
);
create index if not exists mkt_angles_search_idx on public.mkt_angles using gin (search);

-- Concept: one specific creative idea expressing an angle. client_id is set
-- for a concept a client's work produced; null for the master library.
create table if not exists public.mkt_concepts (
  id            uuid primary key default gen_random_uuid(),
  playbook_id   uuid not null references public.mkt_playbooks (id) on delete cascade,
  client_id     uuid,
  code          text not null unique,
  short_code    text not null,
  title         text not null,
  idea          text not null default '',
  visual        text not null default '',
  formats       text[] not null default '{}',
  primary_text  text,
  headline      text,
  cta           text,
  restrictions  text,
  hypothesis    text,
  landing       text,
  production    text,
  personas      text[] not null default '{}',
  motivations   text[] not null default '{}',
  objections    text[] not null default '{}',
  awareness     smallint[] not null default '{}',
  requires      text[] not null default '{}',
  origin        text not null default 'starter' check (origin in ('starter', 'team', 'research', 'ai_draft', 'import')),
  review_state  text not null default 'needs_review' check (review_state in ('needs_review', 'reviewed')),
  archived      boolean not null default false,
  search        tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(idea, '') || ' ' || coalesce(headline, '') || ' ' || code)) stored,
  created_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists mkt_concepts_search_idx on public.mkt_concepts using gin (search);
create index if not exists mkt_concepts_playbook_idx on public.mkt_concepts (playbook_id);

-- A concept may serve several angles; one of them is its home.
create table if not exists public.mkt_concept_angles (
  concept_id uuid not null references public.mkt_concepts (id) on delete cascade,
  angle_id   uuid not null references public.mkt_angles (id) on delete cascade,
  is_primary boolean not null default false,
  primary key (concept_id, angle_id)
);
create unique index if not exists mkt_concept_one_primary_idx on public.mkt_concept_angles (concept_id) where is_primary;

-- Hook: the opening message of a concept.
create table if not exists public.mkt_hooks (
  id           uuid primary key default gen_random_uuid(),
  concept_id   uuid not null references public.mkt_concepts (id) on delete cascade,
  short_code   text not null,
  text         text not null,
  language     text not null default 'bg',
  awareness    smallint[] not null default '{}',
  origin       text not null default 'starter' check (origin in ('starter', 'team', 'research', 'ai_draft', 'import')),
  review_state text not null default 'needs_review' check (review_state in ('needs_review', 'reviewed')),
  archived     boolean not null default false,
  search       tsvector generated always as (to_tsvector('simple', coalesce(text, ''))) stored,
  created_at   timestamptz not null default now(),
  unique (concept_id, short_code)
);
create index if not exists mkt_hooks_search_idx on public.mkt_hooks using gin (search);

-- ------------------------------------------------------------------ clients
-- A marketing client. It LINKS to the organisation where one exists and never
-- duplicates it: name, currency and the CRM stay in `organizations`. The
-- agency's own brand is a client with no organisation.
create table if not exists public.mkt_clients (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid unique references public.organizations (id) on delete set null,
  code            text not null unique check (code ~ '^[A-Z0-9]{2,8}$'),
  name            text not null,
  kind            text not null default 'clinic' check (kind in ('clinic', 'internal')),
  status          text not null default 'onboarding' check (status in ('onboarding', 'active', 'paused', 'archived')),
  -- The onboarding answers: website, location, service area, languages,
  -- clinicians, equipment, consultation, pricing, financing, capacity,
  -- social profiles, landing pages, responsibilities, reporting.
  profile         jsonb not null default '{}'::jsonb,
  brand           jsonb not null default '{}'::jsonb,
  approved_claims text not null default '',
  prohibited_claims text not null default '',
  -- Facts the team has checked with the clinic ('financing', 'pricing', ...).
  verified_facts  text[] not null default '{}',
  monthly_budget  numeric(12, 2),
  currency        text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  retainer        numeric(12, 2),
  fee_per_booking numeric(12, 2),
  -- Known arrangements are loaded as unconfirmed; a person confirms them.
  commercial_confirmed boolean not null default false,
  meta_ad_account text,
  meta_page_id    text,
  higgsfield_project_url text,
  owner_id        uuid references auth.users (id) on delete set null,
  onboarding_step integer not null default 1,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

do $$ begin
  alter table public.mkt_concepts add constraint mkt_concepts_client_fk foreign key (client_id) references public.mkt_clients (id) on delete cascade;
exception when duplicate_object then null; end $$;

create table if not exists public.mkt_client_treatments (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.mkt_clients (id) on delete cascade,
  treatment_id     uuid not null references public.mkt_treatments (id) on delete restrict,
  playbook_id      uuid references public.mkt_playbooks (id) on delete restrict,
  -- The published playbook version this client works from. A newer published
  -- version is an update to review, never an overwrite.
  playbook_version integer not null default 0,
  priority         integer not null default 100,
  status           text not null default 'planning' check (status in ('planning', 'active', 'paused', 'archived')),
  monthly_budget   numeric(12, 2),
  objectives       text not null default '',
  landing_url      text,
  created_at       timestamptz not null default now(),
  unique (client_id, treatment_id)
);

-- What a client changed about one inherited thing. The master row is never
-- edited for a client; this row is the whole difference.
create table if not exists public.mkt_client_overrides (
  id                  uuid primary key default gen_random_uuid(),
  client_treatment_id uuid not null references public.mkt_client_treatments (id) on delete cascade,
  entity_type         text not null check (entity_type in ('angle', 'concept', 'hook', 'item', 'playbook')),
  entity_id           uuid not null,
  applicability       text check (applicability in ('applicable', 'requires_review', 'not_applicable')),
  applicability_reason text,
  fields              jsonb not null default '{}'::jsonb,
  -- A person may overrule a derived status, with a reason, on the record.
  manual_operational  text,
  manual_evidence     text,
  manual_reason       text,
  updated_by          uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at          timestamptz not null default now(),
  unique (client_treatment_id, entity_type, entity_id)
);

create table if not exists public.mkt_offers (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.mkt_clients (id) on delete cascade,
  treatment_id  uuid references public.mkt_treatments (id) on delete set null,
  template_code text,
  title         text not null,
  -- The value equation, answered: outcome, confidence, uncertainty, effort,
  -- first step, pricing, what the consultation includes, differentiator, proof.
  body          jsonb not null default '{}'::jsonb,
  score         jsonb not null default '{}'::jsonb,
  version       integer not null default 1,
  status        text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'retired')),
  approved_by   uuid references auth.users (id) on delete set null,
  created_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ----------------------------------------------------------------- creative
create table if not exists public.mkt_briefs (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.mkt_clients (id) on delete cascade,
  client_treatment_id uuid references public.mkt_client_treatments (id) on delete set null,
  angle_id            uuid references public.mkt_angles (id) on delete set null,
  concept_id          uuid references public.mkt_concepts (id) on delete set null,
  hook_id             uuid references public.mkt_hooks (id) on delete set null,
  offer_id            uuid references public.mkt_offers (id) on delete set null,
  code                text not null,
  title               text not null,
  format              text not null,
  -- The structured brief and the production prompt, exactly as written.
  content             jsonb not null default '{}'::jsonb,
  prompt              text not null default '',
  prompt_code         text,
  prompt_version      integer,
  playbook_version    integer,
  offer_version       integer,
  version             integer not null default 1,
  status              text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'archived')),
  approved_by         uuid references auth.users (id) on delete set null,
  created_by          uuid default auth.uid() references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists mkt_briefs_client_idx on public.mkt_briefs (client_id, concept_id);

create table if not exists public.mkt_assets (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid references public.mkt_clients (id) on delete cascade,
  brief_id        uuid references public.mkt_briefs (id) on delete set null,
  angle_id        uuid references public.mkt_angles (id) on delete set null,
  concept_id      uuid references public.mkt_concepts (id) on delete set null,
  hook_id         uuid references public.mkt_hooks (id) on delete set null,
  treatment_id    uuid references public.mkt_treatments (id) on delete set null,
  kind            text not null default 'image' check (kind in ('image', 'video', 'logo', 'brand', 'clinician', 'clinic', 'equipment', 'patient', 'document', 'reference', 'export')),
  code            text,
  title           text not null,
  format          text,
  storage_path    text,
  external_url    text,
  mime            text,
  bytes           bigint,
  width           integer,
  height          integer,
  duration_s      numeric(8, 2),
  sha256          text,
  -- How the file came to exist, kept so nobody mistakes one for another.
  source          text not null default 'upload' check (source in ('upload', 'generated', 'import', 'external_link')),
  provider        text,
  model           text,
  external_job_id text,
  prompt          text,
  rights          text,
  rights_confirmed boolean not null default false,
  -- A patient's image needs a consent on file; without the reference the
  -- database refuses approval (trigger below).
  contains_patient boolean not null default false,
  patient_consent_ref text,
  compliance      jsonb not null default '{}'::jsonb,
  review_note     text,
  status          text not null default 'draft' check (status in ('draft', 'in_review', 'revision_requested', 'approved', 'ready', 'archived')),
  version         integer not null default 1,
  parent_id       uuid references public.mkt_assets (id) on delete set null,
  tags            text[] not null default '{}',
  favorite        boolean not null default false,
  approved_by     uuid references auth.users (id) on delete set null,
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists mkt_assets_client_idx on public.mkt_assets (client_id, concept_id);
create index if not exists mkt_assets_sha_idx on public.mkt_assets (sha256) where sha256 is not null;

-- ---------------------------------------------------------------- campaigns
create table if not exists public.mkt_imports (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('performance', 'campaigns', 'research', 'creatives')),
  client_id   uuid references public.mkt_clients (id) on delete cascade,
  filename    text,
  status      text not null default 'done' check (status in ('done', 'rolled_back')),
  rows_total  integer not null default 0,
  rows_ok     integer not null default 0,
  rows_error  integer not null default 0,
  errors      jsonb not null default '[]'::jsonb,
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.mkt_campaigns (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.mkt_clients (id) on delete cascade,
  client_treatment_id uuid references public.mkt_client_treatments (id) on delete set null,
  name                text not null,
  platform            text not null default 'meta' check (platform in ('meta', 'google', 'tiktok', 'other')),
  objective           text not null default 'leads',
  geo                 text,
  eligibility         text,
  monthly_budget      numeric(12, 2),
  daily_budget        numeric(12, 2),
  structure           jsonb not null default '{}'::jsonb,
  landing_url         text,
  conversion_event    text,
  tracking_note       text,
  risks               text,
  checklist           jsonb not null default '{}'::jsonb,
  launch_date         date,
  review_date         date,
  owner_id            uuid references auth.users (id) on delete set null,
  status              text not null default 'planned' check (status in ('planned', 'in_review', 'approved', 'live', 'paused', 'ended', 'archived')),
  approved_by         uuid references auth.users (id) on delete set null,
  external_id         text,
  -- Where this row's facts came from. Shown wherever the row is shown.
  data_source         text not null default 'manual' check (data_source in ('manual', 'import', 'sync')),
  import_id           uuid references public.mkt_imports (id) on delete set null,
  created_by          uuid default auth.uid() references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create unique index if not exists mkt_campaigns_external_idx on public.mkt_campaigns (client_id, platform, external_id) where external_id is not null;

create table if not exists public.mkt_ads (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.mkt_clients (id) on delete cascade,
  campaign_id        uuid not null references public.mkt_campaigns (id) on delete cascade,
  adset_name         text,
  adset_external_id  text,
  name               text not null,
  asset_id           uuid references public.mkt_assets (id) on delete set null,
  brief_id           uuid references public.mkt_briefs (id) on delete set null,
  angle_id           uuid references public.mkt_angles (id) on delete set null,
  concept_id         uuid references public.mkt_concepts (id) on delete set null,
  hook_id            uuid references public.mkt_hooks (id) on delete set null,
  offer_id           uuid references public.mkt_offers (id) on delete set null,
  external_id        text,
  -- Published is not delivering. Two columns, so one cannot stand for the other.
  publication_status text not null default 'not_published' check (publication_status in ('not_published', 'published', 'paused', 'archived', 'unknown')),
  delivery_status    text not null default 'unknown' check (delivery_status in ('unknown', 'no_delivery', 'delivering', 'stopped')),
  first_delivery_on  date,
  last_delivery_on   date,
  status_source      text not null default 'manual' check (status_source in ('manual', 'import', 'sync')),
  status_confirmed_by uuid references auth.users (id) on delete set null,
  status_confirmed_at timestamptz,
  import_id          uuid references public.mkt_imports (id) on delete set null,
  created_by         uuid default auth.uid() references auth.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index if not exists mkt_ads_external_idx on public.mkt_ads (client_id, external_id) where external_id is not null;
create index if not exists mkt_ads_concept_idx on public.mkt_ads (client_id, concept_id);

-- One row per ad (or campaign) per day per source. Spend and delivery as the
-- platform reported them; outcomes are NOT here - they are counted from the
-- CRM by mkt_funnel, because a platform's "lead" is not a patient.
create table if not exists public.mkt_performance (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.mkt_clients (id) on delete cascade,
  campaign_id   uuid references public.mkt_campaigns (id) on delete cascade,
  ad_id         uuid references public.mkt_ads (id) on delete cascade,
  day           date not null,
  spend         numeric(12, 2) not null default 0 check (spend >= 0),
  impressions   bigint not null default 0 check (impressions >= 0),
  reach         bigint check (reach >= 0),
  clicks        bigint not null default 0 check (clicks >= 0),
  landing_views bigint check (landing_views >= 0),
  platform_leads bigint check (platform_leads >= 0),
  source        text not null check (source in ('manual', 'import', 'sync')),
  import_id     uuid references public.mkt_imports (id) on delete cascade,
  created_at    timestamptz not null default now(),
  check (campaign_id is not null or ad_id is not null)
);
-- Importing or syncing the same day twice replaces the figure, never adds it.
create unique index if not exists mkt_performance_ad_day_idx on public.mkt_performance (ad_id, day) where ad_id is not null;
create unique index if not exists mkt_performance_campaign_day_idx on public.mkt_performance (campaign_id, day) where ad_id is null;
create index if not exists mkt_performance_client_day_idx on public.mkt_performance (client_id, day);

-- -------------------------------------------------------------- experiments
create table if not exists public.mkt_experiments (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.mkt_clients (id) on delete cascade,
  client_treatment_id uuid references public.mkt_client_treatments (id) on delete set null,
  campaign_id         uuid references public.mkt_campaigns (id) on delete set null,
  angle_id            uuid references public.mkt_angles (id) on delete set null,
  concept_id          uuid references public.mkt_concepts (id) on delete set null,
  title               text not null,
  category            text not null check (category in ('concept', 'execution', 'offer', 'hook', 'format', 'landing_page', 'audience', 'cta', 'follow_up', 'booking', 'qualification')),
  -- An observation of what Meta chose to deliver is not a randomised test, and
  -- the record says which one this is.
  design              text not null default 'observational' check (design in ('observational', 'controlled')),
  hypothesis          text not null default '',
  objective           text not null default '',
  primary_metric      text not null default 'cost_per_qualified_lead',
  secondary_metrics   text[] not null default '{}',
  baseline            text,
  budget              numeric(12, 2),
  start_date          date,
  review_date         date,
  decision_rule       text not null default '',
  confounders         text not null default '',
  status              text not null default 'draft' check (status in ('draft', 'planned', 'running', 'in_review', 'completed', 'cancelled')),
  result              text,
  evidence_status     text check (evidence_status in ('insufficient_data', 'inconclusive', 'promising', 'validated', 'unsuccessful', 'needs_retesting')),
  confidence          text check (confidence in ('low', 'medium', 'high')),
  decision            text,
  learning            text,
  next_action         text,
  -- The figures the evaluation was made on, frozen at that moment.
  evaluation          jsonb,
  evaluated_by        uuid references auth.users (id) on delete set null,
  evaluated_at        timestamptz,
  playbook_version    integer,
  owner_id            uuid references auth.users (id) on delete set null,
  created_by          uuid default auth.uid() references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists mkt_experiments_client_idx on public.mkt_experiments (client_id, concept_id);

create table if not exists public.mkt_experiment_variants (
  id            uuid primary key default gen_random_uuid(),
  experiment_id uuid not null references public.mkt_experiments (id) on delete cascade,
  label         text not null,
  is_control    boolean not null default false,
  ad_id         uuid references public.mkt_ads (id) on delete set null,
  asset_id      uuid references public.mkt_assets (id) on delete set null,
  concept_id    uuid references public.mkt_concepts (id) on delete set null,
  hook_id       uuid references public.mkt_hooks (id) on delete set null,
  offer_id      uuid references public.mkt_offers (id) on delete set null,
  note          text
);

create table if not exists public.mkt_learnings (
  id             uuid primary key default gen_random_uuid(),
  experiment_id  uuid references public.mkt_experiments (id) on delete set null,
  client_id      uuid references public.mkt_clients (id) on delete set null,
  treatment_id   uuid references public.mkt_treatments (id) on delete set null,
  angle_id       uuid references public.mkt_angles (id) on delete set null,
  concept_id     uuid references public.mkt_concepts (id) on delete set null,
  title          text not null,
  outcome        text not null default '',
  evidence       text not null default '',
  limitations    text not null default '',
  confidence     text not null default 'low' check (confidence in ('low', 'medium', 'high')),
  application    text not null default '',
  not_when       text not null default '',
  dimensions     jsonb not null default '{}'::jsonb,
  review_date    date,
  -- observation -> proposed -> approved (and then it is a knowledge item).
  status         text not null default 'observation' check (status in ('observation', 'proposed', 'approved', 'rejected')),
  knowledge_id   uuid references public.mkt_knowledge (id) on delete set null,
  created_by     uuid default auth.uid() references auth.users (id) on delete set null,
  created_at     timestamptz not null default now()
);

-- ------------------------------------------------------------------ research
create table if not exists public.mkt_research (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null default 'competitor_ad' check (kind in ('competitor_ad', 'website', 'review_insight', 'note')),
  advertiser     text,
  country        text,
  treatment_id   uuid references public.mkt_treatments (id) on delete set null,
  platform       text,
  source_url     text,
  external_ad_id text,
  first_seen     date,
  last_seen      date,
  active         boolean,
  copy           text,
  headline       text,
  cta            text,
  offer          text,
  format         text,
  angle_note     text,
  persona_note   text,
  awareness      smallint,
  visual_note    text,
  landing_url    text,
  notes          text,
  -- An analysis is a reading of the ad, by a person or a model, and says which.
  analysis       jsonb not null default '{}'::jsonb,
  limitations    text not null default 'How long an advertisement has run says nothing about whether it is profitable.',
  concept_id     uuid references public.mkt_concepts (id) on delete set null,
  status         text not null default 'unreviewed' check (status in ('unreviewed', 'reviewed', 'used', 'archived')),
  source         text not null default 'manual' check (source in ('manual', 'import', 'sync')),
  import_id      uuid references public.mkt_imports (id) on delete set null,
  search         tsvector generated always as (to_tsvector('simple', coalesce(advertiser, '') || ' ' || coalesce(copy, '') || ' ' || coalesce(headline, '') || ' ' || coalesce(notes, ''))) stored,
  created_by     uuid default auth.uid() references auth.users (id) on delete set null,
  created_at     timestamptz not null default now()
);
create unique index if not exists mkt_research_external_idx on public.mkt_research (platform, external_ad_id) where external_ad_id is not null;
create index if not exists mkt_research_search_idx on public.mkt_research using gin (search);

-- ---------------------------------------------------------------- operations
create table if not exists public.mkt_tasks (
  id           uuid primary key default gen_random_uuid(),
  client_id    uuid references public.mkt_clients (id) on delete cascade,
  title        text not null,
  body         text not null default '',
  kind         text not null default 'task' check (kind in ('task', 'approval', 'review', 'event')),
  category     text not null default 'general' check (category in ('general', 'onboarding', 'production', 'review', 'launch', 'experiment', 'research', 'reporting', 'meeting', 'offer', 'playbook', 'integration', 'rhythm')),
  status       text not null default 'todo' check (status in ('todo', 'doing', 'in_review', 'done', 'cancelled')),
  priority     text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  due_date     date,
  assignee_id  uuid references auth.users (id) on delete set null,
  entity_type  text,
  entity_id    uuid,
  blocked_by   uuid references public.mkt_tasks (id) on delete set null,
  recurrence   text check (recurrence in ('daily', 'weekly', 'monthly')),
  -- Set by automations so the same event never makes the same task twice.
  dedupe_key   text unique,
  created_by   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists mkt_tasks_open_idx on public.mkt_tasks (status, due_date);

create table if not exists public.mkt_comments (
  id          uuid primary key default gen_random_uuid(),
  entity_type text not null,
  entity_id   uuid not null,
  body        text not null,
  author_id   uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists mkt_comments_entity_idx on public.mkt_comments (entity_type, entity_id, created_at);

-- Who did what. Append-only: no policy lets anyone change or remove a row.
create table if not exists public.mkt_activity (
  id          uuid primary key default gen_random_uuid(),
  actor_id    uuid default auth.uid() references auth.users (id) on delete set null,
  -- 'user', 'automation', 'sync' or 'ai': a recommendation is not an action.
  actor_kind  text not null default 'user' check (actor_kind in ('user', 'automation', 'sync', 'ai')),
  action      text not null,
  entity_type text,
  entity_id   uuid,
  client_id   uuid references public.mkt_clients (id) on delete set null,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists mkt_activity_recent_idx on public.mkt_activity (created_at desc);
create index if not exists mkt_activity_entity_idx on public.mkt_activity (entity_type, entity_id);

create table if not exists public.mkt_notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  title      text not null,
  href       text,
  kind       text not null default 'info',
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists mkt_notifications_user_idx on public.mkt_notifications (user_id, read_at);

create table if not exists public.mkt_saved_views (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  area       text not null,
  name       text not null,
  href       text not null,
  favorite   boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.mkt_opportunities (
  id          uuid primary key default gen_random_uuid(),
  dedupe_key  text not null unique,
  client_id   uuid references public.mkt_clients (id) on delete cascade,
  kind        text not null,
  title       text not null,
  reasoning   text not null default '',
  evidence    jsonb not null default '{}'::jsonb,
  href        text,
  score       integer not null default 0,
  origin      text not null default 'rules' check (origin in ('rules', 'ai')),
  status      text not null default 'open' check (status in ('open', 'dismissed', 'deferred', 'approved', 'converted', 'resolved')),
  defer_until date,
  task_id     uuid references public.mkt_tasks (id) on delete set null,
  decided_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.mkt_reports (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid references public.mkt_clients (id) on delete cascade,
  kind        text not null default 'monthly' check (kind in ('weekly', 'monthly', 'custom', 'internal')),
  title       text not null,
  period_from date not null,
  period_to   date not null,
  -- The figures as they were when the report was drawn up, with their sources
  -- and what was missing. A report does not change when the data later does.
  content     jsonb not null default '{}'::jsonb,
  commentary  jsonb not null default '{}'::jsonb,
  status      text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'archived')),
  approved_by uuid references auth.users (id) on delete set null,
  created_by  uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.mkt_commercial_models (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid references public.mkt_clients (id) on delete cascade,
  name       text not null,
  scenario   text not null default 'expected' check (scenario in ('conservative', 'expected', 'optimistic', 'custom')),
  inputs     jsonb not null,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------- AI and plumbing
create table if not exists public.mkt_prompts (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  title      text not null,
  purpose    text not null default '',
  body       text not null,
  version    integer not null default 1,
  status     text not null default 'draft' check (status in ('draft', 'approved', 'archived')),
  approved_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.mkt_ai_usage (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid default auth.uid() references auth.users (id) on delete set null,
  purpose        text not null,
  provider       text not null,
  model          text,
  prompt_code    text,
  prompt_version integer,
  tokens_in      integer not null default 0,
  tokens_out     integer not null default 0,
  ok             boolean not null default true,
  error_code     text,
  created_at     timestamptz not null default now()
);

create table if not exists public.mkt_ai_messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role            text not null check (role in ('user', 'assistant')),
  content         text not null,
  -- Which records the answer was built from, so it can be checked.
  refs            jsonb not null default '[]'::jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists mkt_ai_messages_conv_idx on public.mkt_ai_messages (conversation_id, created_at);

-- One row per run of a connector: what was asked, what came back, what failed.
create table if not exists public.mkt_sync_runs (
  id          uuid primary key default gen_random_uuid(),
  provider    text not null,
  client_id   uuid references public.mkt_clients (id) on delete cascade,
  kind        text not null,
  -- 'live' or 'fixture'. A run against a test adapter is never shown as live.
  mode        text not null default 'live' check (mode in ('live', 'fixture')),
  status      text not null check (status in ('running', 'ok', 'failed')),
  stats       jsonb not null default '{}'::jsonb,
  error       text,
  started_by  uuid references auth.users (id) on delete set null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists mkt_sync_runs_recent_idx on public.mkt_sync_runs (provider, started_at desc);

-- A fixed set of rules that can be switched on and off. Deliberately not a
-- builder: each rule is code (lib/marketing/automations.ts), this is its switch.
create table if not exists public.mkt_automations (
  code         text primary key,
  title        text not null,
  description  text not null default '',
  enabled      boolean not null default true,
  last_run_at  timestamptz,
  last_result  text,
  updated_by   uuid references auth.users (id) on delete set null
);

-- --------------------------------------------------------------------- RLS
do $$
declare
  t text;
  -- Working records: staff read, people with 'write' create and change.
  working text[] := array[
    'mkt_treatments', 'mkt_knowledge', 'mkt_playbooks', 'mkt_playbook_items', 'mkt_angles', 'mkt_concepts',
    'mkt_concept_angles', 'mkt_hooks', 'mkt_clients', 'mkt_client_treatments', 'mkt_client_overrides',
    'mkt_offers', 'mkt_briefs', 'mkt_assets', 'mkt_imports', 'mkt_campaigns', 'mkt_ads', 'mkt_performance',
    'mkt_experiments', 'mkt_experiment_variants', 'mkt_learnings', 'mkt_research', 'mkt_tasks', 'mkt_comments',
    'mkt_opportunities', 'mkt_reports', 'mkt_commercial_models', 'mkt_sync_runs'];
  -- Configuration: staff read, people with 'admin' change.
  config text[] := array['mkt_settings', 'mkt_prompts', 'mkt_automations'];
  -- History: staff read, anyone who can write adds, nobody changes or removes.
  append_only text[] := array['mkt_versions', 'mkt_activity', 'mkt_ai_usage'];
  -- Personal: a person's own rows only.
  personal text[] := array['mkt_notifications', 'mkt_saved_views', 'mkt_ai_messages'];
begin
  foreach t in array working || config || append_only || personal loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon', t);
  end loop;

  foreach t in array working loop
    execute format('drop policy if exists "%s read by marketing staff" on public.%I', t, t);
    execute format('create policy "%s read by marketing staff" on public.%I for select to authenticated using (app.is_mkt_staff())', t, t);
    execute format('drop policy if exists "%s added by marketing writers" on public.%I', t, t);
    execute format('create policy "%s added by marketing writers" on public.%I for insert to authenticated with check (app.mkt_can(''write''))', t, t);
    execute format('drop policy if exists "%s changed by marketing writers" on public.%I', t, t);
    execute format('create policy "%s changed by marketing writers" on public.%I for update to authenticated using (app.mkt_can(''write'')) with check (app.mkt_can(''write''))', t, t);
    execute format('drop policy if exists "%s removed by marketing writers" on public.%I', t, t);
    execute format('create policy "%s removed by marketing writers" on public.%I for delete to authenticated using (app.mkt_can(''write''))', t, t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;

  foreach t in array config loop
    execute format('drop policy if exists "%s read by marketing staff" on public.%I', t, t);
    execute format('create policy "%s read by marketing staff" on public.%I for select to authenticated using (app.is_mkt_staff())', t, t);
    execute format('drop policy if exists "%s added by marketing admins" on public.%I', t, t);
    execute format('create policy "%s added by marketing admins" on public.%I for insert to authenticated with check (app.mkt_can(''admin''))', t, t);
    execute format('drop policy if exists "%s changed by marketing admins" on public.%I', t, t);
    execute format('create policy "%s changed by marketing admins" on public.%I for update to authenticated using (app.mkt_can(''admin'')) with check (app.mkt_can(''admin''))', t, t);
    execute format('grant select, insert, update on table public.%I to authenticated', t);
  end loop;

  foreach t in array append_only loop
    execute format('drop policy if exists "%s read by marketing staff" on public.%I', t, t);
    execute format('create policy "%s read by marketing staff" on public.%I for select to authenticated using (app.is_mkt_staff())', t, t);
    execute format('drop policy if exists "%s added by marketing writers" on public.%I', t, t);
    execute format('create policy "%s added by marketing writers" on public.%I for insert to authenticated with check (app.mkt_can(''write''))', t, t);
    execute format('grant select, insert on table public.%I to authenticated', t);
  end loop;

  foreach t in array personal loop
    execute format('drop policy if exists "%s own rows" on public.%I', t, t);
    execute format('create policy "%s own rows" on public.%I for all to authenticated using (app.is_mkt_staff() and user_id = auth.uid()) with check (app.is_mkt_staff() and user_id = auth.uid())', t, t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
  end loop;

  foreach t in array working || config || append_only || personal || array['mkt_staff'] loop
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

-- A notification is written FOR someone else, so insert is wider than the
-- personal read: any writer may notify any member of staff.
drop policy if exists "mkt_notifications sent by marketing writers" on public.mkt_notifications;
create policy "mkt_notifications sent by marketing writers" on public.mkt_notifications for insert to authenticated
  with check (app.mkt_can('write'));

-- A playbook snapshot IS the published version. Only someone who may publish
-- writes one, so a refused attempt cannot leave a snapshot behind that a later,
-- permitted publication of the same version number would silently keep.
drop policy if exists "mkt_versions added by marketing writers" on public.mkt_versions;
create policy "mkt_versions added by marketing writers" on public.mkt_versions for insert to authenticated
  with check (app.mkt_can('write') and (entity_type <> 'playbook' or app.mkt_can('publish_master')));

-- ------------------------------------------------------- approval guards
-- Row level security says who may edit a row; it cannot say who may APPROVE
-- one. These triggers do. A call with no user (the service role, in the worker)
-- passes: it has no approval paths and the tests pin that.
create or replace function app.mkt_guard_approval()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  perm text := tg_argv[0];
begin
  if auth.uid() is null then return new; end if;
  if new.status in ('approved', 'ready', 'published')
     and (tg_op = 'INSERT' or new.status is distinct from old.status)
     and not app.mkt_can(perm) then
    raise exception 'marketing: approving this needs the % permission', perm using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  pair text[];
begin
  foreach pair slice 1 in array array[
    ['mkt_knowledge', 'publish_master'], ['mkt_playbooks', 'publish_master'], ['mkt_prompts', 'publish_master'],
    ['mkt_offers', 'approve'], ['mkt_briefs', 'approve'], ['mkt_assets', 'approve'],
    ['mkt_campaigns', 'approve'], ['mkt_reports', 'approve']] loop
    execute format('drop trigger if exists mkt_guard_approval on public.%I', pair[1]);
    execute format('create trigger mkt_guard_approval before insert or update on public.%I for each row execute function app.mkt_guard_approval(%L)', pair[1], pair[2]);
  end loop;
end $$;

-- The status guard sees a playbook's FIRST publication only: after it the
-- status stays 'published' and publishing again just counts the version up.
-- The version number is therefore guarded in its own right.
create or replace function app.mkt_guard_playbook_version()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;
  if ((tg_op = 'INSERT' and new.published_version <> 0)
      or (tg_op = 'UPDATE' and new.published_version is distinct from old.published_version))
     and not app.mkt_can('publish_master') then
    raise exception 'marketing: publishing a playbook version needs the publish_master permission' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists mkt_guard_playbook_version on public.mkt_playbooks;
create trigger mkt_guard_playbook_version before insert or update on public.mkt_playbooks for each row execute function app.mkt_guard_playbook_version();

-- Promoting a learning into master intelligence is a master change.
create or replace function app.mkt_guard_learning()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return new; end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or new.status is distinct from old.status) and not app.mkt_can('publish_master') then
    raise exception 'marketing: approving a learning as master intelligence needs the publish_master permission' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists mkt_guard_learning on public.mkt_learnings;
create trigger mkt_guard_learning before insert or update on public.mkt_learnings for each row execute function app.mkt_guard_learning();

-- An asset is not approved with its questions open: rights must be confirmed,
-- and a patient's image needs the consent it rests on.
create or replace function app.mkt_guard_asset()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status in ('approved', 'ready') then
    if not new.rights_confirmed then
      raise exception 'marketing: usage rights are not confirmed for this asset' using errcode = '23514';
    end if;
    if new.contains_patient and coalesce(btrim(new.patient_consent_ref), '') = '' then
      raise exception 'marketing: a patient image needs a consent reference before approval' using errcode = '23514';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists mkt_guard_asset on public.mkt_assets;
create trigger mkt_guard_asset before insert or update on public.mkt_assets for each row execute function app.mkt_guard_asset();

-- An ad that is said to be delivering has a first day of delivery.
create or replace function app.mkt_ad_delivery_dates()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.delivery_status = 'delivering' then
    new.first_delivery_on := coalesce(new.first_delivery_on, current_date);
    new.last_delivery_on := greatest(coalesce(new.last_delivery_on, current_date), new.first_delivery_on);
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists mkt_ad_delivery_dates on public.mkt_ads;
create trigger mkt_ad_delivery_dates before insert or update on public.mkt_ads for each row execute function app.mkt_ad_delivery_dates();

-- --------------------------------------------- the only bridge to the CRM
-- Marketing staff need to know which organisations exist to link a client to
-- one, without being given the organisation rows and everything RLS hangs on
-- them. Names only.
create or replace function public.mkt_organizations()
returns table (id uuid, slug text, name text, currency text, status text)
language sql
stable
security definer
set search_path = public
as $$
  select o.id, o.slug, o.name, o.currency, o.status
  from public.organizations o
  where app.is_mkt_staff()
  order by o.name;
$$;

-- What became of the enquiries that arrived in a period, as counts. This is a
-- LEAD-COHORT view: every figure is about leads created in the window, however
-- much later their outcome was recorded. Grouped by the campaign and ad
-- identifiers the landing page reported; a lead with neither is in the row
-- where both are null and is never assigned to a campaign by guesswork.
--
-- "Reached" is read from the status history, so a lead that was qualified and
-- later lost still counts as having been qualified.
create or replace function public.mkt_funnel(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (
  campaign_ref text, ad_ref text,
  leads bigint, contacted bigint, qualified bigint, booked bigint, attended bigint, won bigint, lost bigint,
  sales_count bigint, sales_minor bigint, currency text)
language sql
stable
security definer
set search_path = public
as $$
  with cohort as (
    select l.id, l.campaign_id as campaign_ref, l.ad_id as ad_ref, l.status
    from public.leads l
    where app.is_mkt_staff()
      and l.organization_id = p_org
      and l.created_at >= p_from and l.created_at < p_to
      and not l.is_test
  ),
  reached as (
    select h.lead_id,
      bool_or(h.to_status in ('contacted', 'qualified', 'booked', 'attended', 'won')) as contacted,
      bool_or(h.to_status in ('qualified', 'booked', 'attended', 'won')) as qualified,
      bool_or(h.to_status in ('booked', 'attended', 'won')) as booked,
      bool_or(h.to_status in ('attended', 'won')) as attended,
      bool_or(h.to_status = 'won') as won
    from public.lead_status_history h
    join cohort c on c.id = h.lead_id
    group by h.lead_id
  ),
  money as (
    select s.lead_id, count(*) as n, sum(s.amount_minor) as minor, min(s.currency) as currency
    from public.sales s
    join cohort c on c.id = s.lead_id
    group by s.lead_id
  )
  select c.campaign_ref, c.ad_ref,
    count(*),
    count(*) filter (where r.contacted),
    count(*) filter (where r.qualified),
    count(*) filter (where r.booked),
    count(*) filter (where r.attended),
    count(*) filter (where r.won),
    count(*) filter (where c.status = 'lost'),
    coalesce(sum(m.n), 0)::bigint,
    coalesce(sum(m.minor), 0)::bigint,
    min(m.currency)
  from cohort c
  left join reached r on r.lead_id = c.id
  left join money m on m.lead_id = c.id
  group by c.campaign_ref, c.ad_ref;
$$;

-- Who can be given a task or named as an owner: marketing staff and platform
-- admins, as a name. `profiles` is readable only by its owner, so without this
-- a director could not see a colleague to assign to. The e-mail address never
-- leaves: with no name on file, the part before the @ stands in for one.
create or replace function public.mkt_people()
returns table (id uuid, name text)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, coalesce(nullif(btrim(p.full_name), ''), nullif(split_part(coalesce(p.email, ''), '@', 1), ''), 'Unnamed')
  from public.profiles p
  where app.is_mkt_staff()
    and (p.is_platform_admin or exists (select 1 from public.mkt_staff s where s.user_id = p.id and s.active))
  order by 2;
$$;
revoke all on function public.mkt_people() from public, anon;
grant execute on function public.mkt_people() to authenticated;

revoke all on function public.mkt_organizations() from public, anon;
revoke all on function public.mkt_funnel(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.mkt_organizations() to authenticated, service_role;
grant execute on function public.mkt_funnel(uuid, timestamptz, timestamptz) to authenticated, service_role;

-- ------------------------------------------------------------------ search
-- One query across everything a member of staff may read. security invoker, so
-- row level security on each table decides what comes back.
create or replace function public.mkt_search(q text)
returns table (kind text, id uuid, title text, subtitle text, ref text)
language sql
stable
set search_path = public
as $$
  -- Wildcards are escaped, not removed: our own names are full of underscores
  -- (CA_SNAP_INV_A04_...), and "%%" must find a literal "%%", not every row.
  with needle as (select '%' || replace(replace(replace(btrim(q), '\', '\\'), '%', '\%'), '_', '\_') || '%' as p where length(btrim(q)) >= 2)
  select * from (
    select 'client', c.id, c.name, c.code, c.code from public.mkt_clients c, needle n where c.name ilike n.p or c.code ilike n.p
    union all
    select 'treatment', t.id, t.name, t.code, t.code from public.mkt_treatments t, needle n where t.name ilike n.p or t.code ilike n.p or t.name_bg ilike n.p
    union all
    select 'angle', a.id, a.title, a.code, a.code from public.mkt_angles a, needle n where a.title ilike n.p or a.code ilike n.p or a.motivation ilike n.p or a.example_hook ilike n.p
    union all
    select 'concept', c.id, c.title, c.code, c.code from public.mkt_concepts c, needle n where c.title ilike n.p or c.code ilike n.p or c.idea ilike n.p or c.headline ilike n.p
    union all
    select 'hook', h.id, h.text, c.code || '-' || h.short_code, c.code from public.mkt_hooks h join public.mkt_concepts c on c.id = h.concept_id, needle n where h.text ilike n.p
    union all
    select 'knowledge', k.id, k.title, k.category, k.code from public.mkt_knowledge k, needle n where k.title ilike n.p or k.body ilike n.p or k.code ilike n.p
    union all
    select 'brief', b.id, b.title, b.code, b.id::text from public.mkt_briefs b, needle n where b.title ilike n.p or b.code ilike n.p
    union all
    select 'asset', a.id, a.title, coalesce(a.code, a.kind), a.id::text from public.mkt_assets a, needle n where a.title ilike n.p or a.code ilike n.p or exists (select 1 from unnest(a.tags) x where x ilike n.p)
    union all
    select 'campaign', c.id, c.name, c.status, c.id::text from public.mkt_campaigns c, needle n where c.name ilike n.p or c.external_id ilike n.p
    union all
    select 'ad', a.id, a.name, coalesce(a.external_id, a.publication_status), a.campaign_id::text from public.mkt_ads a, needle n where a.name ilike n.p or a.external_id ilike n.p
    union all
    select 'experiment', e.id, e.title, e.status, e.id::text from public.mkt_experiments e, needle n where e.title ilike n.p or e.hypothesis ilike n.p
    union all
    select 'research', r.id, coalesce(r.advertiser, r.headline, 'Research note'), coalesce(r.country, r.kind), r.id::text from public.mkt_research r, needle n where r.advertiser ilike n.p or r.copy ilike n.p or r.headline ilike n.p or r.notes ilike n.p
    union all
    select 'task', t.id, t.title, t.status, t.id::text from public.mkt_tasks t, needle n where t.title ilike n.p
    union all
    select 'report', r.id, r.title, r.status, r.id::text from public.mkt_reports r, needle n where r.title ilike n.p
    union all
    select 'learning', l.id, l.title, l.status, l.id::text from public.mkt_learnings l, needle n where l.title ilike n.p or l.outcome ilike n.p
  ) found
  limit 80;
$$;
revoke all on function public.mkt_search(text) from public, anon;
grant execute on function public.mkt_search(text) to authenticated;

-- ----------------------------------------------------------------- storage
-- A private bucket for creative files. Guarded, because the test database has
-- no storage schema. Files are reached through signed URLs only.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('marketing-assets', 'marketing-assets', false)
    on conflict (id) do nothing;

    execute 'drop policy if exists "marketing assets read by staff" on storage.objects';
    execute 'create policy "marketing assets read by staff" on storage.objects for select to authenticated using (bucket_id = ''marketing-assets'' and app.is_mkt_staff())';
    execute 'drop policy if exists "marketing assets added by writers" on storage.objects';
    execute 'create policy "marketing assets added by writers" on storage.objects for insert to authenticated with check (bucket_id = ''marketing-assets'' and app.mkt_can(''write''))';
    execute 'drop policy if exists "marketing assets removed by writers" on storage.objects';
    execute 'create policy "marketing assets removed by writers" on storage.objects for delete to authenticated using (bucket_id = ''marketing-assets'' and app.mkt_can(''write''))';
  end if;
end $$;

-- The switches for the fixed automations. Rows only; the rules are code.
insert into public.mkt_automations (code, title, description) values
  ('experiment_review_due', 'Experiment reaches its review date', 'Creates one evaluation task for the experiment''s owner.'),
  ('asset_awaiting_review', 'A creative is sent for review', 'Creates one review task.'),
  ('campaign_review_due', 'Campaign reaches its review date', 'Creates one review task.'),
  ('playbook_update_available', 'A newer playbook version is published', 'Creates one task per client still on the older version.'),
  ('report_period_ended', 'A month ends', 'Creates one "draft the report" task per active client. It does not send anything.'),
  ('sync_failed', 'A connector run fails', 'Notifies marketing admins.'),
  ('weekly_rhythm', 'Weekly operating rhythm', 'Creates the week''s rhythm tasks on Monday.'),
  ('refresh_opportunities', 'Refresh opportunities', 'Recomputes the opportunity list from current records.')
on conflict (code) do nothing;

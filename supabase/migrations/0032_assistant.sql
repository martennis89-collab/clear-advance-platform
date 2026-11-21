-- 0032_assistant.sql - the text chat assistant (unlocked 2026-11-19 by Martin,
-- pilot scope: one clinic, one service, internal testing only).
--
-- A second way into the SAME lead pipeline. A visitor talks to an assistant on a
-- client's landing page; if they ask for a consultation, the enquiry is written
-- by lib/leads/create.ts exactly as a questionnaire's is. Nothing here stores a
-- lead, and nothing here is a second CRM.
--
-- What this migration does own:
--
--   assistants              one per (organisation, service). Off by default.
--   assistant_knowledge     what an assistant may say. Draft until a person
--                           approves it; a draft is never served to the public.
--   assistant_sessions      one per conversation. Holds counters and a handful
--                           of enumerated signals. NO MESSAGE TEXT is stored
--                           anywhere in this schema - the transcript lives in
--                           the visitor's browser and is discarded with the tab.
--   assistant_usage_daily   per-assistant daily counters. This is the spend
--                           ceiling, enforced here rather than in the route,
--                           because a ceiling an application `if` enforces is a
--                           ceiling two warm lambdas can both walk through.
--
-- Written to be re-runnable for the same reason 0029 and 0031 are.

-- ------------------------------------------------------------- assistants
create table if not exists public.assistants (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references public.organizations (id) on delete cascade,
  -- The treatment this assistant talks about. One knowledge base per service.
  service                  text not null check (service ~ '^[a-z0-9_-]{1,40}$'),
  -- Printed in the page's HTML. It says WHICH assistant, it authorises nothing:
  -- every protection below assumes an attacker already has it.
  public_id                text not null unique check (public_id ~ '^ca_as_[A-Za-z0-9_-]{16,64}$'),
  enabled                  boolean not null default false,
  -- Exact origins (scheme + host) allowed to open a public session.
  allowed_origins          text[] not null default '{}',
  locale                   text not null default 'bg' check (locale in ('bg', 'en')),
  -- Greeting, suggested questions, brand colours, form fields, notice text.
  -- Presentation only; nothing in here is a fact the model may state.
  config                   jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  -- Null means "the platform default" (ASSISTANT_OPENAI_MODEL).
  model                    text,
  max_sessions_per_day     integer not null default 150 check (max_sessions_per_day between 0 and 100000),
  max_messages_per_session integer not null default 24 check (max_messages_per_session between 1 and 200),
  max_tokens_per_day       integer not null default 400000 check (max_tokens_per_day between 0 and 100000000),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (organization_id, service),
  unique (id, organization_id)
);

comment on column public.assistants.public_id is
  'Publishable identifier. Selects the assistant; grants nothing on its own.';

-- ----------------------------------------------------- assistant_knowledge
create table if not exists public.assistant_knowledge (
  id              uuid primary key default gen_random_uuid(),
  -- Null = the shared clinical layer for a service (how aligners work), which
  -- belongs to no client. Anything a clinic says about ITSELF carries its id.
  organization_id uuid references public.organizations (id) on delete cascade,
  service         text not null check (service ~ '^[a-z0-9_-]{1,40}$'),
  locale          text not null default 'bg' check (locale in ('bg', 'en')),
  slug            text not null check (slug ~ '^[a-z0-9-]{1,80}$'),
  category        text not null,
  -- clinical   = general treatment education
  -- clinic     = who/where/how at this clinic
  -- commercial = prices, payment, offers
  kind            text not null check (kind in ('clinical', 'clinic', 'commercial')),
  title           text not null check (char_length(title) between 1 and 200),
  body            text not null check (char_length(body) between 1 and 4000),
  status          text not null default 'draft' check (status in ('draft', 'approved', 'archived')),
  version         integer not null default 1,
  source          text,
  approved_by     text,
  approved_at     timestamptz,
  reviewed_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  -- A price or an address can never sit in the shared layer, where every
  -- client's assistant would read it as its own.
  constraint assistant_knowledge_shared_is_clinical
    check (organization_id is not null or kind = 'clinical'),
  -- Approved means a named person approved it, at a time.
  constraint assistant_knowledge_approval_recorded
    check (status <> 'approved' or (approved_by is not null and approved_at is not null))
);

create unique index if not exists assistant_knowledge_tenant_key
  on public.assistant_knowledge (organization_id, service, locale, slug)
  where organization_id is not null;
create unique index if not exists assistant_knowledge_shared_key
  on public.assistant_knowledge (service, locale, slug)
  where organization_id is null;

-- ------------------------------------------------------ assistant_sessions
create table if not exists public.assistant_sessions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  assistant_id    uuid not null,
  -- preview = opened by a signed-in platform operator to test unpublished
  -- content. A preview session can read drafts; a public one never can.
  mode            text not null default 'public' check (mode in ('public', 'preview')),
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  expires_at      timestamptz not null,
  message_count   integer not null default 0,
  tokens_in       integer not null default 0,
  tokens_out      integer not null default 0,
  -- Enumerated values only (lib/assistant/signals.ts). Never free text: what a
  -- visitor typed about their health does not get a column.
  signals         jsonb not null default '{}'::jsonb check (jsonb_typeof(signals) = 'object'),
  cta_shown       boolean not null default false,
  knowledge_gaps  integer not null default 0,
  -- Which notice the visitor accepted before the first message was sent.
  notice_version  text,
  lead_id         uuid references public.leads (id) on delete set null,
  constraint assistant_sessions_assistant_organization_fkey
    foreign key (assistant_id, organization_id)
    references public.assistants (id, organization_id)
    on delete cascade
);

create index if not exists assistant_sessions_assistant_idx
  on public.assistant_sessions (assistant_id, created_at desc);
create index if not exists assistant_sessions_created_idx
  on public.assistant_sessions (created_at);

-- --------------------------------------------------- assistant_usage_daily
create table if not exists public.assistant_usage_daily (
  assistant_id    uuid not null,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  day             date not null,
  sessions        integer not null default 0,
  messages        integer not null default 0,
  tokens_in       bigint not null default 0,
  tokens_out      bigint not null default 0,
  leads           integer not null default 0,
  knowledge_gaps  integer not null default 0,
  primary key (assistant_id, day),
  constraint assistant_usage_assistant_organization_fkey
    foreign key (assistant_id, organization_id)
    references public.assistants (id, organization_id)
    on delete cascade
);

-- -------------------------------------------------------------------- RLS
alter table public.assistants            enable row level security;
alter table public.assistant_knowledge   enable row level security;
alter table public.assistant_sessions    enable row level security;
alter table public.assistant_usage_daily enable row level security;

-- A clinic may see that it has an assistant and what it is allowed to say.
drop policy if exists "assistants readable by org members and platform admins" on public.assistants;
create policy "assistants readable by org members and platform admins"
  on public.assistants for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Own rows, plus the shared clinical layer. Never another clinic's.
drop policy if exists "assistant knowledge readable by owners and platform admins" on public.assistant_knowledge;
create policy "assistant knowledge readable by owners and platform admins"
  on public.assistant_knowledge for select to authenticated
  using (
    app.is_platform_admin()
    or organization_id is null
    or app.is_org_member(organization_id)
  );

-- Sessions and usage are operational data for the platform operator.
drop policy if exists "assistant sessions readable by platform admins" on public.assistant_sessions;
create policy "assistant sessions readable by platform admins"
  on public.assistant_sessions for select to authenticated
  using (app.is_platform_admin());

drop policy if exists "assistant usage readable by platform admins" on public.assistant_usage_daily;
create policy "assistant usage readable by platform admins"
  on public.assistant_usage_daily for select to authenticated
  using (app.is_platform_admin());

-- No insert/update/delete policy on any of the four: every write goes through
-- the service role (the assistant routes and scripts/). In particular nobody
-- approves knowledge from a browser session in this pilot.
grant select on table public.assistants            to authenticated;
grant select on table public.assistant_knowledge   to authenticated;
grant select on table public.assistant_sessions    to authenticated;
grant select on table public.assistant_usage_daily to authenticated;

-- ------------------------------------------------------- knowledge readers
-- Two functions, not one function with a flag. The public path calls the first
-- and physically cannot ask for drafts; a wrong boolean in application code is
-- not something that should be able to publish an unreviewed clinical answer.
create or replace function public.assistant_knowledge_published(
  p_organization uuid,
  p_service text,
  p_locale text
)
returns setof public.assistant_knowledge
language sql
stable
security definer
set search_path = public
as $$
  select k.*
  from public.assistant_knowledge k
  where k.service = p_service
    and k.locale = p_locale
    and k.status = 'approved'
    and (k.organization_id = p_organization or k.organization_id is null)
  order by k.kind, k.category, k.slug;
$$;

create or replace function public.assistant_knowledge_preview(
  p_organization uuid,
  p_service text,
  p_locale text
)
returns setof public.assistant_knowledge
language sql
stable
security definer
set search_path = public
as $$
  select k.*
  from public.assistant_knowledge k
  where k.service = p_service
    and k.locale = p_locale
    and k.status in ('approved', 'draft')
    and (k.organization_id = p_organization or k.organization_id is null)
  order by k.kind, k.category, k.slug;
$$;

-- ------------------------------------------------------------ session open
-- Atomic: the daily session ceiling is checked and spent under one row lock.
create or replace function public.assistant_open_session(
  p_assistant uuid,
  p_mode text,
  p_ttl_minutes integer,
  p_notice text
)
returns table (o_session uuid, o_organization uuid, o_refused text)
language plpgsql
security definer
set search_path = public
as $$
declare
  a public.assistants%rowtype;
  today date := (now() at time zone 'utc')::date;
  used integer;
  sid uuid;
begin
  select * into a from public.assistants where id = p_assistant for update;
  if not found then
    return query select null::uuid, null::uuid, 'not_found'::text;
    return;
  end if;
  if p_mode not in ('public', 'preview') then
    return query select null::uuid, null::uuid, 'invalid_mode'::text;
    return;
  end if;
  -- A preview is how an operator tests an assistant BEFORE enabling it.
  if p_mode = 'public' and not a.enabled then
    return query select null::uuid, null::uuid, 'disabled'::text;
    return;
  end if;

  insert into public.assistant_usage_daily (assistant_id, organization_id, day)
  values (a.id, a.organization_id, today)
  on conflict (assistant_id, day) do nothing;

  select u.sessions into used
  from public.assistant_usage_daily u
  where u.assistant_id = a.id and u.day = today
  for update;

  if used >= a.max_sessions_per_day then
    return query select null::uuid, null::uuid, 'session_budget'::text;
    return;
  end if;

  insert into public.assistant_sessions (organization_id, assistant_id, mode, expires_at, notice_version)
  values (
    a.organization_id, a.id, p_mode,
    now() + make_interval(mins => greatest(5, least(coalesce(p_ttl_minutes, 60), 240))),
    left(p_notice, 40)
  )
  returning id into sid;

  update public.assistant_usage_daily u
  set sessions = u.sessions + 1
  where u.assistant_id = a.id and u.day = today;

  return query select sid, a.organization_id, null::text;
end;
$$;

-- ------------------------------------------------------------- turn claim
-- Called BEFORE the model is. Spends one message from the session's allowance
-- and refuses once the session or the day is exhausted, so a refused turn
-- costs nothing.
create or replace function public.assistant_claim_turn(p_session uuid)
returns table (o_ok boolean, o_refused text)
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.assistant_sessions%rowtype;
  a public.assistants%rowtype;
  today date := (now() at time zone 'utc')::date;
  spent bigint;
begin
  select * into s from public.assistant_sessions where id = p_session for update;
  if not found then
    return query select false, 'not_found'::text;
    return;
  end if;
  if s.expires_at <= now() then
    return query select false, 'expired'::text;
    return;
  end if;

  select * into a from public.assistants where id = s.assistant_id;
  -- Switching an assistant off stops conversations already under way.
  if s.mode = 'public' and not a.enabled then
    return query select false, 'disabled'::text;
    return;
  end if;
  if s.message_count >= a.max_messages_per_session then
    return query select false, 'message_budget'::text;
    return;
  end if;

  insert into public.assistant_usage_daily (assistant_id, organization_id, day)
  values (a.id, a.organization_id, today)
  on conflict (assistant_id, day) do nothing;

  select u.tokens_in + u.tokens_out into spent
  from public.assistant_usage_daily u
  where u.assistant_id = a.id and u.day = today
  for update;

  if spent >= a.max_tokens_per_day then
    return query select false, 'token_budget'::text;
    return;
  end if;

  update public.assistant_sessions
  set message_count = message_count + 1, last_seen_at = now()
  where id = s.id;

  update public.assistant_usage_daily u
  set messages = u.messages + 1
  where u.assistant_id = a.id and u.day = today;

  return query select true, null::text;
end;
$$;

-- ------------------------------------------------------------ turn record
create or replace function public.assistant_record_turn(
  p_session uuid,
  p_tokens_in integer,
  p_tokens_out integer,
  p_signals jsonb,
  p_gap boolean,
  p_cta boolean
)
returns table (o_ok boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.assistant_sessions%rowtype;
  today date := (now() at time zone 'utc')::date;
begin
  select * into s from public.assistant_sessions where id = p_session for update;
  if not found then
    return query select false;
    return;
  end if;

  update public.assistant_sessions
  set tokens_in = tokens_in + greatest(coalesce(p_tokens_in, 0), 0),
      tokens_out = tokens_out + greatest(coalesce(p_tokens_out, 0), 0),
      signals = case when jsonb_typeof(p_signals) = 'object' then p_signals else signals end,
      knowledge_gaps = knowledge_gaps + case when p_gap then 1 else 0 end,
      cta_shown = cta_shown or coalesce(p_cta, false)
  where id = s.id;

  insert into public.assistant_usage_daily (assistant_id, organization_id, day)
  values (s.assistant_id, s.organization_id, today)
  on conflict (assistant_id, day) do nothing;

  update public.assistant_usage_daily u
  set tokens_in = u.tokens_in + greatest(coalesce(p_tokens_in, 0), 0),
      tokens_out = u.tokens_out + greatest(coalesce(p_tokens_out, 0), 0),
      knowledge_gaps = u.knowledge_gaps + case when p_gap then 1 else 0 end
  where u.assistant_id = s.assistant_id and u.day = today;

  return query select true;
end;
$$;

-- ----------------------------------------------------------- lead handover
-- Remembers which lead a conversation became, once. The lead itself was written
-- by the shared lead service; this is only the pointer back.
create or replace function public.assistant_attach_lead(p_session uuid, p_lead uuid)
returns table (o_attached boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.assistant_sessions%rowtype;
  today date := (now() at time zone 'utc')::date;
begin
  select * into s from public.assistant_sessions where id = p_session for update;
  if not found or s.lead_id is not null then
    return query select false;
    return;
  end if;
  -- The lead must belong to the session's own organisation.
  if not exists (
    select 1 from public.leads l where l.id = p_lead and l.organization_id = s.organization_id
  ) then
    return query select false;
    return;
  end if;

  update public.assistant_sessions set lead_id = p_lead where id = s.id;

  insert into public.assistant_usage_daily (assistant_id, organization_id, day)
  values (s.assistant_id, s.organization_id, today)
  on conflict (assistant_id, day) do nothing;
  update public.assistant_usage_daily u
  set leads = u.leads + 1
  where u.assistant_id = s.assistant_id and u.day = today;

  return query select true;
end;
$$;

-- --------------------------------------------------------------- retention
-- Sessions hold no transcript, but they are still a record that somebody
-- talked to a clinic about treatment. Thirty days is enough to debug a
-- complaint and short enough not to become an archive.
create or replace function public.purge_expired_assistant_sessions(
  p_cutoff timestamptz default (now() - interval '30 days')
)
returns table (o_purged bigint)
language sql
security definer
set search_path = public
as $$
  with purged as (
    delete from public.assistant_sessions where created_at < p_cutoff returning 1
  )
  select count(*) from purged;
$$;

revoke execute on function public.assistant_knowledge_published(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.assistant_knowledge_preview(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.assistant_open_session(uuid, text, integer, text) from public, anon, authenticated;
revoke execute on function public.assistant_claim_turn(uuid) from public, anon, authenticated;
revoke execute on function public.assistant_record_turn(uuid, integer, integer, jsonb, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.assistant_attach_lead(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.purge_expired_assistant_sessions(timestamptz) from public, anon, authenticated;

grant execute on function public.assistant_knowledge_published(uuid, text, text) to service_role;
grant execute on function public.assistant_knowledge_preview(uuid, text, text) to service_role;
grant execute on function public.assistant_open_session(uuid, text, integer, text) to service_role;
grant execute on function public.assistant_claim_turn(uuid) to service_role;
grant execute on function public.assistant_record_turn(uuid, integer, integer, jsonb, boolean, boolean) to service_role;
grant execute on function public.assistant_attach_lead(uuid, uuid) to service_role;
grant execute on function public.purge_expired_assistant_sessions(timestamptz) to service_role;

comment on column public.leads.source is
  'Where the enquiry was made: landing_page (form/questionnaire) or chatbot (assistant). Not attribution - utm_* records what brought the visitor.';

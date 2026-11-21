-- 0035_followup_messaging.sql - patient follow-up: wording, sequences, the outbox.
--
-- 0034 records what happened to a lead. This migration holds what may be said
-- about it and when: a clinic's own copies of the message templates, versioned;
-- sequences of steps; who is in which sequence; the outbox a worker drains; and
-- the exact words of anything that was sent.
--
-- What to hold on to when reading it:
--
-- A published version is never edited. The first change after publishing is a
-- new draft; a sent message stores its own subject and body for ever. A trigger
-- enforces this, not a convention.
--
-- Publishing wording and switching a sequence on belong to an owner (or a
-- platform admin). A receptionist can draft. Also a trigger.
--
-- Every row arrives switched off: templates as drafts, sequences as drafts. The
-- outbox is claimed only by the service role, and whether a claimed step is
-- actually sent is decided again at that moment in lib/followups/sequences.ts.
--
-- Re-runnable, as 0034.

-- ------------------------------------------------------ templates
create table if not exists public.followup_templates (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  key                  text not null check (key ~ '^[a-z0-9_]{2,60}$'),
  name                 text not null check (char_length(btrim(name)) between 1 and 120),
  purpose              text not null check (purpose in ('service', 'follow_up', 'marketing')),
  channel              text not null default 'email' check (channel = 'email'),
  locale               text not null default 'bg' check (locale in ('bg', 'en')),
  -- Which entry of the master library (lib/followups/templates.ts) this copy
  -- started from, and at which master version. The master itself is code.
  master_key           text,
  master_version       integer,
  status               text not null default 'active' check (status in ('active', 'disabled')),
  published_version_id uuid,
  created_by           uuid default auth.uid() references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint followup_templates_key unique (organization_id, key, locale),
  constraint followup_templates_id_organization_key unique (id, organization_id)
);

create table if not exists public.followup_template_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  template_id     uuid not null,
  number          integer not null check (number >= 1),
  subject         text not null check (char_length(subject) <= 200),
  preview         text not null default '' check (char_length(preview) <= 200),
  body            text not null check (char_length(body) <= 6000),
  status          text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  author_user_id  uuid default auth.uid() references auth.users (id) on delete set null,
  approved_by     uuid references auth.users (id) on delete set null,
  published_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint followup_template_versions_number_key unique (template_id, number),
  constraint followup_template_versions_id_organization_key unique (id, organization_id),
  constraint followup_template_versions_template_fkey
    foreign key (template_id, organization_id)
    references public.followup_templates (id, organization_id)
    on delete cascade
);

-- The published version must be one of this template's own organisation.
alter table public.followup_templates
  drop constraint if exists followup_templates_published_version_fkey;
alter table public.followup_templates
  add constraint followup_templates_published_version_fkey
  foreign key (published_version_id, organization_id)
  references public.followup_template_versions (id, organization_id);

-- Who may do what to wording, said once for templates and sequences alike.
-- Server code with no user is trusted, as in 0034.
create or replace function app.guard_followup_publication()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  owner_only boolean := false;
begin
  if tg_table_name in ('followup_template_versions', 'followup_sequence_versions') then
    if tg_op = 'UPDATE' and old.status <> 'draft' then
      -- Published wording is history. The only thing that may still happen to
      -- it is being retired when a newer version is published.
      if new.status = 'retired' and to_jsonb(new) - 'status' - 'updated_at' = to_jsonb(old) - 'status' - 'updated_at' then
        return new;
      end if;
      raise exception 'a published version cannot be changed; start a new draft'
        using errcode = '42501';
    end if;
    owner_only := new.status <> 'draft';
  elsif tg_table_name = 'followup_templates' then
    owner_only := (tg_op = 'INSERT' and (new.published_version_id is not null or new.status <> 'active'))
      or (tg_op = 'UPDATE' and (new.published_version_id is distinct from old.published_version_id
                                or new.status is distinct from old.status));
  elsif tg_table_name = 'followup_sequences' then
    owner_only := (tg_op = 'INSERT' and (new.live_version_id is not null or new.status <> 'draft'))
      or (tg_op = 'UPDATE' and (new.live_version_id is distinct from old.live_version_id
                                or new.status is distinct from old.status));
  end if;

  if owner_only and auth.uid() is not null and not app.is_org_admin(new.organization_id) then
    raise exception 'only an owner publishes wording or switches a sequence on'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists followup_templates_guard on public.followup_templates;
create trigger followup_templates_guard
  before insert or update on public.followup_templates
  for each row execute function app.guard_followup_publication();

drop trigger if exists followup_template_versions_guard on public.followup_template_versions;
create trigger followup_template_versions_guard
  before insert or update on public.followup_template_versions
  for each row execute function app.guard_followup_publication();

-- ------------------------------------------------------ sequences
create table if not exists public.followup_sequences (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z0-9_]{2,60}$'),
  name            text not null check (char_length(btrim(name)) between 1 and 120),
  purpose         text not null check (purpose in ('service', 'follow_up', 'marketing')),
  trigger         text not null check (trigger in (
                    'new_enquiry', 'consultation_booked', 'consultation_no_show',
                    'decision_pending', 'treatment_accepted', 'callback_date', 'marketing_opt_in')),
  status          text not null default 'draft' check (status in ('draft', 'live', 'paused')),
  live_version_id uuid,
  master_key      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint followup_sequences_key unique (organization_id, key),
  constraint followup_sequences_id_organization_key unique (id, organization_id)
);

create table if not exists public.followup_sequence_versions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  sequence_id     uuid not null,
  number          integer not null check (number >= 1),
  -- { "steps": [...], "reasons": [...] } as validated by cleanSteps(). Data, not code.
  steps           jsonb not null,
  -- The stages that end the journey.
  exits           jsonb not null default '[]'::jsonb,
  status          text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  author_user_id  uuid default auth.uid() references auth.users (id) on delete set null,
  approved_by     uuid references auth.users (id) on delete set null,
  published_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint followup_sequence_versions_number_key unique (sequence_id, number),
  constraint followup_sequence_versions_id_organization_key unique (id, organization_id),
  constraint followup_sequence_versions_sequence_fkey
    foreign key (sequence_id, organization_id)
    references public.followup_sequences (id, organization_id)
    on delete cascade
);

alter table public.followup_sequences
  drop constraint if exists followup_sequences_live_version_fkey;
alter table public.followup_sequences
  add constraint followup_sequences_live_version_fkey
  foreign key (live_version_id, organization_id)
  references public.followup_sequence_versions (id, organization_id);

drop trigger if exists followup_sequences_guard on public.followup_sequences;
create trigger followup_sequences_guard
  before insert or update on public.followup_sequences
  for each row execute function app.guard_followup_publication();

drop trigger if exists followup_sequence_versions_guard on public.followup_sequence_versions;
create trigger followup_sequence_versions_guard
  before insert or update on public.followup_sequence_versions
  for each row execute function app.guard_followup_publication();

-- ------------------------------------------------------ enrolments
create table if not exists public.followup_enrolments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  sequence_id     uuid not null,
  -- Pinned: a lead finishes the version of the sequence it started.
  version_id      uuid not null,
  status          text not null default 'active' check (status in ('active', 'paused', 'stopped', 'completed')),
  stop_reason     text,
  -- What caused the enrolment. The same cause again enrols nobody twice.
  entry_key       text not null,
  anchor_at       timestamptz not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint followup_enrolments_entry_key unique (organization_id, entry_key),
  constraint followup_enrolments_id_organization_key unique (id, organization_id),
  constraint followup_enrolments_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade,
  constraint followup_enrolments_sequence_fkey
    foreign key (sequence_id, organization_id)
    references public.followup_sequences (id, organization_id)
    on delete cascade,
  constraint followup_enrolments_version_fkey
    foreign key (version_id, organization_id)
    references public.followup_sequence_versions (id, organization_id)
    on delete cascade
);

create index if not exists followup_enrolments_lead_idx on public.followup_enrolments (lead_id, status);

-- ------------------------------------------------------ the outbox
create table if not exists public.followup_actions (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  enrolment_id        uuid not null,
  lead_id             uuid not null,
  step_index          integer not null check (step_index >= 0),
  kind                text not null check (kind in ('send', 'task')),
  -- Pinned when the step is scheduled, so editing a template never changes
  -- what an already-enrolled patient receives.
  template_version_id uuid,
  due_at              timestamptz not null,
  status              text not null default 'scheduled' check (status in (
                        'scheduled', 'claimed', 'sent', 'done', 'skipped', 'cancelled', 'failed')),
  attempts            integer not null default 0,
  -- One per enrolment and step: unique here, in followup_messages and at the provider.
  idem_key            text not null,
  -- A code from lib/followups/sequences.ts, never prose and never patient data.
  skip_reason         text,
  claimed_at          timestamptz,
  done_at             timestamptz,
  created_at          timestamptz not null default now(),
  constraint followup_actions_idem_key unique (organization_id, idem_key),
  constraint followup_actions_id_organization_key unique (id, organization_id),
  constraint followup_actions_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade,
  constraint followup_actions_enrolment_fkey
    foreign key (enrolment_id, organization_id)
    references public.followup_enrolments (id, organization_id)
    on delete cascade,
  constraint followup_actions_template_version_fkey
    foreign key (template_version_id, organization_id)
    references public.followup_template_versions (id, organization_id)
);

create index if not exists followup_actions_due_idx
  on public.followup_actions (status, due_at);
create index if not exists followup_actions_enrolment_idx
  on public.followup_actions (enrolment_id);

-- Claim what is due. Same shape as claim_event_deliveries (0013): skip locked,
-- so two workers never hold the same step. `p_now` is a parameter so a test can
-- hold the clock. A claim older than fifteen minutes belonged to a worker that
-- died mid-step and is taken again; the idempotency key is what makes that safe.
create or replace function public.claim_followup_actions(p_now timestamptz, batch_size integer)
returns setof public.followup_actions
language sql
security definer
set search_path = public
as $$
  with candidates as (
    select a.id
    from public.followup_actions a
    where (a.status = 'scheduled' and a.due_at <= p_now)
       or (a.status = 'claimed' and a.claimed_at < p_now - interval '15 minutes')
    order by a.due_at, a.created_at
    for update skip locked
    limit least(greatest(coalesce(batch_size, 50), 1), 200)
  )
  update public.followup_actions a
  set status = 'claimed', claimed_at = p_now
  from candidates c
  where a.id = c.id
  returning a.*;
$$;

revoke all on function public.claim_followup_actions(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.claim_followup_actions(timestamptz, integer) to service_role;

-- ------------------------------------------------------ messages
-- The exact words, the version they came from and who they went to. Written by
-- the worker (service role); a member of staff can only add a test addressed to
-- no lead. Goes with the lead on erasure, because it holds their address.
create table if not exists public.followup_messages (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  lead_id             uuid,
  action_id           uuid,
  channel             text not null default 'email' check (channel = 'email'),
  purpose             text not null check (purpose in ('service', 'follow_up', 'marketing')),
  template_version_id uuid,
  to_address          text not null,
  from_address        text not null,
  reply_to            text,
  subject             text not null,
  body_html           text not null,
  body_text           text not null,
  render_hash         text not null,
  provider            text not null,
  provider_id         text,
  state               text not null default 'queued' check (state in (
                        'queued', 'sent', 'delivered', 'bounced', 'complained', 'failed')),
  is_test             boolean not null default false,
  idem_key            text not null,
  sent_by             uuid references auth.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  constraint followup_messages_idem_key unique (organization_id, idem_key),
  constraint followup_messages_id_organization_key unique (id, organization_id),
  constraint followup_messages_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade,
  -- A message is either a test with no lead, or a real one with a lead.
  constraint followup_messages_test_has_no_lead check (is_test = (lead_id is null))
);

create index if not exists followup_messages_lead_idx on public.followup_messages (lead_id, created_at);
create index if not exists followup_messages_provider_idx on public.followup_messages (provider_id);

create table if not exists public.followup_message_events (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  message_id        uuid not null,
  kind              text not null check (kind in ('delivered', 'bounced', 'complained')),
  -- The provider's own id for the event: a webhook delivered twice counts once.
  provider_event_id text not null,
  created_at        timestamptz not null default now(),
  constraint followup_message_events_provider_key unique (provider_event_id),
  constraint followup_message_events_message_fkey
    foreign key (message_id, organization_id)
    references public.followup_messages (id, organization_id)
    on delete cascade
);

-- ------------------------------------------------------ replies
-- The fact that a patient answered, not what they wrote: replies go to the
-- clinic's own mailbox (organizations.patient_email_reply_to), and this
-- database does not hold a copy.
create table if not exists public.followup_inbound (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  channel         text not null default 'email' check (channel = 'email'),
  status          text not null default 'open' check (status in ('open', 'resolved')),
  source          text not null default 'staff' check (source in ('staff', 'webhook')),
  provider_id     text,
  recorded_by     uuid default auth.uid() references auth.users (id) on delete set null,
  received_at     timestamptz not null default now(),
  resolved_by     uuid references auth.users (id) on delete set null,
  resolved_at     timestamptz,
  constraint followup_inbound_provider_key unique (organization_id, provider_id),
  constraint followup_inbound_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists followup_inbound_lead_idx on public.followup_inbound (lead_id, status);

-- -------------------------------------------------------------------- RLS
alter table public.followup_templates         enable row level security;
alter table public.followup_template_versions enable row level security;
alter table public.followup_sequences         enable row level security;
alter table public.followup_sequence_versions enable row level security;
alter table public.followup_enrolments        enable row level security;
alter table public.followup_actions           enable row level security;
alter table public.followup_messages          enable row level security;
alter table public.followup_message_events    enable row level security;
alter table public.followup_inbound           enable row level security;

-- Nine tables, one reading rule: members of the organisation and platform
-- admins. Written out per table because a policy belongs to its table.
do $$
declare
  t text;
begin
  foreach t in array array[
    'followup_templates', 'followup_template_versions', 'followup_sequences',
    'followup_sequence_versions', 'followup_enrolments', 'followup_actions',
    'followup_messages', 'followup_message_events', 'followup_inbound'
  ] loop
    execute format('drop policy if exists "%s readable by org members and platform admins" on public.%I', t, t);
    execute format(
      'create policy "%s readable by org members and platform admins" on public.%I for select to authenticated using (app.is_org_member(organization_id) or app.is_platform_admin())',
      t, t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant all privileges on table public.%I to service_role', t);
  end loop;

  -- Operators write the working tables. What an operator may put in them is
  -- narrowed further by app.guard_followup_publication above.
  foreach t in array array[
    'followup_templates', 'followup_template_versions', 'followup_sequences',
    'followup_sequence_versions', 'followup_enrolments', 'followup_actions', 'followup_inbound'
  ] loop
    execute format('drop policy if exists "%s written by org operators" on public.%I', t, t);
    execute format(
      'create policy "%s written by org operators" on public.%I for insert to authenticated with check (app.can_manage_org(organization_id))',
      t, t);
    execute format('drop policy if exists "%s updated by org operators" on public.%I', t, t);
    execute format(
      'create policy "%s updated by org operators" on public.%I for update to authenticated using (app.can_manage_org(organization_id)) with check (app.can_manage_org(organization_id))',
      t, t);
    execute format('grant insert, update on table public.%I to authenticated', t);
  end loop;
end $$;

-- A member of staff may record one thing in followup_messages: a test, to no
-- lead, signed with their own id. Everything addressed to a patient is written
-- by the worker.
drop policy if exists "followup test messages recorded by org operators" on public.followup_messages;
create policy "followup test messages recorded by org operators"
  on public.followup_messages for insert to authenticated
  with check (
    app.can_manage_org(organization_id)
    and is_test
    and lead_id is null
    and action_id is null
    and sent_by = auth.uid()
  );

grant insert on table public.followup_messages to authenticated;

comment on table public.followup_messages is
  'Every follow-up e-mail, word for word, with the template version it was rendered from. Never sent to an ad platform.';
comment on table public.followup_actions is
  'The follow-up outbox. Claimed by the service role through claim_followup_actions; whether a claimed step is sent is decided again at that moment.';

-- 0034_followup_state.sql - patient follow-up: state, history, permissions, tasks.
--
-- The pipeline (0003) says where a lead is: new, booked, attended, won. It stops
-- at "attended", which is where a clinic's follow-up begins: was a treatment
-- proposed, is the patient still deciding and why, did they accept, did the
-- treatment actually start. This migration adds that, and only that.
--
-- Three rules shape every table below.
--
-- The pipeline stays the single source of what it already knows. Nothing here
-- adds a lead status, writes `leads` or `appointments`, or produces a
-- `tracking_events` row. Booked, attended, no-show, cancelled, won and lost are
-- read from where they already live; the follow-up row holds only what the
-- pipeline cannot say. `followup_lead_state` puts the two together.
--
-- Unknown is stored as unknown. A consultation whose time has passed with no
-- outcome recorded is `outcome_unconfirmed`, a question for the clinic. A
-- treatment with no start date is "start not confirmed", never "did not start".
--
-- Nothing in this migration can send anything. Every switch defaults to off:
-- the module per organisation, sending per organisation, and sending globally.
--
-- Written to be re-runnable (`if not exists`, `drop policy if exists`,
-- `create or replace`) for the same reason 0029 is.

-- ------------------------------------------------------ owner permission
-- Publishing wording that goes to patients, and switching a sequence on, are an
-- owner's decisions, not a receptionist's. Same shape as app.can_manage_org.
create or replace function app.is_org_admin(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_platform_admin() or exists (
    select 1
    from public.organization_members m
    where m.organization_id = org
      and m.user_id = auth.uid()
      and m.role in ('owner', 'admin')
  );
$$;

grant execute on function app.is_org_admin(uuid) to authenticated;

-- ------------------------------------------------------ global switch
-- One row, platform-wide, so it carries no organization_id: it is the database
-- half of the kill switch (the other half is the FOLLOWUP_SENDING environment
-- variable). Paused is the default; un-pausing is a deliberate act in /admin.
create table if not exists public.followup_global (
  id             boolean primary key default true check (id),
  sending_paused boolean not null default true,
  updated_by     uuid references auth.users (id) on delete set null,
  updated_at     timestamptz not null default now()
);

insert into public.followup_global (id) values (true) on conflict (id) do nothing;

alter table public.followup_global enable row level security;

drop policy if exists "followup global readable by signed-in users" on public.followup_global;
create policy "followup global readable by signed-in users"
  on public.followup_global for select to authenticated
  using (true);

drop policy if exists "followup global changed by platform admins" on public.followup_global;
create policy "followup global changed by platform admins"
  on public.followup_global for update to authenticated
  using (app.is_platform_admin())
  with check (app.is_platform_admin());

grant select, update on table public.followup_global to authenticated;

-- ------------------------------------------------------ per-client settings
create table if not exists public.followup_settings (
  organization_id   uuid primary key references public.organizations (id) on delete cascade,
  -- The module itself: the follow-up screens and the tracking of outcomes.
  enabled           boolean not null default false,
  -- Leads that arrived before this moment are tracked but never enrolled as "new".
  enabled_at        timestamptz,
  -- Whether anything may be handed to the mail provider for this client.
  sending_enabled   boolean not null default false,
  -- The clinic's own stop button. Stops sends; staff tasks continue.
  paused            boolean not null default false,
  -- Minutes after local midnight. Nothing is sent from quiet_from to quiet_to.
  quiet_from        integer not null default 1200 check (quiet_from between 0 and 1440),
  quiet_to          integer not null default 540 check (quiet_to between 0 and 1440),
  -- { "service": true, "follow_up": false, "marketing": false }: the kinds of
  -- message the clinic has said it has a basis to send. Absent means no.
  purposes_approved jsonb not null default '{}'::jsonb,
  sender_name       text check (sender_name is null or char_length(sender_name) <= 120),
  -- Clinic-approved https links ("booking", "website", "finance", "reschedule").
  links             jsonb not null default '{}'::jsonb,
  -- { "phone", "email", "address", "color", "footer" } shown in messages.
  brand             jsonb not null default '{}'::jsonb,
  updated_by        uuid references auth.users (id) on delete set null,
  updated_at        timestamptz not null default now()
);

alter table public.followup_settings enable row level security;

drop policy if exists "followup settings readable by org members and platform admins" on public.followup_settings;
create policy "followup settings readable by org members and platform admins"
  on public.followup_settings for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Created by an operator: a clinic cannot give itself the module.
drop policy if exists "followup settings created by platform admins" on public.followup_settings;
create policy "followup settings created by platform admins"
  on public.followup_settings for insert to authenticated
  with check (app.is_platform_admin());

drop policy if exists "followup settings updatable by org owners and platform admins" on public.followup_settings;
create policy "followup settings updatable by org owners and platform admins"
  on public.followup_settings for update to authenticated
  using (app.is_org_admin(organization_id))
  with check (app.is_org_admin(organization_id));

-- An owner may pause, set hours, approve purposes and edit contact details. The
-- two switches that decide whether the module exists and whether mail leaves
-- the building are the operator's. A policy cannot say "these columns only", so
-- a trigger does. Server code with no user (the service role) is trusted, as in
-- public.erase_lead.
create or replace function app.guard_followup_switches()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not app.is_platform_admin() then
    if new.enabled is distinct from old.enabled
       or new.sending_enabled is distinct from old.sending_enabled
       or new.enabled_at is distinct from old.enabled_at then
      raise exception 'only a platform admin switches follow-ups or sending on or off'
        using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists followup_settings_guard on public.followup_settings;
create trigger followup_settings_guard
  before update on public.followup_settings
  for each row execute function app.guard_followup_switches();

grant select, insert, update on table public.followup_settings to authenticated;

-- ------------------------------------------------------ follow-up state
create table if not exists public.lead_followups (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references public.organizations (id) on delete cascade,
  lead_id             uuid not null,
  -- What the clinic recorded after the consultation. Only meaningful while the
  -- pipeline says "attended"; the view ignores it otherwise.
  post_stage          text check (post_stage in ('treatment_proposed', 'decision_pending')),
  reason              text check (reason in (
                        'finance', 'time_to_decide', 'comparing', 'timing', 'questions',
                        'concerns', 'another_person', 'unknown', 'other')),
  callback_on         date,
  accepted_on         date,
  -- A confirmed start. Null means "not confirmed", never "did not start".
  started_on          date,
  -- Set when a consultation time passed and nobody recorded what happened.
  outcome_unconfirmed boolean not null default false,
  paused              boolean not null default false,
  do_not_contact      boolean not null default false,
  -- The patient wrote and is waiting for a person.
  awaiting_staff      boolean not null default false,
  service             text check (service is null or char_length(service) <= 80),
  owner_user_id       uuid references auth.users (id) on delete set null,
  -- The stage automation last reacted to. Differs from the view's stage exactly
  -- when something changed that has not been acted on yet.
  last_stage          text,
  -- And the appointment it last reacted to: a second appointment added without
  -- cancelling the first leaves the stage at "booked" but is still a change.
  last_appointment_id uuid,
  -- Optimistic lock: a save made from a stale screen is refused.
  version             integer not null default 1,
  -- The secret half of this lead's unsubscribe link.
  unsubscribe_token   uuid not null default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint lead_followups_lead_key unique (lead_id),
  constraint lead_followups_token_key unique (unsubscribe_token),
  constraint lead_followups_id_organization_key unique (id, organization_id),
  -- The same composite key appointments use (0004): the lead must belong to the
  -- organisation written on the row, and the row goes with the lead.
  constraint lead_followups_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists lead_followups_org_idx on public.lead_followups (organization_id);

alter table public.lead_followups enable row level security;

drop policy if exists "lead followups readable by org members and platform admins" on public.lead_followups;
create policy "lead followups readable by org members and platform admins"
  on public.lead_followups for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "lead followups writable by org operators and platform admins" on public.lead_followups;
create policy "lead followups writable by org operators and platform admins"
  on public.lead_followups for insert to authenticated
  with check (app.can_manage_org(organization_id));

drop policy if exists "lead followups updatable by org operators and platform admins" on public.lead_followups;
create policy "lead followups updatable by org operators and platform admins"
  on public.lead_followups for update to authenticated
  using (app.can_manage_org(organization_id))
  with check (app.can_manage_org(organization_id));

grant select, insert, update on table public.lead_followups to authenticated;

-- ------------------------------------------------------ the combined view
-- One row per lead: the pipeline's facts, the latest appointment, the follow-up
-- row, and the stage they add up to. The CASE below is the only place that
-- mapping is written down; application code reads `stage` and never recomputes
-- it. security_invoker, so the caller's RLS on the underlying tables applies.
--
-- No name, phone or e-mail: code that needs to address a person reads `leads`.
create or replace view public.followup_lead_state
with (security_invoker = true) as
select
  l.id                as lead_id,
  l.organization_id,
  l.status::text      as lead_status,
  l.created_at        as lead_created_at,
  l.consent_privacy,
  l.consent_marketing,
  (l.email is not null and l.email <> '') as has_email,
  a.id                as appointment_id,
  a.scheduled_at      as appointment_at,
  a.status::text      as appointment_status,
  f.id                as followup_id,
  f.post_stage,
  f.reason,
  f.callback_on,
  f.accepted_on,
  f.started_on,
  coalesce(f.outcome_unconfirmed, false) as outcome_unconfirmed,
  coalesce(f.paused, false)              as paused,
  coalesce(f.do_not_contact, false)      as do_not_contact,
  coalesce(f.awaiting_staff, false)      as awaiting_staff,
  f.service,
  f.owner_user_id,
  f.last_stage,
  coalesce(f.version, 0) as version,
  s.stage,
  (f.id is null
    or f.last_stage is distinct from s.stage
    or f.last_appointment_id is distinct from a.id) as stage_changed
from public.leads l
left join lateral (
  select ap.id, ap.scheduled_at, ap.status
  from public.appointments ap
  where ap.lead_id = l.id and ap.organization_id = l.organization_id
  order by ap.created_at desc, ap.id desc
  limit 1
) a on true
left join public.lead_followups f
  on f.lead_id = l.id and f.organization_id = l.organization_id
cross join lateral (
  select case
    when l.status = 'lost' then 'closed_not_proceeding'
    when l.status in ('attended', 'won') and f.started_on is not null then 'treatment_started'
    -- A recorded sale is an acceptance. It is not a start: that needs a date.
    when l.status = 'won' then 'treatment_accepted'
    when l.status = 'attended' and f.accepted_on is not null then 'treatment_accepted'
    when l.status = 'attended' then coalesce(f.post_stage, 'consultation_attended')
    when l.status = 'booked' and a.status = 'no_show' then 'consultation_no_show'
    when l.status = 'booked' and a.status = 'cancelled' then 'consultation_cancelled'
    when l.status = 'booked' then 'consultation_booked'
    when l.status in ('contacted', 'qualified') then 'contacted'
    else 'new_enquiry'
  end as stage
) s;

grant select on public.followup_lead_state to authenticated, service_role;

-- ------------------------------------------------------ history
-- What changed, from what, to what, who, when. Append-only: no update or delete
-- policy and no such grant. `detail` holds codes and dates, never message text,
-- names or addresses.
create table if not exists public.followup_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  kind            text not null check (char_length(kind) between 1 and 40),
  from_stage      text,
  to_stage        text,
  detail          jsonb not null default '{}'::jsonb,
  effective_on    date,
  actor_user_id   uuid default auth.uid() references auth.users (id) on delete set null,
  source          text not null default 'staff' check (source in ('staff', 'system', 'webhook')),
  -- The same event delivered twice is recorded once.
  idem_key        text,
  created_at      timestamptz not null default now(),
  constraint followup_events_idem_key unique (organization_id, idem_key),
  constraint followup_events_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists followup_events_lead_idx
  on public.followup_events (lead_id, created_at desc);

alter table public.followup_events enable row level security;

drop policy if exists "followup events readable by org members and platform admins" on public.followup_events;
create policy "followup events readable by org members and platform admins"
  on public.followup_events for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

-- Authored as yourself, as a member of staff: nobody signs an entry "system".
drop policy if exists "followup events written by org operators" on public.followup_events;
create policy "followup events written by org operators"
  on public.followup_events for insert to authenticated
  with check (
    app.can_manage_org(organization_id)
    and actor_user_id = auth.uid()
    and source = 'staff'
  );

grant select, insert on table public.followup_events to authenticated;

-- ------------------------------------------------------ permissions
-- One row per decision, never edited: the latest row for a channel and purpose
-- is the current answer, and no row at all means no. Three purposes, because a
-- request for a consultation is not consent to marketing.
create table if not exists public.followup_consents (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  -- E-mail only. SMS and Viber are locked in CLAUDE.md; widening this check is
  -- part of unlocking them, on purpose.
  channel         text not null default 'email' check (channel = 'email'),
  purpose         text not null check (purpose in ('service', 'follow_up', 'marketing')),
  granted         boolean not null,
  basis           text not null check (char_length(btrim(basis)) between 3 and 120),
  evidence        text check (evidence is null or char_length(evidence) <= 500),
  source          text not null default 'staff' check (source in ('staff', 'system', 'webhook', 'unsubscribe_link')),
  recorded_by     uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  constraint followup_consents_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists followup_consents_lead_idx
  on public.followup_consents (lead_id, created_at);

alter table public.followup_consents enable row level security;

drop policy if exists "followup consents readable by org members and platform admins" on public.followup_consents;
create policy "followup consents readable by org members and platform admins"
  on public.followup_consents for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "followup consents recorded by org operators" on public.followup_consents;
create policy "followup consents recorded by org operators"
  on public.followup_consents for insert to authenticated
  with check (
    app.can_manage_org(organization_id)
    and recorded_by = auth.uid()
    and source = 'staff'
  );

grant select, insert on table public.followup_consents to authenticated;

-- ------------------------------------------------------ suppressions
-- Addresses this clinic must not write to. Stored as a SHA-256 of the
-- normalised address, not the address: the list has to outlive the lead it came
-- from (an erased person who opted out must stay opted out if they enquire
-- again), and it can only do that if it holds nothing that identifies them.
-- So lead_id is a plain reference that is cleared, not a cascade.
create table if not exists public.followup_suppressions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  channel         text not null default 'email' check (channel = 'email'),
  address_hash    text not null check (address_hash ~ '^[0-9a-f]{64}$'),
  reason          text not null check (reason in ('opt_out', 'hard_bounce', 'complaint', 'manual')),
  lead_id         uuid references public.leads (id) on delete set null,
  source          text not null default 'staff',
  created_at      timestamptz not null default now(),
  constraint followup_suppressions_address_key unique (organization_id, channel, address_hash)
);

alter table public.followup_suppressions enable row level security;

drop policy if exists "followup suppressions readable by org members and platform admins" on public.followup_suppressions;
create policy "followup suppressions readable by org members and platform admins"
  on public.followup_suppressions for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "followup suppressions added by org operators" on public.followup_suppressions;
create policy "followup suppressions added by org operators"
  on public.followup_suppressions for insert to authenticated
  with check (app.can_manage_org(organization_id));

-- No update and no delete: taking an address off the list is not a button.
grant select, insert on table public.followup_suppressions to authenticated;

-- ------------------------------------------------------ staff tasks
create table if not exists public.followup_tasks (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  kind            text not null check (kind in (
                    'record_outcome', 'callback', 'reply', 'human_follow_up',
                    'readiness', 'missing_data', 'review')),
  title           text not null check (char_length(btrim(title)) between 3 and 200),
  detail          text check (detail is null or char_length(detail) <= 500),
  due_on          date not null,
  status          text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  owner_user_id   uuid references auth.users (id) on delete set null,
  origin          text not null default 'staff',
  -- What created the task; the same origin never creates a second one.
  origin_key      text,
  done_by         uuid references auth.users (id) on delete set null,
  done_at         timestamptz,
  created_at      timestamptz not null default now(),
  constraint followup_tasks_origin_key unique (organization_id, origin_key),
  constraint followup_tasks_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists followup_tasks_open_idx
  on public.followup_tasks (organization_id, status, due_on);

alter table public.followup_tasks enable row level security;

drop policy if exists "followup tasks readable by org members and platform admins" on public.followup_tasks;
create policy "followup tasks readable by org members and platform admins"
  on public.followup_tasks for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "followup tasks writable by org operators" on public.followup_tasks;
create policy "followup tasks writable by org operators"
  on public.followup_tasks for insert to authenticated
  with check (app.can_manage_org(organization_id));

drop policy if exists "followup tasks updatable by org operators" on public.followup_tasks;
create policy "followup tasks updatable by org operators"
  on public.followup_tasks for update to authenticated
  using (app.can_manage_org(organization_id))
  with check (app.can_manage_org(organization_id));

grant select, insert, update on table public.followup_tasks to authenticated;

-- 0015 sets default privileges for the role that ran it. Said again here so a
-- database migrated by a different role still lets the server reach these.
grant all privileges on table
  public.followup_global, public.followup_settings, public.lead_followups,
  public.followup_events, public.followup_consents, public.followup_suppressions,
  public.followup_tasks
  to service_role;

comment on table public.lead_followups is
  'What a clinic records after the consultation, beside the pipeline: proposed, deciding (and why), accepted, started. Never sent to an ad platform.';
comment on view public.followup_lead_state is
  'One row per lead: pipeline status, latest appointment, follow-up row and the stage they add up to. The only definition of that mapping.';
comment on table public.followup_suppressions is
  'Addresses a clinic must not write to, as SHA-256 hashes so the list survives erasure of the lead.';

-- 0036_newsletter.sql - patient education: a clinic's weekly newsletter.
--
-- A clinic owns a list of subscribers and sends them one educational issue a
-- week under its own name. Clear Advance writes the issues, the clinic approves
-- its copy, and this schema is what lets both answer, for any issue: what is
-- sent, when, from whom, to whom, and why each person is in or out.
--
-- Four rules shape every table below.
--
-- A subscription is its own fact. Nothing here reads a lead's pipeline status
-- to decide who is written to: not new, booked, attended, won or lost. A person
-- is a subscriber because a permission is on file for this clinic's newsletter,
-- and for no other reason. `leads.consent_marketing` is about advertising
-- cookies and is never treated as that permission.
--
-- A clinic's list is the clinic's. Every row carries organization_id, the same
-- address may sit on two clinics' lists as two unrelated rows, and stopping one
-- says nothing about the other.
--
-- Agency staff do not get every clinic's patients by being agency staff. A
-- platform admin reads or works a clinic's list only when assigned to that
-- clinic (newsletter_agency_assignments). What they see across clinics is
-- counts, through one function.
--
-- Nothing here can send anything. The module, sending per clinic and sending
-- globally all default to off, and a sender address counts as verified only
-- when an operator said so.
--
-- Re-runnable, as 0034 and 0035 are.

-- ------------------------------------------------------ who may do what
create table if not exists public.newsletter_agency_assignments (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id         uuid not null references auth.users (id) on delete cascade,
  assigned_by     uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  primary key (organization_id, user_id)
);

alter table public.newsletter_agency_assignments enable row level security;

drop policy if exists "newsletter assignments readable by platform admins" on public.newsletter_agency_assignments;
create policy "newsletter assignments readable by platform admins"
  on public.newsletter_agency_assignments for select to authenticated
  using (app.is_platform_admin());

drop policy if exists "newsletter assignments created by platform admins" on public.newsletter_agency_assignments;
create policy "newsletter assignments created by platform admins"
  on public.newsletter_agency_assignments for insert to authenticated
  with check (app.is_platform_admin());

drop policy if exists "newsletter assignments removed by platform admins" on public.newsletter_agency_assignments;
create policy "newsletter assignments removed by platform admins"
  on public.newsletter_agency_assignments for delete to authenticated
  using (app.is_platform_admin());

grant select, insert, delete on table public.newsletter_agency_assignments to authenticated;

-- A platform admin who has been put on this clinic's newsletter.
create or replace function app.newsletter_assigned(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_platform_admin() and exists (
    select 1 from public.newsletter_agency_assignments a
    where a.organization_id = org and a.user_id = auth.uid()
  );
$$;

-- Read a clinic's newsletter: its own people, or an assigned agency manager.
create or replace function app.newsletter_reader(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.is_org_member(org) or app.newsletter_assigned(org);
$$;

-- Work the list and prepare issues: clinic staff who are not viewers, or an
-- assigned agency manager.
create or replace function app.newsletter_staff(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select app.newsletter_assigned(org) or exists (
    select 1 from public.organization_members m
    where m.organization_id = org and m.user_id = auth.uid() and m.role in ('owner', 'admin', 'member')
  );
$$;

-- The clinic's own decision-makers. Never an agency user.
create or replace function app.newsletter_owner(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = org and m.user_id = auth.uid() and m.role in ('owner', 'admin')
  );
$$;

grant execute on function app.newsletter_assigned(uuid) to authenticated;
grant execute on function app.newsletter_reader(uuid) to authenticated;
grant execute on function app.newsletter_staff(uuid) to authenticated;
grant execute on function app.newsletter_owner(uuid) to authenticated;

-- ------------------------------------------------------ global switch
create table if not exists public.newsletter_global (
  id             boolean primary key default true check (id),
  sending_paused boolean not null default true,
  updated_by     uuid references auth.users (id) on delete set null,
  updated_at     timestamptz not null default now()
);

insert into public.newsletter_global (id) values (true) on conflict (id) do nothing;

alter table public.newsletter_global enable row level security;

drop policy if exists "newsletter global readable by signed-in users" on public.newsletter_global;
create policy "newsletter global readable by signed-in users"
  on public.newsletter_global for select to authenticated using (true);

drop policy if exists "newsletter global changed by platform admins" on public.newsletter_global;
create policy "newsletter global changed by platform admins"
  on public.newsletter_global for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());

grant select, update on table public.newsletter_global to authenticated;

-- ------------------------------------------------------ per-clinic settings
create table if not exists public.newsletter_settings (
  organization_id  uuid primary key references public.organizations (id) on delete cascade,
  -- The feature flag: the Education screens exist for this clinic.
  enabled          boolean not null default false,
  -- Whether an approved, scheduled issue may be handed to a mail provider.
  sending_enabled  boolean not null default false,
  -- The clinic's own stop button.
  paused           boolean not null default false,
  -- "SNAP Dental <news@snapdental.example>". Sending needs it and needs it verified.
  sender_from      text check (sender_from is null or char_length(sender_from) <= 200),
  sender_reply_to  text check (sender_reply_to is null or char_length(sender_reply_to) <= 200),
  -- Set by an operator after SPF, DKIM and DMARC were checked for the domain.
  sender_verified  boolean not null default false,
  -- 1 = Monday ... 7 = Sunday, and minutes after local midnight.
  weekday          integer not null default 2 check (weekday between 1 and 7),
  send_minutes     integer not null default 600 check (send_minutes between 0 and 1439),
  -- 'clinic': an owner approves every issue. 'delegated': the clinic has agreed
  -- in writing that its assigned agency manager approves for it.
  approval_policy  text not null default 'clinic' check (approval_policy in ('clinic', 'delegated')),
  delegation_note  text check (delegation_note is null or char_length(delegation_note) <= 500),
  -- Links in a newsletter are counted only when the clinic switched this on.
  click_tracking   boolean not null default false,
  -- { "phone", "website", "address", "color", "footer", "signoff" }
  brand            jsonb not null default '{}'::jsonb,
  updated_by       uuid references auth.users (id) on delete set null,
  updated_at       timestamptz not null default now()
);

alter table public.newsletter_settings enable row level security;

drop policy if exists "newsletter settings readable" on public.newsletter_settings;
create policy "newsletter settings readable"
  on public.newsletter_settings for select to authenticated
  using (app.is_org_member(organization_id) or app.is_platform_admin());

drop policy if exists "newsletter settings created by platform admins" on public.newsletter_settings;
create policy "newsletter settings created by platform admins"
  on public.newsletter_settings for insert to authenticated
  with check (app.is_platform_admin());

drop policy if exists "newsletter settings updatable" on public.newsletter_settings;
create policy "newsletter settings updatable"
  on public.newsletter_settings for update to authenticated
  using (app.newsletter_owner(organization_id) or app.is_platform_admin())
  with check (app.newsletter_owner(organization_id) or app.is_platform_admin());

-- The switches that decide whether the module exists, whether mail may leave
-- and whether the sender is verified are the operator's. Handing approval to
-- the agency is the clinic's own decision and nobody else's.
create or replace function app.guard_newsletter_settings()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null then
    if not app.is_platform_admin() and (
         new.enabled is distinct from old.enabled
      or new.sending_enabled is distinct from old.sending_enabled
      or new.sender_verified is distinct from old.sender_verified
      or new.sender_from is distinct from old.sender_from) then
      raise exception 'only a platform admin changes these newsletter switches' using errcode = '42501';
    end if;
    if not app.newsletter_owner(new.organization_id) and (
         new.approval_policy is distinct from old.approval_policy
      or new.delegation_note is distinct from old.delegation_note) then
      raise exception 'only the clinic delegates approval' using errcode = '42501';
    end if;
  end if;
  -- A changed address has not been verified, whoever changed it.
  if new.sender_from is distinct from old.sender_from and new.sender_verified and old.sender_verified then
    new.sender_verified := false;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists newsletter_settings_guard on public.newsletter_settings;
create trigger newsletter_settings_guard
  before update on public.newsletter_settings
  for each row execute function app.guard_newsletter_settings();

grant select, insert, update on table public.newsletter_settings to authenticated;

-- ------------------------------------------------------ subscribers
create table if not exists public.newsletter_subscribers (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations (id) on delete cascade,
  -- The lead this person also is, when there is one. Informational: nothing
  -- about the lead decides whether they are written to.
  lead_id           uuid references public.leads (id) on delete set null,
  email_normalized  text not null check (email_normalized = lower(btrim(email_normalized)) and char_length(email_normalized) between 3 and 254),
  -- sha256 of the address, written by the trigger below. It is what a
  -- suppression is kept by, so that it survives the subscriber being erased.
  email_hash        text not null default '',
  first_name        text check (first_name is null or char_length(first_name) <= 80),
  locale            text not null default 'bg' check (locale in ('bg', 'en')),
  frequency         text not null default 'weekly' check (frequency in ('weekly', 'fortnightly', 'paused')),
  -- How the row came to exist: 'form', 'staff', 'import'.
  source            text not null default 'staff' check (source in ('form', 'staff', 'import')),
  -- Random, lives only in that person's own e-mail, and opens only their own
  -- subscription to this one clinic.
  unsubscribe_token uuid not null default gen_random_uuid(),
  created_by        uuid default auth.uid() references auth.users (id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint newsletter_subscribers_email_key unique (organization_id, email_normalized),
  constraint newsletter_subscribers_token_key unique (unsubscribe_token),
  constraint newsletter_subscribers_id_organization_key unique (id, organization_id)
);

create index if not exists newsletter_subscribers_lead_idx on public.newsletter_subscribers (organization_id, lead_id);

create or replace function app.newsletter_subscriber_hash()
returns trigger
language plpgsql
as $fn$
begin
  new.email_hash := encode(sha256(convert_to(new.email_normalized, 'UTF8')), 'hex');
  new.updated_at := now();
  return new;
end;
$fn$;

drop trigger if exists newsletter_subscribers_hash on public.newsletter_subscribers;
create trigger newsletter_subscribers_hash
  before insert or update on public.newsletter_subscribers
  for each row execute function app.newsletter_subscriber_hash();

alter table public.newsletter_subscribers enable row level security;

drop policy if exists "newsletter subscribers readable" on public.newsletter_subscribers;
create policy "newsletter subscribers readable"
  on public.newsletter_subscribers for select to authenticated
  using (app.newsletter_reader(organization_id));

drop policy if exists "newsletter subscribers added by staff" on public.newsletter_subscribers;
create policy "newsletter subscribers added by staff"
  on public.newsletter_subscribers for insert to authenticated
  with check (app.newsletter_staff(organization_id));

drop policy if exists "newsletter subscribers updated by staff" on public.newsletter_subscribers;
create policy "newsletter subscribers updated by staff"
  on public.newsletter_subscribers for update to authenticated
  using (app.newsletter_staff(organization_id))
  with check (app.newsletter_staff(organization_id));

-- Erasing a person is the clinic's act. What stopped mail to that address
-- stays on file as a hash (newsletter_suppressions), so a later import cannot
-- quietly start it again.
drop policy if exists "newsletter subscribers erased by owners" on public.newsletter_subscribers;
create policy "newsletter subscribers erased by owners"
  on public.newsletter_subscribers for delete to authenticated
  using (app.newsletter_owner(organization_id));

grant select, insert, update, delete on table public.newsletter_subscribers to authenticated;

-- ------------------------------------------------------ permission ledger
-- Append-only evidence. The latest row for a subscriber says whether a
-- permission is on file; earlier rows are why anyone should believe it.
create table if not exists public.newsletter_permission_events (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations (id) on delete cascade,
  subscriber_id        uuid not null,
  -- opt_in: the person asked for this clinic's newsletter.
  -- legal_basis_documented: a named person recorded another assessed basis.
  -- review_required: there is a record of the person but no usable permission.
  -- withdrawn: the person, or the clinic for them, ended it.
  event_type           text not null check (event_type in ('opt_in', 'legal_basis_documented', 'review_required', 'withdrawn')),
  purpose              text not null default 'newsletter' check (purpose = 'newsletter'),
  source               text not null check (source in ('form', 'staff', 'import', 'unsubscribe_link', 'provider', 'system')),
  source_url           text check (source_url is null or char_length(source_url) <= 500),
  -- Which form the permission was given on ("snap-invisalign-lp/thanks"), when it was a form.
  source_form          text check (source_form is null or char_length(source_form) <= 120),
  consent_text_version text check (consent_text_version is null or char_length(consent_text_version) <= 80),
  evidence             text check (evidence is null or char_length(evidence) <= 1000),
  actor_user_id        uuid default auth.uid() references auth.users (id) on delete set null,
  occurred_at          timestamptz not null default now(),
  created_at           timestamptz not null default now(),
  constraint newsletter_permission_events_subscriber_fkey
    foreign key (subscriber_id, organization_id)
    references public.newsletter_subscribers (id, organization_id)
    on delete cascade
);

create index if not exists newsletter_permission_events_subscriber_idx
  on public.newsletter_permission_events (subscriber_id, occurred_at desc, created_at desc);

alter table public.newsletter_permission_events enable row level security;

drop policy if exists "newsletter permissions readable" on public.newsletter_permission_events;
create policy "newsletter permissions readable"
  on public.newsletter_permission_events for select to authenticated
  using (app.newsletter_reader(organization_id));

drop policy if exists "newsletter permissions recorded by staff" on public.newsletter_permission_events;
create policy "newsletter permissions recorded by staff"
  on public.newsletter_permission_events for insert to authenticated
  with check (app.newsletter_staff(organization_id) and actor_user_id = auth.uid());

-- No update and no delete policy, and no grant for either: evidence is not edited.
grant select, insert on table public.newsletter_permission_events to authenticated;

-- ------------------------------------------------------ suppressions
-- What stops mail to an address for this clinic. Kept by hash as well as by
-- subscriber, so it outlives an erased subscriber. Nothing lifts one
-- automatically: `lifted_at` is written by a person, or by the subscriber
-- asking again for the newsletter they had left.
create table if not exists public.newsletter_suppressions (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  subscriber_id   uuid references public.newsletter_subscribers (id) on delete set null,
  email_hash      text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  reason          text not null check (reason in ('unsubscribed', 'hard_bounce', 'complaint', 'manual', 'do_not_contact')),
  source          text not null check (source in ('unsubscribe_link', 'staff', 'provider', 'system')),
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  lifted_at       timestamptz,
  lifted_by       uuid references auth.users (id) on delete set null
);

create unique index if not exists newsletter_suppressions_active_key
  on public.newsletter_suppressions (organization_id, email_hash, reason) where lifted_at is null;

alter table public.newsletter_suppressions enable row level security;

drop policy if exists "newsletter suppressions readable" on public.newsletter_suppressions;
create policy "newsletter suppressions readable"
  on public.newsletter_suppressions for select to authenticated
  using (app.newsletter_reader(organization_id));

drop policy if exists "newsletter suppressions added by staff" on public.newsletter_suppressions;
create policy "newsletter suppressions added by staff"
  on public.newsletter_suppressions for insert to authenticated
  with check (app.newsletter_staff(organization_id));

drop policy if exists "newsletter suppressions lifted by staff" on public.newsletter_suppressions;
create policy "newsletter suppressions lifted by staff"
  on public.newsletter_suppressions for update to authenticated
  using (app.newsletter_staff(organization_id))
  with check (app.newsletter_staff(organization_id));

-- Lifting is the only change allowed, and never for a bounce or a complaint:
-- those say something about the address, not about anyone's wishes.
create or replace function app.guard_newsletter_suppression()
returns trigger
language plpgsql
as $$
begin
  -- subscriber_id goes to null when the subscriber is erased; that is the point of keeping the hash.
  if to_jsonb(new) - 'lifted_at' - 'lifted_by' - 'subscriber_id' <> to_jsonb(old) - 'lifted_at' - 'lifted_by' - 'subscriber_id'
     or (new.subscriber_id is distinct from old.subscriber_id and new.subscriber_id is not null) then
    raise exception 'a suppression is lifted, not edited' using errcode = '42501';
  end if;
  if old.lifted_at is not null then
    raise exception 'this suppression was already lifted' using errcode = '42501';
  end if;
  if new.lifted_at is not null and old.reason in ('hard_bounce', 'complaint') and auth.uid() is not null then
    raise exception 'a bounce or a complaint is not lifted from the application' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists newsletter_suppressions_guard on public.newsletter_suppressions;
create trigger newsletter_suppressions_guard
  before update on public.newsletter_suppressions
  for each row execute function app.guard_newsletter_suppression();

grant select, insert, update on table public.newsletter_suppressions to authenticated;

-- ------------------------------------------------------ subscriber state
-- One row per subscriber saying where they stand and why. The only place the
-- rule is written: a block on the address wins, then the latest permission
-- event, and with neither the answer is "review", never "subscribed".
create or replace view public.newsletter_subscriber_state
with (security_invoker = true) as
select
  s.id,
  s.organization_id,
  s.lead_id,
  s.email_normalized,
  s.email_hash,
  s.first_name,
  s.locale,
  s.frequency,
  s.source,
  s.created_at,
  p.event_type   as permission,
  p.source       as permission_source,
  p.evidence     as permission_evidence,
  p.occurred_at  as permission_at,
  x.reason       as suppression,
  x.created_at   as suppressed_at,
  coalesce(f.do_not_contact, false) as do_not_contact,
  case
    when x.reason = 'hard_bounce'   then 'bounced'
    when x.reason = 'complaint'     then 'complained'
    when x.reason = 'unsubscribed'  then 'unsubscribed'
    when x.reason is not null       then 'suppressed'
    when coalesce(f.do_not_contact, false) then 'suppressed'
    when p.event_type = 'withdrawn' then 'unsubscribed'
    -- Only the person's own request. A basis someone documented instead is kept
    -- on file but does not make a subscriber: the mail provider's terms require
    -- that recipients "explicitly opted in" (see lib/newsletter/provider.ts).
    when p.event_type = 'opt_in' then 'subscribed'
    else 'review_required'
  end as status
from public.newsletter_subscribers s
left join lateral (
  select e.event_type, e.source, e.evidence, e.occurred_at
  from public.newsletter_permission_events e
  where e.subscriber_id = s.id
  order by e.occurred_at desc, e.created_at desc
  limit 1
) p on true
left join lateral (
  select u.reason, u.created_at
  from public.newsletter_suppressions u
  where u.organization_id = s.organization_id and u.email_hash = s.email_hash and u.lifted_at is null
  order by case u.reason when 'complaint' then 1 when 'hard_bounce' then 2 when 'unsubscribed' then 3 when 'do_not_contact' then 4 else 5 end
  limit 1
) x on true
left join public.lead_followups f on f.lead_id = s.lead_id and f.organization_id = s.organization_id;

grant select on public.newsletter_subscriber_state to authenticated, service_role;

-- ------------------------------------------------------ master library
-- Clear Advance's own educational content. Platform-wide, so it carries no
-- organization_id and no clinic can read it: a clinic sees only the copy that
-- was made for it (newsletter_issues).
create table if not exists public.newsletter_master_issues (
  id                    uuid primary key default gen_random_uuid(),
  key                   text not null unique check (key ~ '^[a-z0-9_]{2,80}$'),
  number                integer not null check (number >= 1),
  locale                text not null default 'bg' check (locale in ('bg', 'en')),
  topic                 text not null check (char_length(topic) between 2 and 60),
  title                 text not null check (char_length(btrim(title)) between 3 and 200),
  subject               text not null check (char_length(btrim(subject)) between 3 and 150),
  preview               text not null default '' check (char_length(preview) <= 200),
  intro                 text not null default '' check (char_length(intro) <= 1500),
  body                  text not null check (char_length(body) between 20 and 12000),
  -- [{ "label": "...", "note": "..." }] - what a reviewer checks the text against.
  sources               jsonb not null default '[]'::jsonb,
  disclaimer            text not null default '' check (char_length(disclaimer) <= 600),
  editorial_status      text not null default 'draft' check (editorial_status in ('draft', 'in_review', 'ready', 'retired')),
  -- 'reviewed' is written only together with the name of the clinician who did it.
  medical_review_status text not null default 'not_reviewed' check (medical_review_status in ('not_reviewed', 'reviewed')),
  reviewed_by_name      text check (reviewed_by_name is null or char_length(reviewed_by_name) <= 160),
  reviewed_at           timestamptz,
  valid_until           date,
  version               integer not null default 1 check (version >= 1),
  updated_by            uuid references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint newsletter_master_review_named check (medical_review_status = 'not_reviewed' or (reviewed_by_name is not null and reviewed_at is not null)),
  constraint newsletter_master_ready_reviewed check (editorial_status <> 'ready' or medical_review_status = 'reviewed')
);

alter table public.newsletter_master_issues enable row level security;

drop policy if exists "newsletter library readable by platform admins" on public.newsletter_master_issues;
create policy "newsletter library readable by platform admins"
  on public.newsletter_master_issues for select to authenticated using (app.is_platform_admin());

drop policy if exists "newsletter library written by platform admins" on public.newsletter_master_issues;
create policy "newsletter library written by platform admins"
  on public.newsletter_master_issues for insert to authenticated with check (app.is_platform_admin());

drop policy if exists "newsletter library edited by platform admins" on public.newsletter_master_issues;
create policy "newsletter library edited by platform admins"
  on public.newsletter_master_issues for update to authenticated
  using (app.is_platform_admin()) with check (app.is_platform_admin());

-- Changed wording has not been reviewed: an edit to the text puts the review
-- back to "not reviewed" and the entry back to draft, and counts a version.
create or replace function app.guard_newsletter_master()
returns trigger
language plpgsql
as $$
begin
  if (new.title, new.subject, new.preview, new.intro, new.body, new.disclaimer, new.sources)
     is distinct from (old.title, old.subject, old.preview, old.intro, old.body, old.disclaimer, old.sources) then
    new.version := old.version + 1;
    new.medical_review_status := 'not_reviewed';
    new.reviewed_by_name := null;
    new.reviewed_at := null;
    if new.editorial_status = 'ready' then new.editorial_status := 'draft'; end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists newsletter_master_guard on public.newsletter_master_issues;
create trigger newsletter_master_guard
  before update on public.newsletter_master_issues
  for each row execute function app.guard_newsletter_master();

grant select, insert, update on table public.newsletter_master_issues to authenticated;

-- ------------------------------------------------------ a clinic's issues
create table if not exists public.newsletter_issues (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations (id) on delete cascade,
  master_issue_id  uuid references public.newsletter_master_issues (id) on delete set null,
  -- Which reviewed version of the master this copy's text is.
  master_version   integer,
  reviewed_by_name text,
  number           integer not null check (number >= 1),
  locale           text not null default 'bg' check (locale in ('bg', 'en')),
  topic            text not null,
  title            text not null check (char_length(btrim(title)) between 3 and 200),
  subject          text not null check (char_length(btrim(subject)) between 3 and 150),
  preview          text not null default '' check (char_length(preview) <= 200),
  -- The clinic's own words around the reviewed article.
  intro            text not null default '' check (char_length(intro) <= 1500),
  body             text not null check (char_length(body) between 20 and 12000),
  sources          jsonb not null default '[]'::jsonb,
  disclaimer       text not null default '',
  signoff          text not null default '' check (char_length(signoff) <= 400),
  -- Counts every change of wording. An approval is of one version.
  version          integer not null default 1 check (version >= 1),
  status           text not null default 'draft'
                   check (status in ('draft', 'needs_approval', 'approved', 'scheduled', 'sending', 'sent', 'paused', 'cancelled', 'failed')),
  approved_version integer,
  approved_by      uuid references auth.users (id) on delete set null,
  approved_at      timestamptz,
  approval_kind    text check (approval_kind is null or approval_kind in ('clinic', 'delegated')),
  -- The instant to send, in UTC, and the zone the clinic chose it in.
  send_at          timestamptz,
  timezone         text,
  -- What was locked for sending: sender, subject and the text, as dispatched.
  sent_snapshot    jsonb,
  sending_started_at timestamptz,
  sent_at          timestamptz,
  created_by       uuid default auth.uid() references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint newsletter_issues_master_key unique (organization_id, master_issue_id),
  constraint newsletter_issues_id_organization_key unique (id, organization_id),
  constraint newsletter_issues_scheduled_has_time check (status not in ('scheduled', 'sending') or send_at is not null),
  constraint newsletter_issues_approved_named check (status not in ('approved', 'scheduled', 'sending', 'sent') or (approved_by is not null and approved_version = version))
);

create index if not exists newsletter_issues_due_idx on public.newsletter_issues (send_at) where status = 'scheduled';

alter table public.newsletter_issues enable row level security;

drop policy if exists "newsletter issues readable" on public.newsletter_issues;
create policy "newsletter issues readable"
  on public.newsletter_issues for select to authenticated
  using (app.newsletter_reader(organization_id));

-- No insert policy: a clinic's issue is made only by newsletter_adopt_master
-- below, from the library, so its article is always text the library holds.
drop policy if exists "newsletter issues created by staff" on public.newsletter_issues;

drop policy if exists "newsletter issues updated by staff" on public.newsletter_issues;
create policy "newsletter issues updated by staff"
  on public.newsletter_issues for update to authenticated
  using (app.newsletter_staff(organization_id))
  with check (app.newsletter_staff(organization_id));

-- The state machine, said once and in the database.
--
-- Wording changes only while nothing is locked, and a change of wording is a
-- new version that needs approving again. Approval is the clinic owner's - or
-- the assigned agency manager's when the clinic delegated it - and only of
-- text a named clinician reviewed. A sent issue is history.
create or replace function app.guard_newsletter_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  policy text;
  text_changed boolean;
begin
  if old.status in ('sent', 'sending') and auth.uid() is not null then
    raise exception 'an issue that is being sent or was sent cannot be changed' using errcode = '42501';
  end if;
  if auth.uid() is not null and new.status is distinct from old.status and new.status in ('sending', 'sent', 'failed') then
    raise exception 'only the worker sends an issue' using errcode = '42501';
  end if;
  -- The article is the library's reviewed text. A person changes the clinic's
  -- own intro and sign-off; the article changes by taking the library's
  -- current version (newsletter_adopt_master), never by typing over it.
  if auth.uid() is not null and coalesce(current_setting('app.newsletter_adopting', true), '') <> '1'
     and (new.title, new.subject, new.preview, new.body, new.disclaimer, new.sources, new.reviewed_by_name,
          new.master_issue_id, new.master_version, new.number, new.topic, new.locale, new.organization_id)
         is distinct from
         (old.title, old.subject, old.preview, old.body, old.disclaimer, old.sources, old.reviewed_by_name,
          old.master_issue_id, old.master_version, old.number, old.topic, old.locale, old.organization_id) then
    raise exception 'the reviewed article is changed in the library, not in the clinic''s copy' using errcode = '42501';
  end if;

  text_changed := (new.title, new.subject, new.preview, new.intro, new.body, new.disclaimer, new.signoff, new.sources)
    is distinct from (old.title, old.subject, old.preview, old.intro, old.body, old.disclaimer, old.signoff, old.sources);
  if text_changed then
    new.version := old.version + 1;
    -- Whatever was approved or scheduled was the old wording.
    new.status := 'draft';
    new.approved_by := null;
    new.approved_at := null;
    new.approved_version := null;
    new.approval_kind := null;
    new.send_at := null;
  end if;

  if new.status in ('approved', 'scheduled') and (old.status not in ('approved', 'scheduled', 'paused') or new.approved_version is distinct from old.approved_version) then
    if new.reviewed_by_name is null then
      raise exception 'the article has not been clinically reviewed' using errcode = '42501';
    end if;
    if auth.uid() is not null then
      select s.approval_policy into policy from public.newsletter_settings s where s.organization_id = new.organization_id;
      if app.newsletter_owner(new.organization_id) then
        new.approval_kind := 'clinic';
      elsif coalesce(policy, 'clinic') = 'delegated' and app.newsletter_assigned(new.organization_id) then
        new.approval_kind := 'delegated';
      else
        raise exception 'only the clinic approves an issue, unless it delegated approval' using errcode = '42501';
      end if;
      new.approved_by := auth.uid();
    end if;
    new.approved_at := now();
    new.approved_version := new.version;
  end if;

  if new.status = 'scheduled' and new.send_at is null then
    raise exception 'a scheduled issue needs a time' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists newsletter_issues_guard on public.newsletter_issues;
create trigger newsletter_issues_guard
  before update on public.newsletter_issues
  for each row execute function app.guard_newsletter_issue();

grant select, update on table public.newsletter_issues to authenticated;

-- Give a clinic its copy of a library issue, or bring an unlocked copy up to
-- the library's current text. The copy records which version it holds and
-- whether a clinician reviewed that version; an unreviewed article can be
-- read and prepared but the guard above refuses to approve it.
create or replace function public.newsletter_adopt_master(p_org uuid, p_master uuid, p_signoff text default '')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.newsletter_master_issues;
  result uuid;
begin
  if auth.uid() is not null and not (app.newsletter_staff(p_org) or app.is_platform_admin()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into m from public.newsletter_master_issues where id = p_master and editorial_status <> 'retired';
  if not found then
    raise exception 'no such library issue' using errcode = 'P0002';
  end if;
  perform set_config('app.newsletter_adopting', '1', true);
  insert into public.newsletter_issues as i
    (organization_id, master_issue_id, master_version, reviewed_by_name, number, locale, topic, title, subject, preview, intro, body, sources, disclaimer, signoff)
  values
    (p_org, m.id, m.version, case when m.medical_review_status = 'reviewed' then m.reviewed_by_name end,
     m.number, m.locale, m.topic, m.title, m.subject, m.preview, m.intro, m.body, m.sources, m.disclaimer, left(coalesce(p_signoff, ''), 400))
  on conflict (organization_id, master_issue_id) do update
    set master_version = excluded.master_version, reviewed_by_name = excluded.reviewed_by_name, number = excluded.number,
        topic = excluded.topic, title = excluded.title, subject = excluded.subject, preview = excluded.preview,
        body = excluded.body, sources = excluded.sources, disclaimer = excluded.disclaimer
    where i.status in ('draft', 'needs_approval', 'approved', 'paused', 'cancelled')
  returning i.id into result;
  perform set_config('app.newsletter_adopting', '', true);
  if result is null then
    raise exception 'this issue is scheduled or sent and keeps the text it has' using errcode = '42501';
  end if;
  return result;
end;
$$;

revoke all on function public.newsletter_adopt_master(uuid, uuid, text) from public, anon;
grant execute on function public.newsletter_adopt_master(uuid, uuid, text) to authenticated, service_role;

-- Take one due issue for sending. The single statement is the lock: of two
-- workers that see the same issue, one updates it and the other finds nothing.
create or replace function public.claim_newsletter_issue(p_issue uuid, p_now timestamptz)
returns setof public.newsletter_issues
language sql
security definer
set search_path = public
as $$
  update public.newsletter_issues i
     set status = 'sending', sending_started_at = p_now
   where i.id = p_issue and i.status = 'scheduled' and i.send_at <= p_now
  returning i.*;
$$;

revoke all on function public.claim_newsletter_issue(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_newsletter_issue(uuid, timestamptz) to service_role;

-- ------------------------------------------------------ who was decided in or out
-- Written once, at the moment of sending: every subscriber the clinic had, and
-- whether and why they were written to. Before that moment the same question
-- is answered live and labelled an estimate.
create table if not exists public.newsletter_recipient_decisions (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  issue_id        uuid not null,
  subscriber_id   uuid,
  -- Kept so the record still reads after a subscriber was erased.
  email_hash      text not null,
  eligible        boolean not null,
  reason          text not null check (char_length(reason) <= 40),
  evaluated_at    timestamptz not null default now(),
  constraint newsletter_recipient_decisions_key unique (issue_id, email_hash),
  constraint newsletter_recipient_decisions_issue_fkey
    foreign key (issue_id, organization_id) references public.newsletter_issues (id, organization_id) on delete cascade,
  constraint newsletter_recipient_decisions_subscriber_fkey
    foreign key (subscriber_id) references public.newsletter_subscribers (id) on delete set null
);

alter table public.newsletter_recipient_decisions enable row level security;

drop policy if exists "newsletter decisions readable" on public.newsletter_recipient_decisions;
create policy "newsletter decisions readable"
  on public.newsletter_recipient_decisions for select to authenticated
  using (app.newsletter_reader(organization_id));

-- Written by the worker only.
grant select on table public.newsletter_recipient_decisions to authenticated;

-- ------------------------------------------------------ deliveries
-- One row per person per issue, and never two: the unique key is what makes a
-- retried job or a second worker unable to write to someone twice.
--
-- 'accepted' means the provider took the message. It is not 'delivered', which
-- is written only when the provider later says the recipient's server took it.
create table if not exists public.newsletter_deliveries (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  issue_id        uuid not null,
  subscriber_id   uuid references public.newsletter_subscribers (id) on delete set null,
  email_hash      text not null,
  to_address      text,
  issue_version   integer not null,
  from_address    text not null,
  subject         text not null,
  body_html       text not null,
  body_text       text not null,
  status          text not null default 'queued' check (status in ('queued', 'accepted', 'delivered', 'bounced', 'complained', 'failed')),
  provider        text,
  provider_id     text,
  attempts        integer not null default 0,
  failure         text check (failure is null or char_length(failure) <= 60),
  idem_key        text not null,
  queued_at       timestamptz not null default now(),
  accepted_at     timestamptz,
  delivered_at    timestamptz,
  bounced_at      timestamptz,
  complained_at   timestamptz,
  first_click_at  timestamptz,
  first_open_at   timestamptz,
  unsubscribed_at timestamptz,
  constraint newsletter_deliveries_once unique (issue_id, email_hash),
  constraint newsletter_deliveries_idem_key unique (idem_key),
  constraint newsletter_deliveries_issue_fkey
    foreign key (issue_id, organization_id) references public.newsletter_issues (id, organization_id) on delete cascade
);

create index if not exists newsletter_deliveries_provider_idx on public.newsletter_deliveries (provider_id);
create index if not exists newsletter_deliveries_org_time_idx on public.newsletter_deliveries (organization_id, queued_at desc);

alter table public.newsletter_deliveries enable row level security;

drop policy if exists "newsletter deliveries readable" on public.newsletter_deliveries;
create policy "newsletter deliveries readable"
  on public.newsletter_deliveries for select to authenticated
  using (app.newsletter_reader(organization_id));

grant select on table public.newsletter_deliveries to authenticated;

-- ------------------------------------------------------ provider events
-- Every callback from the mail provider, once. `event_id` is the provider's
-- own id for the callback, so a delivery repeated by the provider is a no-op.
create table if not exists public.newsletter_provider_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  delivery_id     uuid not null references public.newsletter_deliveries (id) on delete cascade,
  event_id        text not null,
  type            text not null check (type in ('delivered', 'bounced', 'soft_bounced', 'complained', 'clicked', 'opened', 'unsubscribed', 'failed')),
  occurred_at     timestamptz not null,
  received_at     timestamptz not null default now(),
  -- The event with every address and free text taken out.
  payload_redacted jsonb not null default '{}'::jsonb,
  constraint newsletter_provider_events_event_key unique (event_id)
);

create index if not exists newsletter_provider_events_delivery_idx on public.newsletter_provider_events (delivery_id, occurred_at);

alter table public.newsletter_provider_events enable row level security;

drop policy if exists "newsletter provider events readable" on public.newsletter_provider_events;
create policy "newsletter provider events readable"
  on public.newsletter_provider_events for select to authenticated
  using (app.newsletter_reader(organization_id));

grant select on table public.newsletter_provider_events to authenticated;

-- ------------------------------------------------------ audit trail
create table if not exists public.newsletter_audit_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor_user_id   uuid default auth.uid() references auth.users (id) on delete set null,
  actor_source    text not null default 'staff' check (actor_source in ('staff', 'agency', 'system', 'subscriber', 'provider')),
  action          text not null check (action ~ '^[a-z_.]{3,60}$'),
  object_type     text not null check (char_length(object_type) <= 40),
  object_id       uuid,
  -- Codes and numbers. Never a name, an address or message text.
  detail          jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create index if not exists newsletter_audit_events_org_idx on public.newsletter_audit_events (organization_id, created_at desc);

alter table public.newsletter_audit_events enable row level security;

drop policy if exists "newsletter audit readable" on public.newsletter_audit_events;
create policy "newsletter audit readable"
  on public.newsletter_audit_events for select to authenticated
  using (app.newsletter_reader(organization_id));

drop policy if exists "newsletter audit written by staff" on public.newsletter_audit_events;
create policy "newsletter audit written by staff"
  on public.newsletter_audit_events for insert to authenticated
  with check ((app.newsletter_staff(organization_id) or app.is_platform_admin()) and actor_user_id = auth.uid());

grant select, insert on table public.newsletter_audit_events to authenticated;

-- ------------------------------------------------------ what the agency sees across clinics
-- Counts per clinic, and nothing that names a person. A platform admin gets
-- this for every clinic whether or not they are assigned to it; a clinic's
-- list itself stays behind newsletter_reader.
-- Dropped first so that a re-run may change the columns it returns.
drop function if exists public.newsletter_agency_summary(timestamptz, timestamptz);
create or replace function public.newsletter_agency_summary(p_from timestamptz, p_to timestamptz)
returns table (
  organization_id uuid,
  subscribed      bigint,
  review_required bigint,
  stopped         bigint,
  new_subscribers bigint,
  unsubscribes    bigint,
  issues_sent     bigint,
  intended        bigint,
  accepted        bigint,
  delivered       bigint,
  bounced         bigint,
  complained      bigint,
  failed          bigint,
  clickers        bigint,
  awaiting_approval bigint,
  next_send_at    timestamptz,
  new_from_form   bigint,
  new_from_staff  bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    (select count(*) from newsletter_subscriber_state s where s.organization_id = o.id and s.status = 'subscribed'),
    (select count(*) from newsletter_subscriber_state s where s.organization_id = o.id and s.status = 'review_required'),
    (select count(*) from newsletter_subscriber_state s where s.organization_id = o.id and s.status not in ('subscribed', 'review_required')),
    (select count(distinct e.subscriber_id) from newsletter_permission_events e
      where e.organization_id = o.id and e.event_type = 'opt_in' and e.occurred_at >= p_from and e.occurred_at < p_to),
    (select count(*) from newsletter_suppressions u
      where u.organization_id = o.id and u.reason = 'unsubscribed' and u.created_at >= p_from and u.created_at < p_to),
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status = 'sent' and i.sent_at >= p_from and i.sent_at < p_to),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.accepted_at is not null),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.delivered_at is not null),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.bounced_at is not null),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.complained_at is not null),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.status = 'failed'),
    (select count(*) from newsletter_deliveries d where d.organization_id = o.id and d.queued_at >= p_from and d.queued_at < p_to and d.first_click_at is not null),
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status in ('draft', 'needs_approval')),
    (select min(i.send_at) from newsletter_issues i where i.organization_id = o.id and i.status = 'scheduled'),
    (select count(distinct e.subscriber_id) from newsletter_permission_events e
      where e.organization_id = o.id and e.event_type = 'opt_in' and e.source = 'form' and e.occurred_at >= p_from and e.occurred_at < p_to),
    (select count(distinct e.subscriber_id) from newsletter_permission_events e
      where e.organization_id = o.id and e.event_type = 'opt_in' and e.source = 'staff' and e.occurred_at >= p_from and e.occurred_at < p_to)
  from organizations o
  join newsletter_settings ns on ns.organization_id = o.id and ns.enabled
  where app.is_platform_admin();
$$;

revoke all on function public.newsletter_agency_summary(timestamptz, timestamptz) from public, anon;
grant execute on function public.newsletter_agency_summary(timestamptz, timestamptz) to authenticated;

-- The worker, the provider webhook and the unsubscribe page have no user.
grant all privileges on table
  public.newsletter_agency_assignments,
  public.newsletter_global,
  public.newsletter_settings,
  public.newsletter_subscribers,
  public.newsletter_permission_events,
  public.newsletter_suppressions,
  public.newsletter_master_issues,
  public.newsletter_issues,
  public.newsletter_recipient_decisions,
  public.newsletter_deliveries,
  public.newsletter_provider_events,
  public.newsletter_audit_events
to service_role;

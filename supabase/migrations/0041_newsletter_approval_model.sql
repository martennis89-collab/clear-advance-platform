-- 0041_newsletter_approval_model.sql - who checks an issue, and what silence means.
--
-- Decided by Martin on 31 December 2026. It replaces two rules of 0036:
--
--   * There is no named clinical reviewer. An article needs no reviewer's name
--     to be ready, handed to a clinic, scheduled or sent. The review columns
--     stay for history; nothing gates on them any more.
--   * An issue no longer has to be approved by a person before it can hold a
--     send time. A clinic's copy is given its weekly slot when it is handed
--     over. Until its time, the clinic (owner or admin) or Clear Advance (an
--     assigned platform admin - in practice Martin) may APPROVE it or
--     DISAPPROVE it. If nobody has done either when its time comes, the worker
--     approves it automatically at that moment and sends it.
--
-- What "automatically" is allowed to mean, and is held to in the database:
--
--   * Only the worker, only inside the one statement that claims the issue for
--     sending (claim_newsletter_issue), and only within a short window after
--     the scheduled moment. Silence approves the scheduled moment, not a later
--     one: an unchecked issue that could not go at its time waits for a person.
--   * It is recorded as what it is: approval_kind 'auto', approved_by null, and
--     an audit event written in the same transaction as the claim.
--   * A disapproved issue has no send time and is never claimed.
--
-- Every other gate of 0036 stands unchanged and is still checked before the
-- claim: the environment flag, the global stop, the clinic's sending switch, a
-- verified sender, each person's own permission. Row level security is
-- unchanged: an agency user reads a clinic's issues only when assigned.
--
-- Re-runnable.

-- ------------------------------------------------------ the library: no reviewer gate
alter table public.newsletter_master_issues drop constraint if exists newsletter_master_ready_reviewed;

-- A changed text is still a new version. It no longer changes whether the
-- article is ready: readiness is an editorial decision, not a review record.
create or replace function app.guard_newsletter_master()
returns trigger
language plpgsql
as $$
begin
  if (new.title, new.subject, new.preview, new.intro, new.body, new.disclaimer, new.sources)
     is distinct from (old.title, old.subject, old.preview, old.intro, old.body, old.disclaimer, old.sources) then
    new.version := old.version + 1;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- ------------------------------------------------------ a clinic's issue: check state
alter table public.newsletter_issues
  add column if not exists disapproved_by     uuid references auth.users (id) on delete set null,
  add column if not exists disapproved_at     timestamptz,
  add column if not exists disapproval_kind   text,
  add column if not exists disapproval_reason text;

alter table public.newsletter_issues drop constraint if exists newsletter_issues_status_check;
alter table public.newsletter_issues add constraint newsletter_issues_status_check
  check (status in ('draft', 'needs_approval', 'approved', 'scheduled', 'sending', 'sent', 'paused', 'cancelled', 'failed', 'disapproved'));

-- 'delegated' is kept so that older rows still read; it is no longer written.
alter table public.newsletter_issues drop constraint if exists newsletter_issues_approval_kind_check;
alter table public.newsletter_issues add constraint newsletter_issues_approval_kind_check
  check (approval_kind is null or approval_kind in ('clinic', 'delegated', 'martin', 'auto'));

alter table public.newsletter_issues drop constraint if exists newsletter_issues_disapproval_check;
alter table public.newsletter_issues add constraint newsletter_issues_disapproval_check
  check (
    (disapproval_kind is null or disapproval_kind in ('clinic', 'martin'))
    and (disapproval_reason is null or char_length(disapproval_reason) <= 500)
    -- A disapproved issue is recorded as such and holds no send time.
    and (status <> 'disapproved' or (disapproved_at is not null and disapproval_kind is not null and send_at is null))
  );

-- Was: approved/scheduled needed a named approver. Now an issue may be
-- scheduled unchecked. What may never happen is an issue going out without an
-- approval of exactly the version being sent - a person's or the automatic one.
alter table public.newsletter_issues drop constraint if exists newsletter_issues_approved_named;
alter table public.newsletter_issues drop constraint if exists newsletter_issues_sent_approved;
alter table public.newsletter_issues add constraint newsletter_issues_sent_approved
  check (
    (status not in ('sending', 'sent') or (approved_version = version and approval_kind is not null and approved_at is not null))
    and (status <> 'approved' or approved_version = version)
    -- An automatic approval has no person behind it; any other kind has one.
    and (approval_kind is null or approval_kind = 'auto' or approved_by is not null)
  );

-- The clinic's next weekly slot that no other scheduled issue holds, as a UTC
-- instant. The wall clock is the clinic's own: "Tuesday 10:00 in Sofia" stays
-- at 10:00 across daylight saving. Same rule as nextFreeSlot in
-- lib/newsletter/domain.ts; a test keeps the two in step.
create or replace function app.newsletter_next_free_slot(p_org uuid, p_now timestamptz, p_except uuid default null)
returns timestamptz
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  tz   text;
  wd   integer;
  mins integer;
  d    date;
  slot timestamptz;
begin
  select o.timezone into tz from public.organizations o where o.id = p_org;
  select s.weekday, s.send_minutes into wd, mins from public.newsletter_settings s where s.organization_id = p_org;
  tz := coalesce(tz, 'Europe/Sofia');
  wd := coalesce(wd, 2);
  mins := coalesce(mins, 600);
  d := (p_now at time zone tz)::date;
  for i in 0..420 loop
    if extract(isodow from d + i) = wd then
      slot := ((d + i)::timestamp + make_interval(mins => mins)) at time zone tz;
      if slot > p_now and not exists (
        select 1 from public.newsletter_issues x
        where x.organization_id = p_org
          and x.status = 'scheduled'
          and x.send_at is not null
          and (p_except is null or x.id <> p_except)
          and abs(extract(epoch from (x.send_at - slot))) < 21600
      ) then
        return slot;
      end if;
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function app.newsletter_next_free_slot(uuid, timestamptz, uuid) from public;

-- The state machine, replacing the one in 0036.
--
-- Three questions are kept apart: where the issue is (status), whether a
-- person has checked this exact version (approved_version = version), and
-- whether someone said no (status 'disapproved').
create or replace function app.guard_newsletter_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  text_changed boolean;
  approver     text;
begin
  if old.status in ('sent', 'sending') and auth.uid() is not null then
    raise exception 'an issue that is being sent or was sent cannot be changed' using errcode = '42501';
  end if;
  if auth.uid() is not null and new.status is distinct from old.status and new.status in ('sending', 'sent', 'failed') then
    raise exception 'only the worker sends an issue' using errcode = '42501';
  end if;
  -- The article is the library's text. A person changes the clinic's own intro
  -- and sign-off; the article changes by taking the library's current version.
  if auth.uid() is not null and coalesce(current_setting('app.newsletter_adopting', true), '') <> '1'
     and (new.title, new.subject, new.preview, new.body, new.disclaimer, new.sources, new.reviewed_by_name,
          new.master_issue_id, new.master_version, new.number, new.topic, new.locale, new.organization_id)
         is distinct from
         (old.title, old.subject, old.preview, old.body, old.disclaimer, old.sources, old.reviewed_by_name,
          old.master_issue_id, old.master_version, old.number, old.topic, old.locale, old.organization_id) then
    raise exception 'the article is changed in the library, not in the clinic''s copy' using errcode = '42501';
  end if;

  -- Who may say yes or no for this clinic: its own owner or admin, or the
  -- platform admin assigned to it. Null for anyone else.
  if auth.uid() is not null then
    approver := case
      when app.newsletter_owner(new.organization_id) then 'clinic'
      when app.newsletter_assigned(new.organization_id) then 'martin'
      else null
    end;
  end if;

  text_changed := (new.title, new.subject, new.preview, new.intro, new.body, new.disclaimer, new.signoff, new.sources)
    is distinct from (old.title, old.subject, old.preview, old.intro, old.body, old.disclaimer, old.signoff, old.sources);
  if text_changed then
    new.version := old.version + 1;
    -- Whatever was approved was the old wording: the issue is unchecked again.
    -- It keeps a slot it has, and silence will approve it at that slot. A
    -- disapproval is not undone by an edit; a person takes the issue up again.
    new.approved_by := null;
    new.approved_at := null;
    new.approved_version := null;
    new.approval_kind := null;
    if new.status = 'approved' then new.status := 'draft'; end if;
  end if;

  -- A person approves exactly the current version.
  if auth.uid() is not null and new.approved_version is not null
     and (new.approved_version is distinct from old.approved_version or text_changed) then
    if text_changed or new.approved_version <> new.version then
      raise exception 'an approval is of the version on screen' using errcode = '42501';
    end if;
    if approver is null then
      raise exception 'only the clinic or its Clear Advance manager approves an issue' using errcode = '42501';
    end if;
    if old.status = 'disapproved' and new.status = 'disapproved' then
      raise exception 'a disapproved issue is taken up again before it is approved' using errcode = '42501';
    end if;
    new.approved_by := auth.uid();
    new.approved_at := now();
    new.approval_kind := approver;
  elsif auth.uid() is not null and not text_changed
        and (new.approved_by, new.approved_at, new.approval_kind) is distinct from (old.approved_by, old.approved_at, old.approval_kind)
        and new.approved_version is not null then
    raise exception 'an approval is recorded by approving, not by editing it' using errcode = '42501';
  end if;
  -- Clearing an approval by hand clears all of it.
  if new.approved_version is null then
    new.approved_by := null;
    new.approved_at := null;
    new.approval_kind := null;
  end if;

  -- A person disapproves: it holds no time, and it is not approved.
  if new.status = 'disapproved' and old.status <> 'disapproved' then
    if auth.uid() is not null then
      if approver is null then
        raise exception 'only the clinic or its Clear Advance manager disapproves an issue' using errcode = '42501';
      end if;
      new.disapproved_by := auth.uid();
      new.disapproval_kind := approver;
    end if;
    new.disapproved_at := now();
    new.send_at := null;
    new.approved_by := null;
    new.approved_at := null;
    new.approved_version := null;
    new.approval_kind := null;
  end if;
  -- Taking it up again is likewise a person's decision, and starts unchecked.
  if old.status = 'disapproved' and new.status <> 'disapproved' then
    if auth.uid() is not null and approver is null then
      raise exception 'only the clinic or its Clear Advance manager takes up a disapproved issue' using errcode = '42501';
    end if;
    new.disapproved_by := null;
    new.disapproved_at := null;
    new.disapproval_kind := null;
    new.disapproval_reason := null;
    new.approved_by := null;
    new.approved_at := null;
    new.approved_version := null;
    new.approval_kind := null;
  end if;

  if new.status = 'scheduled' and new.send_at is null then
    raise exception 'a scheduled issue needs a time' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Give a clinic its copy of a library article, or bring an unlocked copy up to
-- the library's current text. A NEW copy is given the clinic's next free weekly
-- slot and starts unchecked: from that moment the clinic can read it, approve
-- it or disapprove it, and if nobody does, it goes at that slot.
create or replace function public.newsletter_adopt_master(p_org uuid, p_master uuid, p_signoff text default '')
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.newsletter_master_issues;
  result uuid;
  slot timestamptz;
  tz text;
begin
  if auth.uid() is not null and not (app.newsletter_staff(p_org) or app.is_platform_admin()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into m from public.newsletter_master_issues where id = p_master and editorial_status <> 'retired';
  if not found then
    raise exception 'no such library issue' using errcode = 'P0002';
  end if;
  select o.timezone into tz from public.organizations o where o.id = p_org;
  slot := app.newsletter_next_free_slot(p_org, now());
  perform set_config('app.newsletter_adopting', '1', true);
  insert into public.newsletter_issues as i
    (organization_id, master_issue_id, master_version, reviewed_by_name, number, locale, topic, title, subject, preview, intro, body, sources, disclaimer, signoff,
     status, send_at, timezone)
  values
    (p_org, m.id, m.version, case when m.medical_review_status = 'reviewed' then m.reviewed_by_name end,
     m.number, m.locale, m.topic, m.title, m.subject, m.preview, m.intro, m.body, m.sources, m.disclaimer, left(coalesce(p_signoff, ''), 400),
     case when slot is null then 'draft' else 'scheduled' end, slot, tz)
  on conflict (organization_id, master_issue_id) do update
    set master_version = excluded.master_version, reviewed_by_name = excluded.reviewed_by_name, number = excluded.number,
        topic = excluded.topic, title = excluded.title, subject = excluded.subject, preview = excluded.preview,
        body = excluded.body, sources = excluded.sources, disclaimer = excluded.disclaimer
    where i.status in ('draft', 'needs_approval', 'approved', 'scheduled', 'paused', 'cancelled', 'disapproved')
  returning i.id into result;
  perform set_config('app.newsletter_adopting', '', true);
  if result is null then
    raise exception 'this issue is being sent or was sent and keeps the text it has' using errcode = '42501';
  end if;
  return result;
end;
$$;

revoke all on function public.newsletter_adopt_master(uuid, uuid, text) from public, anon;
grant execute on function public.newsletter_adopt_master(uuid, uuid, text) to authenticated, service_role;

-- Take one due issue for sending - and, if nobody checked it, approve it in the
-- same statement. One UPDATE is the lock: of two workers that see the same
-- issue, one updates it and the other finds nothing, so an issue is approved
-- automatically at most once and the audit row below is written at most once.
--
-- p_auto_window_seconds is how long after its scheduled moment an unchecked
-- issue may still be approved by silence. Past it, the row is not claimed.
create or replace function public.claim_newsletter_issue(p_issue uuid, p_now timestamptz, p_auto_window_seconds integer default 1800)
returns setof public.newsletter_issues
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed public.newsletter_issues;
  was_unchecked boolean;
begin
  select (i.approved_version is distinct from i.version) into was_unchecked
    from public.newsletter_issues i where i.id = p_issue for update;
  if not found then
    return;
  end if;
  update public.newsletter_issues i
     set status = 'sending',
         sending_started_at = p_now,
         approved_version = i.version,
         approved_at = case when was_unchecked then p_now else i.approved_at end,
         approval_kind = case when was_unchecked then 'auto' else i.approval_kind end,
         approved_by = case when was_unchecked then null else i.approved_by end
   where i.id = p_issue
     and i.status = 'scheduled'
     and i.send_at <= p_now
     and (not was_unchecked or p_now - i.send_at <= make_interval(secs => greatest(p_auto_window_seconds, 0)))
  returning i.* into claimed;
  if claimed.id is null then
    return;
  end if;
  if was_unchecked then
    insert into public.newsletter_audit_events (organization_id, actor_user_id, actor_source, action, object_type, object_id, detail)
    values (claimed.organization_id, null, 'system', 'issue.auto_approved', 'issue', claimed.id,
            jsonb_build_object('version', claimed.version, 'send_at', claimed.send_at, 'approved_at', p_now));
  end if;
  return next claimed;
end;
$$;

-- The two-argument form of 0036 is replaced by the one above.
drop function if exists public.claim_newsletter_issue(uuid, timestamptz);
revoke all on function public.claim_newsletter_issue(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.claim_newsletter_issue(uuid, timestamptz, integer) to service_role;

-- ------------------------------------------------------ what the agency sees across clinics
-- Check states per clinic, as counts, and the disapprovals themselves: which
-- article a clinic said no to, when, and the reason it gave. An article's
-- number and title are Clear Advance's own content, and a reason is the
-- clinic's message to Clear Advance; no subscriber is named. For platform
-- admins, assigned or not - the issue itself still needs an assignment to open.
create or replace function public.newsletter_agency_checks()
returns table (
  organization_id       uuid,
  unchecked_scheduled   bigint,
  approved_scheduled    bigint,
  unscheduled           bigint,
  disapproved           bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    o.id,
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status = 'scheduled' and i.approved_version is distinct from i.version),
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status = 'scheduled' and i.approved_version = i.version),
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status in ('draft', 'needs_approval', 'approved', 'paused')),
    (select count(*) from newsletter_issues i where i.organization_id = o.id and i.status = 'disapproved')
  from organizations o
  join newsletter_settings ns on ns.organization_id = o.id and ns.enabled
  where app.is_platform_admin();
$$;

create or replace function public.newsletter_agency_disapprovals()
returns table (
  organization_id    uuid,
  issue_number       integer,
  title              text,
  disapproved_at     timestamptz,
  disapproval_kind   text,
  disapproval_reason text
)
language sql
stable
security definer
set search_path = public
as $$
  select i.organization_id, i.number, i.title, i.disapproved_at, i.disapproval_kind, i.disapproval_reason
  from newsletter_issues i
  where i.status = 'disapproved' and app.is_platform_admin()
  order by i.disapproved_at desc
  limit 500;
$$;

revoke all on function public.newsletter_agency_checks() from public, anon;
revoke all on function public.newsletter_agency_disapprovals() from public, anon;
grant execute on function public.newsletter_agency_checks() to authenticated;
grant execute on function public.newsletter_agency_disapprovals() to authenticated;

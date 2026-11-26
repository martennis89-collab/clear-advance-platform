-- 0039_marketing_integrity.sql - approval, campaign status and import rollback,
-- enforced by the database.
--
-- 0038 let the screens decide three things the owner has since said must be the
-- database's decision (CLAUDE.md, "Unlocked 2026-11-26"):
--
-- 1. An approval is of a particular thing. A creative, brief or offer whose
--    approval-relevant content changes is no longer what was approved, so it
--    loses the approval; an approved creative's FILE cannot be swapped at all
--    (a new file is a new version); "approved by" is whoever was signed in; and
--    an ad records the exact asset version it carries.
-- 2. A campaign made here is published only after approval, and a campaign that
--    was already running at the platform when we first saw it is recorded as
--    externally live and never as internally approved.
-- 3. An import never destroys figures. What it replaces is kept, rolling it back
--    restores what was there, and rolling back an older import never touches
--    figures a newer one owns.
--
-- Every trigger here lets a call with no user (the service role, migrations)
-- through unless the rule is about the data itself rather than about who acts.
-- Re-runnable, as 0034-0038 are.

-- ------------------------------------------------------------------ helpers
-- Which of the named columns differ between two versions of a row. Read
-- through jsonb so that one function serves every table.
create or replace function app.mkt_changed(a jsonb, b jsonb, cols text[])
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(k order by k), '{}'::text[])
  from unnest(cols) k
  where (a -> k) is distinct from (b -> k);
$$;

-- ================================================================ 1. ASSETS
-- What an approval was given to. Changing any of it changes what is being
-- shown to patients, so it is not the approved thing any more. Tags, the
-- favourite flag, the title and the review note are the team's own filing and
-- stay editable.
create or replace function app.mkt_asset_material()
returns text[]
language sql
immutable
as $$
  select array['mime', 'bytes', 'width', 'height', 'duration_s', 'prompt', 'brief_id', 'concept_id', 'angle_id', 'hook_id',
               'kind', 'format', 'rights', 'rights_confirmed', 'contains_patient', 'patient_consent_ref', 'compliance']::text[];
$$;

-- The approval history of each asset. Written by trigger only: a person cannot
-- add an "approved" line to it by hand, and nobody changes or removes one.
create table if not exists public.mkt_asset_approvals (
  id            uuid primary key default gen_random_uuid(),
  asset_id      uuid not null references public.mkt_assets (id) on delete cascade,
  client_id     uuid references public.mkt_clients (id) on delete cascade,
  asset_version integer not null,
  status        text not null check (status in ('approved', 'ready', 'invalidated', 'revoked')),
  -- The file as it was at that moment.
  sha256        text,
  storage_path  text,
  external_url  text,
  -- For an invalidation: which approval-relevant columns changed (names only).
  changed       text[] not null default '{}',
  decided_by    uuid references auth.users (id) on delete set null,
  decided_at    timestamptz not null default now(),
  note          text
);
create index if not exists mkt_asset_approvals_asset_idx on public.mkt_asset_approvals (asset_id, decided_at);

alter table public.mkt_asset_approvals enable row level security;
revoke all on table public.mkt_asset_approvals from anon, authenticated;
drop policy if exists "mkt_asset_approvals read by marketing staff" on public.mkt_asset_approvals;
create policy "mkt_asset_approvals read by marketing staff" on public.mkt_asset_approvals for select to authenticated
  using (app.is_mkt_staff());
grant select on table public.mkt_asset_approvals to authenticated;
grant all on table public.mkt_asset_approvals to service_role;

-- Before the row is written: refuse a swapped file, drop an approval whose
-- content changed, and stamp the approver as the caller. Named so that it runs
-- before mkt_guard_approval and mkt_guard_asset (triggers fire in name order):
-- an approved asset whose rights confirmation is withdrawn is then a draft
-- again, not an error.
create or replace function app.mkt_asset_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  held constant text[] := array['approved', 'ready'];
  changed text[];
begin
  if tg_op = 'UPDATE' and old.status = any (held) then
    if new.storage_path is distinct from old.storage_path
       or new.external_url is distinct from old.external_url
       or new.sha256 is distinct from old.sha256 then
      raise exception 'marketing: this creative is approved, so its file cannot be replaced. Upload a new version instead; the approved one stays as it was approved'
        using errcode = '23514';
    end if;
    changed := app.mkt_changed(to_jsonb(old), to_jsonb(new), app.mkt_asset_material());
    if cardinality(changed) > 0 and new.status = any (held) then
      new.status := 'draft';
      new.approved_by := null;
    end if;
  end if;

  if auth.uid() is not null then
    if new.status = any (held) and (tg_op = 'INSERT' or not (old.status = any (held))) then
      -- Whoever is signed in approved it, whatever the request said.
      new.approved_by := auth.uid();
    elsif tg_op = 'INSERT' then
      new.approved_by := null;
    elsif new.approved_by is distinct from old.approved_by and new.approved_by is not null then
      new.approved_by := old.approved_by;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists mkt_asset_integrity on public.mkt_assets;
create trigger mkt_asset_integrity before insert or update on public.mkt_assets
  for each row execute function app.mkt_asset_integrity();

-- After the row is written: one history line per approval, readiness,
-- invalidation or withdrawal.
create or replace function app.mkt_asset_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  held constant text[] := array['approved', 'ready'];
  kind text;
  changed text[] := '{}';
begin
  if tg_op = 'INSERT' then
    if new.status = any (held) then kind := new.status; end if;
  elsif new.status is distinct from old.status then
    if new.status = any (held) then
      kind := new.status;
    elsif old.status = any (held) then
      changed := app.mkt_changed(to_jsonb(old), to_jsonb(new), app.mkt_asset_material());
      kind := case when cardinality(changed) > 0 then 'invalidated' else 'revoked' end;
    end if;
  end if;
  if kind is null then return null; end if;

  insert into public.mkt_asset_approvals (asset_id, client_id, asset_version, status, sha256, storage_path, external_url, changed, decided_by, note)
  values (new.id, new.client_id, new.version, kind, new.sha256, new.storage_path, new.external_url, changed,
          coalesce(auth.uid(), case when kind in ('approved', 'ready') then new.approved_by end),
          case kind when 'invalidated' then 'approval_relevant_change' end);
  if kind = 'invalidated' then
    insert into public.mkt_activity (actor_id, action, entity_type, entity_id, client_id, detail)
    values (auth.uid(), 'asset.approval_invalidated', 'asset', new.id, new.client_id, jsonb_build_object('fields', to_jsonb(changed), 'version', new.version));
  end if;
  return null;
end;
$$;
drop trigger if exists mkt_asset_history on public.mkt_assets;
create trigger mkt_asset_history after insert or update on public.mkt_assets
  for each row execute function app.mkt_asset_history();

-- Approvals that existed before this migration get their line, once.
insert into public.mkt_asset_approvals (asset_id, client_id, asset_version, status, sha256, storage_path, external_url, decided_by, decided_at, note)
select a.id, a.client_id, a.version, a.status, a.sha256, a.storage_path, a.external_url, a.approved_by, a.updated_at, 'recorded_by_migration_0039'
from public.mkt_assets a
where a.status in ('approved', 'ready')
  and not exists (select 1 from public.mkt_asset_approvals h where h.asset_id = a.id);

-- ----------------------------------------- briefs, offers and the approvers
-- The same two rules for the other approvable records: the approver is the
-- caller, and (for briefs and offers) an approved row whose content changes is
-- a draft again. Argument 0 is the statuses that hold an approval; the rest
-- are the approval-relevant columns. A direct API update cannot keep an
-- approval that editBrief would have dropped.
create or replace function app.mkt_approval_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  held text[] := string_to_array(tg_argv[0], ',');
  material text[] := coalesce(tg_argv[1:tg_nargs - 1], '{}'::text[]);
  changed text[];
begin
  if tg_op = 'UPDATE' and old.status = any (held) and new.status = any (held) and cardinality(material) > 0 then
    changed := app.mkt_changed(to_jsonb(old), to_jsonb(new), material);
    if cardinality(changed) > 0 then
      new.status := 'draft';
      new.approved_by := null;
      insert into public.mkt_activity (actor_id, action, entity_type, entity_id, client_id, detail)
      values (auth.uid(), rtrim(substr(tg_table_name, 5), 's') || '.approval_invalidated', rtrim(substr(tg_table_name, 5), 's'), new.id,
              (to_jsonb(new) ->> 'client_id')::uuid, jsonb_build_object('fields', to_jsonb(changed)));
    end if;
  end if;

  if auth.uid() is not null then
    if new.status = any (held) and (tg_op = 'INSERT' or not (old.status = any (held))) then
      new.approved_by := auth.uid();
    elsif tg_op = 'INSERT' then
      new.approved_by := null;
    elsif new.approved_by is distinct from old.approved_by and new.approved_by is not null then
      new.approved_by := old.approved_by;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists mkt_approval_integrity on public.mkt_briefs;
create trigger mkt_approval_integrity before insert or update on public.mkt_briefs for each row
  execute function app.mkt_approval_integrity('approved', 'content', 'prompt', 'format', 'concept_id', 'angle_id', 'hook_id', 'offer_id');
drop trigger if exists mkt_approval_integrity on public.mkt_offers;
create trigger mkt_approval_integrity before insert or update on public.mkt_offers for each row
  execute function app.mkt_approval_integrity('approved', 'body', 'template_code', 'treatment_id');
drop trigger if exists mkt_approval_integrity on public.mkt_reports;
create trigger mkt_approval_integrity before insert or update on public.mkt_reports for each row
  execute function app.mkt_approval_integrity('approved');
drop trigger if exists mkt_approval_integrity on public.mkt_knowledge;
create trigger mkt_approval_integrity before insert or update on public.mkt_knowledge for each row
  execute function app.mkt_approval_integrity('approved');
drop trigger if exists mkt_approval_integrity on public.mkt_prompts;
create trigger mkt_approval_integrity before insert or update on public.mkt_prompts for each row
  execute function app.mkt_approval_integrity('approved');

-- ---------------------------------------------- ads keep the exact version
alter table public.mkt_ads add column if not exists asset_version integer;
alter table public.mkt_ads add column if not exists asset_sha256 text;

-- Each version of a creative is its own asset row, so the asset id already
-- names one file; the version number and hash make that legible and survive a
-- later change to the asset's metadata.
update public.mkt_ads a set asset_version = s.version, asset_sha256 = s.sha256
from public.mkt_assets s
where s.id = a.asset_id and a.asset_version is null;

create or replace function app.mkt_ad_integrity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  asset record;
  recorded boolean;
begin
  if new.asset_id is null then
    new.asset_version := null;
    new.asset_sha256 := null;
  elsif tg_op = 'INSERT' or new.asset_id is distinct from old.asset_id then
    select s.version, s.sha256, s.status, s.client_id into asset from public.mkt_assets s where s.id = new.asset_id;
    if asset.client_id is not null and asset.client_id is distinct from new.client_id then
      raise exception 'marketing: that creative belongs to another client' using errcode = '23514';
    end if;
    new.asset_version := asset.version;
    new.asset_sha256 := asset.sha256;
    -- An import or a sync records what is already running; a person linking a
    -- creative to a published ad is choosing what patients see.
    -- "Already running" is a fact about the CAMPAIGN, which a person cannot
    -- change: it came from the platform and has not been adopted into the
    -- internal workflow. It is deliberately not read from the ad's own
    -- status_source, which the same person could set in an earlier edit.
    recorded := exists (
      select 1 from public.mkt_campaigns c
      where c.id = new.campaign_id and c.origin = 'external' and c.adopted_at is null
    );
    if auth.uid() is not null and not recorded and new.publication_status = 'published'
       and asset.status not in ('approved', 'ready') then
      raise exception 'marketing: only an approved creative can be put on a published ad. Approve this version first; the ad keeps the version it has until then'
        using errcode = '23514';
    end if;
  elsif auth.uid() is not null then
    -- Stamped from the asset, never typed.
    new.asset_version := old.asset_version;
    new.asset_sha256 := old.asset_sha256;
    -- The other way to the same place: plan an ad with a draft creative, then
    -- mark the ad published. The check belongs at the moment of publication
    -- as much as at the moment of linking.
    if new.publication_status = 'published' and old.publication_status is distinct from 'published'
       and not exists (select 1 from public.mkt_campaigns c
                       where c.id = new.campaign_id and c.origin = 'external' and c.adopted_at is null)
       and (select s.status from public.mkt_assets s where s.id = new.asset_id) not in ('approved', 'ready') then
      raise exception 'marketing: only an approved creative can be put on a published ad. Approve this version first'
        using errcode = '23514';
    end if;
  end if;

  -- Who confirmed a status is whoever is signed in.
  if auth.uid() is not null and new.status_confirmed_by is not null
     and (tg_op = 'INSERT' or new.status_confirmed_by is distinct from old.status_confirmed_by
          or new.status_confirmed_at is distinct from old.status_confirmed_at) then
    new.status_confirmed_by := auth.uid();
    new.status_confirmed_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists mkt_ad_integrity on public.mkt_ads;
create trigger mkt_ad_integrity before insert or update on public.mkt_ads
  for each row execute function app.mkt_ad_integrity();

-- ============================================================= 2. CAMPAIGNS
-- Three separate facts, three columns: where our workflow is (status), where
-- the record came from (origin), and whether a person has looked at a
-- campaign that was already running (review_status, which is not approval).
-- What the platform says is kept as it said it (external_status). Whether it is
-- delivering is derived from its ads (lib/marketing/status.ts) and not stored.
alter table public.mkt_campaigns add column if not exists origin text not null default 'internal';
alter table public.mkt_campaigns add column if not exists review_status text not null default 'not_reviewed';
alter table public.mkt_campaigns add column if not exists reviewed_by uuid references auth.users (id) on delete set null;
alter table public.mkt_campaigns add column if not exists reviewed_at timestamptz;
alter table public.mkt_campaigns add column if not exists external_status text;
alter table public.mkt_campaigns add column if not exists adopted_at timestamptz;

alter table public.mkt_campaigns drop constraint if exists mkt_campaigns_origin_check;
alter table public.mkt_campaigns add constraint mkt_campaigns_origin_check check (origin in ('internal', 'external'));
alter table public.mkt_campaigns drop constraint if exists mkt_campaigns_review_status_check;
alter table public.mkt_campaigns add constraint mkt_campaigns_review_status_check check (review_status in ('not_reviewed', 'reviewed'));

-- The old vocabulary goes; the rows are moved to the new one. Nothing that
-- came from an import or a sync keeps an approval it never had.
drop trigger if exists mkt_campaign_workflow on public.mkt_campaigns;
alter table public.mkt_campaigns drop constraint if exists mkt_campaigns_status_check;

update public.mkt_campaigns set
  origin = 'external',
  external_status = coalesce(external_status, case status when 'live' then 'ACTIVE' when 'paused' then 'PAUSED' else 'unknown' end),
  status = case when status = 'live' then 'published' when status in ('ended', 'archived') then 'archived' else 'paused' end,
  approved_by = null
where data_source in ('import', 'sync') and origin = 'internal';

update public.mkt_campaigns set status = case status
    when 'planned' then 'draft'
    when 'in_review' then 'awaiting_approval'
    when 'ended' then 'archived'
    when 'live' then case when approved_by is not null then 'published' else 'awaiting_approval' end
    else status end
where origin = 'internal' and status in ('planned', 'in_review', 'ended', 'live');

alter table public.mkt_campaigns alter column status set default 'draft';
alter table public.mkt_campaigns add constraint mkt_campaigns_status_check
  check (status in ('draft', 'awaiting_approval', 'approved', 'ready', 'published', 'paused', 'archived'));

-- The generic approval guard knew only "approved/ready/published needs the
-- approve permission", which would also refuse a producer's import of a
-- campaign that is running. The workflow trigger below replaces it here.
drop trigger if exists mkt_guard_approval on public.mkt_campaigns;

create or replace function app.mkt_campaign_workflow()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  recorded boolean := new.data_source in ('import', 'sync');
begin
  if uid is null then return new; end if;

  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') and not app.mkt_can('approve') then
    raise exception 'marketing: approving a campaign needs the approve permission' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    new.review_status := 'not_reviewed';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.adopted_at := null;
    if new.origin = 'external' then
      if not recorded then
        raise exception 'marketing: only an import or a sync records a campaign that already exists at the platform' using errcode = '23514';
      end if;
      if new.approved_by is not null or new.status in ('approved', 'ready') then
        raise exception 'marketing: a campaign that was already running at the platform is recorded as externally live, not as approved' using errcode = '23514';
      end if;
      if new.status not in ('published', 'paused', 'archived') then
        raise exception 'marketing: a campaign that already exists at the platform is recorded as published, paused or archived' using errcode = '23514';
      end if;
    else
      new.approved_by := null;
      if new.status not in ('draft', 'awaiting_approval') then
        raise exception 'marketing: a campaign plan starts as a draft and is published only after approval' using errcode = '23514';
      end if;
    end if;
    return new;
  end if;

  if new.origin is distinct from old.origin then
    raise exception 'marketing: where a campaign came from cannot be changed' using errcode = '23514';
  end if;
  if old.origin = 'external' and not recorded then
    raise exception 'marketing: a campaign recorded from the platform keeps its source' using errcode = '23514';
  end if;
  -- Adoption is the one thing that sets this, below.
  new.adopted_at := old.adopted_at;

  if new.review_status is distinct from old.review_status then
    if old.origin <> 'external' then
      raise exception 'marketing: only a campaign that was already running at the platform is marked as reviewed' using errcode = '23514';
    end if;
    if not app.mkt_can('approve') then
      raise exception 'marketing: recording a review needs the approve permission' using errcode = '42501';
    end if;
    if new.review_status = 'reviewed' then
      new.reviewed_by := uid;
      new.reviewed_at := now();
    else
      new.reviewed_by := null;
      new.reviewed_at := null;
    end if;
  else
    new.reviewed_by := old.reviewed_by;
    new.reviewed_at := old.reviewed_at;
  end if;

  -- External and not adopted: the status follows the platform, and nobody here
  -- approved it.
  if old.origin = 'external' and old.adopted_at is null then
    if new.approved_by is not null then
      raise exception 'marketing: this campaign was already running at the platform and is not internally approved. Adopt it into the workflow to approve it' using errcode = '23514';
    end if;
    if new.status is distinct from old.status then
      if new.status = 'awaiting_approval' then
        new.adopted_at := now();
      elsif new.status in ('paused', 'archived') or (new.status = 'published' and old.status = 'paused') then
        null;
      else
        raise exception 'marketing: a campaign that was already running at the platform can be paused, archived or adopted into the workflow; it cannot become % here', new.status
          using errcode = '23514';
      end if;
    end if;
    return new;
  end if;

  -- Our own workflow (a campaign made here, or one adopted into it).
  if new.status is not distinct from old.status then
    new.approved_by := old.approved_by;
    return new;
  end if;
  if new.status = 'archived' then
    new.approved_by := old.approved_by;
  elsif new.status = 'draft' and old.status in ('awaiting_approval', 'approved', 'ready', 'paused', 'archived') then
    new.approved_by := null;
  elsif new.status = 'awaiting_approval' and old.status = 'draft' then
    new.approved_by := null;
  elsif new.status = 'approved' and old.status = 'awaiting_approval' then
    new.approved_by := uid;
  elsif (new.status = 'ready' and old.status = 'approved')
     or (new.status = 'published' and old.status in ('ready', 'paused'))
     or (new.status = 'paused' and old.status = 'published') then
    new.approved_by := old.approved_by;
    if new.approved_by is null then
      raise exception 'marketing: this campaign has not been approved by an approver, so it cannot be %', new.status using errcode = '23514';
    end if;
  else
    raise exception 'marketing: a campaign that is % cannot become %', replace(old.status, '_', ' '), replace(new.status, '_', ' ') using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger mkt_campaign_workflow before insert or update on public.mkt_campaigns
  for each row execute function app.mkt_campaign_workflow();

-- ====================================================== 3. IMPORT ROLLBACK
alter table public.mkt_imports add column if not exists content_hash text;
alter table public.mkt_imports add column if not exists error text;
alter table public.mkt_imports add column if not exists rows_inserted integer;
alter table public.mkt_imports add column if not exists rows_updated integer;
alter table public.mkt_imports add column if not exists rows_unchanged integer;
alter table public.mkt_imports add column if not exists finished_at timestamptz;
-- 'applying' while its figures are being written, 'failed' when writing them
-- did not complete (and nothing was written).
alter table public.mkt_imports drop constraint if exists mkt_imports_status_check;
alter table public.mkt_imports add constraint mkt_imports_status_check check (status in ('applying', 'done', 'failed', 'rolled_back'));
-- The same file for the same client is applied once. A second attempt finds
-- the first, even when both arrive together.
create unique index if not exists mkt_imports_content_idx on public.mkt_imports (client_id, content_hash)
  where content_hash is not null and status in ('applying', 'done');

-- One row per figure an import wrote, with the figure it replaced. Rollback
-- walks this, newest first. Append-only: rows are added by the import that
-- is being applied, and the only change ever made is by rollback (security
-- definer, below), which passes an older import's "before" on to the newer
-- import that has since replaced the same figure.
create table if not exists public.mkt_performance_changes (
  id             uuid primary key default gen_random_uuid(),
  seq            bigint generated always as identity,
  import_id      uuid not null references public.mkt_imports (id) on delete cascade,
  performance_id uuid not null,
  client_id      uuid not null references public.mkt_clients (id) on delete cascade,
  campaign_id    uuid,
  ad_id          uuid,
  day            date not null,
  action         text not null check (action in ('insert', 'update')),
  before         jsonb,
  after          jsonb not null,
  created_at     timestamptz not null default now()
);
create index if not exists mkt_performance_changes_row_idx on public.mkt_performance_changes (performance_id, seq);
create index if not exists mkt_performance_changes_import_idx on public.mkt_performance_changes (import_id, seq);

alter table public.mkt_performance_changes enable row level security;
revoke all on table public.mkt_performance_changes from anon, authenticated;
drop policy if exists "mkt_performance_changes read by marketing staff" on public.mkt_performance_changes;
create policy "mkt_performance_changes read by marketing staff" on public.mkt_performance_changes for select to authenticated
  using (app.is_mkt_staff());
-- Only for an import of one's own that is being applied right now.
drop policy if exists "mkt_performance_changes added by the import being applied" on public.mkt_performance_changes;
create policy "mkt_performance_changes added by the import being applied" on public.mkt_performance_changes for insert to authenticated
  with check (app.mkt_can('write') and exists (
    select 1 from public.mkt_imports i where i.id = import_id and i.status = 'applying' and i.created_by = auth.uid()));
grant select, insert on table public.mkt_performance_changes to authenticated;
grant all on table public.mkt_performance_changes to service_role;

-- What an import made that nothing has come to depend on: figures (another
-- import's, a sync's or a person's), an experiment variant, a creative, a
-- concept a person assigned to the ad. Shared by a failed apply and a rollback.
create or replace function app.mkt_import_cleanup(p_import uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  delete from public.mkt_ads a
  where a.import_id = p_import
    and a.asset_id is null
    and not exists (select 1 from public.mkt_performance p where p.ad_id = a.id)
    and not exists (select 1 from public.mkt_experiment_variants v where v.ad_id = a.id)
    and not exists (select 1 from public.mkt_activity x where x.entity_type = 'ad' and x.entity_id = a.id and x.action = 'ad.classified');
  delete from public.mkt_campaigns c
  where c.import_id = p_import
    and not exists (select 1 from public.mkt_ads a where a.campaign_id = c.id)
    and not exists (select 1 from public.mkt_performance p where p.campaign_id = c.id)
    and not exists (select 1 from public.mkt_experiments e where e.campaign_id = c.id);
end;
$$;
revoke all on function app.mkt_import_cleanup(uuid) from public, anon;
grant execute on function app.mkt_import_cleanup(uuid) to authenticated, service_role;

-- The figures of one previewed import, written in one transaction. Rows carry
-- resolved ids (campaign_id, ad_id) and the day's figures. security invoker:
-- row level security decides, as it does for every other write here.
--
-- A failure part-way is caught: everything this call wrote is undone by the
-- sub-transaction, the import is marked failed with the error, and the records
-- the import created beforehand are removed if nothing depends on them. The
-- caller is told; the import row is the record of it.
create or replace function public.mkt_apply_performance_import(p_import uuid, p_rows jsonb)
returns table (inserted integer, updated integer, unchanged integer, status text, error text)
language plpgsql
security invoker
set search_path = public
as $$
declare
  imp record;
  r jsonb;
  cur public.mkt_performance%rowtype;
  v_campaign uuid;
  v_ad uuid;
  v_day date;
  v_id uuid;
  fig jsonb;
  n_ins integer := 0;
  n_upd integer := 0;
  n_same integer := 0;
  message text;
begin
  if not app.mkt_can('write') then
    raise exception 'marketing: importing figures needs the write permission' using errcode = '42501';
  end if;
  select i.id, i.client_id, i.kind into imp from public.mkt_imports i where i.id = p_import;
  if imp.id is null or imp.kind <> 'performance' or imp.client_id is null then
    raise exception 'marketing: that import does not exist' using errcode = '23514';
  end if;
  -- Two imports for one client are applied one after the other, never
  -- interleaved, so each one's "before" is what really was there.
  perform pg_advisory_xact_lock(hashtext(imp.client_id::text));
  select i.id, i.client_id, i.status into imp from public.mkt_imports i where i.id = p_import for update;
  if imp.status <> 'applying' then
    raise exception 'marketing: that import has already been applied' using errcode = '23514';
  end if;

  begin
    for r in select x from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x loop
      v_campaign := nullif(r ->> 'campaign_id', '')::uuid;
      v_ad := nullif(r ->> 'ad_id', '')::uuid;
      v_day := (r ->> 'day')::date;
      if v_campaign is null or not exists (select 1 from public.mkt_campaigns c where c.id = v_campaign and c.client_id = imp.client_id) then
        raise exception 'marketing: a row names a campaign that is not this client''s' using errcode = '23514';
      end if;
      if v_ad is not null and not exists (select 1 from public.mkt_ads a where a.id = v_ad and a.client_id = imp.client_id) then
        raise exception 'marketing: a row names an ad that is not this client''s' using errcode = '23514';
      end if;
      fig := jsonb_build_object(
        'campaign_id', v_campaign, 'ad_id', v_ad, 'day', v_day,
        'spend', (r ->> 'spend')::numeric, 'impressions', (r ->> 'impressions')::bigint, 'reach', (r ->> 'reach')::bigint,
        'clicks', (r ->> 'clicks')::bigint, 'landing_views', (r ->> 'landing_views')::bigint, 'platform_leads', (r ->> 'platform_leads')::bigint,
        'source', 'import', 'import_id', p_import);

      if v_ad is not null then
        select * into cur from public.mkt_performance p where p.ad_id = v_ad and p.day = v_day for update;
      else
        select * into cur from public.mkt_performance p where p.campaign_id = v_campaign and p.ad_id is null and p.day = v_day for update;
      end if;

      if not found then
        insert into public.mkt_performance (client_id, campaign_id, ad_id, day, spend, impressions, reach, clicks, landing_views, platform_leads, source, import_id)
        values (imp.client_id, v_campaign, v_ad, v_day, (fig ->> 'spend')::numeric, (fig ->> 'impressions')::bigint, (fig ->> 'reach')::bigint,
                (fig ->> 'clicks')::bigint, (fig ->> 'landing_views')::bigint, (fig ->> 'platform_leads')::bigint, 'import', p_import)
        returning id into v_id;
        insert into public.mkt_performance_changes (import_id, performance_id, client_id, campaign_id, ad_id, day, action, before, after)
        values (p_import, v_id, imp.client_id, v_campaign, v_ad, v_day, 'insert', null, fig);
        n_ins := n_ins + 1;
      else
        -- The figure is replaced even when it is the same, so that this import
        -- owns it: rolling back the earlier one must not take away a day this
        -- file also reported.
        if cur.campaign_id is not distinct from v_campaign and cur.spend = (fig ->> 'spend')::numeric
           and cur.impressions = (fig ->> 'impressions')::bigint and cur.reach is not distinct from (fig ->> 'reach')::bigint
           and cur.clicks = (fig ->> 'clicks')::bigint and cur.landing_views is not distinct from (fig ->> 'landing_views')::bigint
           and cur.platform_leads is not distinct from (fig ->> 'platform_leads')::bigint then
          n_same := n_same + 1;
        else
          n_upd := n_upd + 1;
        end if;
        update public.mkt_performance p set
          campaign_id = v_campaign, spend = (fig ->> 'spend')::numeric, impressions = (fig ->> 'impressions')::bigint,
          reach = (fig ->> 'reach')::bigint, clicks = (fig ->> 'clicks')::bigint, landing_views = (fig ->> 'landing_views')::bigint,
          platform_leads = (fig ->> 'platform_leads')::bigint, source = 'import', import_id = p_import
        where p.id = cur.id;
        insert into public.mkt_performance_changes (import_id, performance_id, client_id, campaign_id, ad_id, day, action, before, after)
        values (p_import, cur.id, imp.client_id, v_campaign, v_ad, v_day, 'update', to_jsonb(cur), fig);
      end if;
    end loop;

    update public.mkt_imports i set status = 'done', rows_inserted = n_ins, rows_updated = n_upd, rows_unchanged = n_same, finished_at = now()
    where i.id = p_import;
  exception when others then
    message := left(regexp_replace(sqlerrm, '^marketing:\s*', ''), 500);
    update public.mkt_imports i set status = 'failed', error = message, rows_inserted = 0, rows_updated = 0, rows_unchanged = 0, finished_at = now()
    where i.id = p_import;
    perform app.mkt_import_cleanup(p_import);
    return query select 0, 0, 0, 'failed'::text, message;
    return;
  end;
  return query select n_ins, n_upd, n_same, 'done'::text, null::text;
end;
$$;
revoke all on function public.mkt_apply_performance_import(uuid, jsonb) from public, anon;
grant execute on function public.mkt_apply_performance_import(uuid, jsonb) to authenticated, service_role;

-- Undo one import, in one transaction. For each figure it wrote, newest first:
-- if no later import still standing has replaced that figure, and no person or
-- sync has since, the figure goes back to what it was (or goes, if the import
-- added it). If a later import has replaced it, the figure is left alone and
-- the later import inherits this one's "before", so that rolling that one back
-- in turn restores what was there before either. Rolling back an older import
-- therefore never changes a newer one's figures.
--
-- security definer, because handing on a "before" is a change to history that
-- no member of staff may make directly; who may roll back is checked here.
create or replace function public.mkt_rollback_import(p_import uuid)
returns table (restored integer, removed integer, kept integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  imp record;
  c record;
  nxt uuid;
  cur public.mkt_performance%rowtype;
  b public.mkt_performance%rowtype;
  n_restored integer := 0;
  n_removed integer := 0;
  n_kept integer := 0;
begin
  if auth.uid() is not null and not app.is_mkt_staff() then
    raise exception 'marketing: that import does not exist' using errcode = '42501';
  end if;
  select i.id, i.client_id, i.created_by into imp from public.mkt_imports i where i.id = p_import;
  if imp.id is null then
    return query select 0, 0, 0;
    return;
  end if;
  if auth.uid() is not null and not (app.mkt_can('write') and (app.mkt_can('approve') or imp.created_by = auth.uid())) then
    raise exception 'marketing: rolling back an import needs the approve permission, or to be the person who ran it' using errcode = '42501';
  end if;
  if imp.client_id is not null then
    perform pg_advisory_xact_lock(hashtext(imp.client_id::text));
  end if;
  select i.id, i.client_id, i.status into imp from public.mkt_imports i where i.id = p_import for update;
  if imp.status = 'rolled_back' then
    return query select 0, 0, 0;
    return;
  end if;

  for c in select * from public.mkt_performance_changes x where x.import_id = p_import order by x.seq desc loop
    select x.id into nxt
    from public.mkt_performance_changes x join public.mkt_imports i on i.id = x.import_id
    where x.performance_id = c.performance_id and x.seq > c.seq and x.import_id <> p_import and i.status <> 'rolled_back'
    order by x.seq
    limit 1;
    if nxt is not null then
      update public.mkt_performance_changes set before = c.before, action = c.action where id = nxt;
      n_kept := n_kept + 1;
      continue;
    end if;

    select * into cur from public.mkt_performance p where p.id = c.performance_id for update;
    if not found then
      continue;
    end if;
    if cur.import_id is distinct from p_import then
      -- A person or a sync has replaced it since. It is theirs now.
      n_kept := n_kept + 1;
      continue;
    end if;
    if c.action = 'insert' or c.before is null then
      delete from public.mkt_performance p where p.id = cur.id;
      n_removed := n_removed + 1;
    else
      b := jsonb_populate_record(null::public.mkt_performance, c.before);
      update public.mkt_performance p set
        campaign_id = b.campaign_id, spend = b.spend, impressions = b.impressions, reach = b.reach, clicks = b.clicks,
        landing_views = b.landing_views, platform_leads = b.platform_leads, source = b.source, import_id = b.import_id
      where p.id = cur.id;
      n_restored := n_restored + 1;
    end if;
  end loop;

  -- A research record someone has since reviewed or built a concept from stays.
  delete from public.mkt_research r where r.import_id = p_import and r.status = 'unreviewed';
  perform app.mkt_import_cleanup(p_import);
  update public.mkt_imports i set status = 'rolled_back', finished_at = coalesce(i.finished_at, now()) where i.id = p_import;
  return query select n_restored, n_removed, n_kept;
end;
$$;
revoke all on function public.mkt_rollback_import(uuid) from public, anon;
grant execute on function public.mkt_rollback_import(uuid) to authenticated, service_role;

-- ====================================================================
-- OPERATIONS: enquiries by day, for the performance charts.
-- (Owned by the "operations" task; re-runnable, nothing else in this block.)
--
-- The same counts as mkt_funnel, grouped by the UTC day each enquiry was
-- created instead of by campaign and ad. A LEAD-COHORT view: a lead created on
-- a day is counted on that day however much later its outcome was recorded.
-- Counts only. No lead id, name, contact detail, note, answer or identifier
-- leaves this function, and a caller who is not marketing staff gets no rows.
create or replace function public.mkt_funnel_daily(p_org uuid, p_from timestamptz, p_to timestamptz)
returns table (
  day date,
  leads bigint, contacted bigint, qualified bigint, booked bigint, attended bigint, won bigint, lost bigint,
  sales_count bigint, sales_minor bigint, currency text)
language sql
stable
security definer
set search_path = public
as $$
  with cohort as (
    select l.id, (l.created_at at time zone 'UTC')::date as day, l.status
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
  select c.day,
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
  group by c.day
  order by c.day;
$$;
revoke all on function public.mkt_funnel_daily(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.mkt_funnel_daily(uuid, timestamptz, timestamptz) to authenticated;
-- ================================================================ end OPERATIONS

-- ============================================ IMPORTS AND EXPORTS (record imports)
-- Owned by the "imports and exports" task, not by the integrity sections above.
-- Record imports (campaigns, ads, creative metadata, research) add records and
-- never change one already on file; each record carries the import's id so a
-- rollback removes only what that import brought in. Re-runnable.

-- An advertisement import is its own kind, so its history and rollback are listed as such.
alter table public.mkt_imports drop constraint if exists mkt_imports_kind_check;
alter table public.mkt_imports add constraint mkt_imports_kind_check
  check (kind in ('performance', 'campaigns', 'ads', 'research', 'creatives'));

-- Creatives brought in by a file. Removed by rolling that import back unless a
-- person has reviewed one, linked it to an ad or an experiment, or versioned it
-- since (lib/marketing/import-records.ts, rollbackRecordImport).
alter table public.mkt_assets add column if not exists import_id uuid references public.mkt_imports (id) on delete set null;
create index if not exists mkt_assets_import_idx on public.mkt_assets (import_id) where import_id is not null;

-- ============================================ PROVIDERS (integrations task)
-- Added by the providers task, after everything above. Re-runnable.
--
-- What Meta last said about an ad, word for word, and when. Kept beside
-- publication_status and the person's confirmation (status_confirmed_by/at)
-- rather than in place of them: whichever is newer decides publication_status
-- (lib/marketing/integrations/meta-sync.ts), and both stay visible.
alter table public.mkt_ads add column if not exists external_status text;
alter table public.mkt_ads add column if not exists external_status_at timestamptz;

-- Per-client switch for the Meta sync. Non-secret, edited by an admin on the
-- Integration Centre; the token itself stays in the deployment environment.
alter table public.mkt_clients add column if not exists meta_sync_enabled boolean not null default true;

-- One request to a creative-generation provider, made by a person from a
-- brief. It records what was asked and what came back; the file itself
-- becomes an mkt_assets row (source 'generated', status 'draft') through the
-- same recordAsset path as a manual upload. Nothing here touches an ad.
create table if not exists public.mkt_generation_jobs (
  id              uuid primary key default gen_random_uuid(),
  brief_id        uuid not null references public.mkt_briefs (id) on delete cascade,
  client_id       uuid not null references public.mkt_clients (id) on delete cascade,
  provider        text not null,
  kind            text not null check (kind in ('image', 'video')),
  model           text not null,
  external_job_id text,
  status          text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  -- Only what the provider itself reported. Empty when it reports nothing.
  cost            jsonb not null default '{}'::jsonb,
  error           text,
  asset_id        uuid references public.mkt_assets (id) on delete set null,
  requested_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists mkt_generation_jobs_brief_idx on public.mkt_generation_jobs (brief_id, created_at desc);
create unique index if not exists mkt_generation_jobs_external_idx on public.mkt_generation_jobs (provider, external_job_id) where external_job_id is not null;

alter table public.mkt_generation_jobs enable row level security;
revoke all on table public.mkt_generation_jobs from anon;
drop policy if exists "mkt_generation_jobs read by marketing staff" on public.mkt_generation_jobs;
create policy "mkt_generation_jobs read by marketing staff" on public.mkt_generation_jobs
  for select to authenticated using (app.is_mkt_staff());
drop policy if exists "mkt_generation_jobs added by marketing writers" on public.mkt_generation_jobs;
create policy "mkt_generation_jobs added by marketing writers" on public.mkt_generation_jobs
  for insert to authenticated with check (app.mkt_can('write'));
drop policy if exists "mkt_generation_jobs changed by marketing writers" on public.mkt_generation_jobs;
create policy "mkt_generation_jobs changed by marketing writers" on public.mkt_generation_jobs
  for update to authenticated using (app.mkt_can('write')) with check (app.mkt_can('write'));
grant select, insert, update on table public.mkt_generation_jobs to authenticated;

-- ==================================================== STRATEGIST (AI model choice)
-- Owned by the "strategist" task. The model the AI strategist uses can be
-- chosen by a marketing admin on /marketing/strategist; the environment
-- (MARKETING_AI_MODEL) decides when this is null. A model NAME only: keys and
-- every other credential stay in the deployment environment. The application
-- checks the value against a conservative pattern; the database checks it too,
-- so a value typed elsewhere cannot carry anything but a name. Re-runnable.
alter table public.mkt_settings add column if not exists ai_model text;
alter table public.mkt_settings drop constraint if exists mkt_settings_ai_model_check;
alter table public.mkt_settings add constraint mkt_settings_ai_model_check
  check (ai_model is null or ai_model ~ '^[a-z][a-z0-9._-]{1,63}$');
-- ================================================================ end STRATEGIST

-- ====================================================================
-- FINAL QA: three permissions the screens enforced and the database did not
-- ====================================================================
-- Found by sending requests straight to the API with a producer's token. Each
-- is now the database's decision, as everything else here is.

-- A connector run is evidence that an integration works. Someone who can only
-- write working records must not be able to invent one. The worker uses the
-- service role and is unaffected.
do $$
begin
  drop policy if exists "mkt_sync_runs added by marketing writers" on public.mkt_sync_runs;
  drop policy if exists "mkt_sync_runs changed by marketing writers" on public.mkt_sync_runs;
  drop policy if exists "mkt_sync_runs removed by marketing writers" on public.mkt_sync_runs;
  drop policy if exists "mkt_sync_runs added by marketing admins" on public.mkt_sync_runs;
  drop policy if exists "mkt_sync_runs changed by marketing admins" on public.mkt_sync_runs;
  drop policy if exists "mkt_sync_runs removed by marketing admins" on public.mkt_sync_runs;
  create policy "mkt_sync_runs added by marketing admins" on public.mkt_sync_runs for insert to authenticated with check (app.mkt_can('admin'));
  create policy "mkt_sync_runs changed by marketing admins" on public.mkt_sync_runs for update to authenticated using (app.mkt_can('admin')) with check (app.mkt_can('admin'));
  create policy "mkt_sync_runs removed by marketing admins" on public.mkt_sync_runs for delete to authenticated using (app.mkt_can('admin'));
end $$;

-- Which ad account a client's figures are read from decides whose spend lands
-- on whose record. Changing it, or switching the sync, is an admin's act. The
-- Higgsfield project link is only a link and stays editable by anyone who writes.
create or replace function app.mkt_guard_client_integration()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and not app.mkt_can('admin')
     and (new.meta_ad_account is distinct from old.meta_ad_account
          or new.meta_page_id is distinct from old.meta_page_id
          or new.meta_sync_enabled is distinct from old.meta_sync_enabled) then
    raise exception 'marketing: changing a client''s ad account, page or sync setting needs the admin permission' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists mkt_clients_guard_integration on public.mkt_clients;
create trigger mkt_clients_guard_integration before update on public.mkt_clients
  for each row execute function app.mkt_guard_client_integration();

-- "Reviewed" removes the "starter - needs review" label that tells a
-- strategist not to rely on a piece of the library yet. That is a judgement,
-- so it needs the permission judgements need.
create or replace function app.mkt_guard_review_state()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and new.review_state = 'reviewed'
     and (tg_op = 'INSERT' or old.review_state is distinct from 'reviewed')
     and not app.mkt_can('approve') then
    raise exception 'marketing: marking this reviewed needs the approve permission' using errcode = '42501';
  end if;
  return new;
end;
$$;
do $$
declare t text;
begin
  foreach t in array array['mkt_angles', 'mkt_concepts', 'mkt_hooks', 'mkt_playbook_items'] loop
    execute format('drop trigger if exists mkt_guard_review_state on public.%I', t);
    execute format('create trigger mkt_guard_review_state before insert or update on public.%I for each row execute function app.mkt_guard_review_state()', t);
  end loop;
end $$;

-- ================================================ SCHEDULED OPERATIONS (scheduler task)
-- Added by the scheduler task, after everything above. Re-runnable.
--
-- mkt_automations was a list of switches. It is now also the schedule: each row
-- is a fixed piece of code (lib/marketing/automations.ts for the rules,
-- lib/marketing/jobs.ts for the jobs) with a switch and WHEN it runs. Not a
-- workflow builder: there is no condition, step or template here, and a row
-- whose code has no function behind it does nothing.
--
--   kind              'rule' (creates tasks/notifications from records) or 'job'
--                     (a sync, a check, the daily reminders).
--   interval_minutes  every N minutes after the last run.
--   daily_at          wall-clock time in `timezone`; with monthly_on, the time on that day.
--   monthly_on        day of the month (a shorter month runs on its last day).
--   requires          the connection that must have been VERIFIED LIVE (an ok live
--                     verify or sync run in mkt_sync_runs, never a fixture run)
--                     before the job may run. Until then it waits and does nothing.
--   locked_until      held while one worker runs the job (mkt_claim_job), so two
--                     overlapping calls cannot run it twice. A crashed run's lock
--                     simply expires.
--   next_due_at       when it runs next, as computed after its last run (lib/marketing/schedule.ts).
--   last_status       'ok' | 'failed' | 'waiting'. last_result holds counts and codes only.
--
-- The schedule columns are filled once, when they are first added, and only where
-- still empty; a re-run never resets what an administrator changed since.
do $$
declare
  first_time boolean := not exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'mkt_automations' and column_name = 'daily_at');
begin
  alter table public.mkt_automations add column if not exists kind text not null default 'rule';
  alter table public.mkt_automations add column if not exists interval_minutes integer;
  alter table public.mkt_automations add column if not exists daily_at time;
  alter table public.mkt_automations add column if not exists monthly_on smallint;
  alter table public.mkt_automations add column if not exists timezone text not null default 'Europe/Sofia';
  alter table public.mkt_automations add column if not exists requires text;
  alter table public.mkt_automations add column if not exists locked_until timestamptz;
  alter table public.mkt_automations add column if not exists next_due_at timestamptz;
  alter table public.mkt_automations add column if not exists last_status text;
  alter table public.mkt_automations add column if not exists last_duration_ms integer;
  if first_time then
    update public.mkt_automations set daily_at = '08:00'
     where code in ('experiment_review_due', 'refresh_opportunities', 'campaign_review_due', 'asset_awaiting_review', 'playbook_update_available', 'sync_failed')
       and interval_minutes is null and daily_at is null and monthly_on is null;
    update public.mkt_automations set monthly_on = 1, daily_at = '08:30'
     where code = 'report_period_ended' and interval_minutes is null and daily_at is null and monthly_on is null;
    -- Daily, so a missed Monday is caught the same day; the rule itself acts only on a Monday.
    update public.mkt_automations set daily_at = '07:30'
     where code = 'weekly_rhythm' and interval_minutes is null and daily_at is null and monthly_on is null;
  end if;
end $$;

alter table public.mkt_automations drop constraint if exists mkt_automations_kind_check;
alter table public.mkt_automations add constraint mkt_automations_kind_check check (kind in ('rule', 'job'));
-- 30 minutes is the floor: the worker is pinged every 15, and nothing here needs more often.
alter table public.mkt_automations drop constraint if exists mkt_automations_interval_check;
alter table public.mkt_automations add constraint mkt_automations_interval_check check (interval_minutes is null or interval_minutes between 30 and 10080);
alter table public.mkt_automations drop constraint if exists mkt_automations_monthly_check;
alter table public.mkt_automations add constraint mkt_automations_monthly_check check (monthly_on is null or monthly_on between 1 and 31);
-- One shape per job: an interval, or a time of day (optionally on one day of the month).
alter table public.mkt_automations drop constraint if exists mkt_automations_shape_check;
alter table public.mkt_automations add constraint mkt_automations_shape_check check (interval_minutes is null or (daily_at is null and monthly_on is null));
alter table public.mkt_automations drop constraint if exists mkt_automations_requires_check;
alter table public.mkt_automations add constraint mkt_automations_requires_check check (requires is null or requires in ('meta', 'ai', 'higgsfield', 'adlibrary'));
alter table public.mkt_automations drop constraint if exists mkt_automations_last_status_check;
alter table public.mkt_automations add constraint mkt_automations_last_status_check check (last_status is null or last_status in ('ok', 'failed', 'waiting'));
alter table public.mkt_automations drop constraint if exists mkt_automations_timezone_check;
alter table public.mkt_automations add constraint mkt_automations_timezone_check check (timezone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$');

-- One switch for all of them. While true the worker runs no job, scheduled or
-- asked for by name, claims nothing and advances nothing; mkt_claim_job refuses
-- too, so no caller can get round it. Changed by a marketing admin (mkt_settings
-- is configuration: the admin policy applies).
alter table public.mkt_settings add column if not exists jobs_paused boolean not null default false;

-- The jobs. Inserted once; a re-run leaves an edited row as it is.
--
-- Meta cadence: every 180 minutes per job, one account read per client, plus a
-- 14-day refresh once a day. We EXPECT that 8 reads a day x N clients is far
-- below Meta's per-ad-account limits, but this is NOT VERIFIED: Meta's rate
-- limiting page could not be read from the environment this was written in
-- (lib/marketing/integrations/meta.ts, META_FACTS). The interval is a setting on
-- the Automations tab, the adapter backs off when Meta says so, and the usage
-- Meta reports is recorded on every run (stats.usage_pct).
insert into public.mkt_automations (code, title, description, kind, interval_minutes, daily_at, monthly_on, requires, enabled) values
  ('meta_sync', 'Meta campaign and performance sync', 'Reads campaigns, ad sets, ads and the recent days of figures for every client with an ad account and sync switched on. Read only.', 'job', 180, null, null, 'meta', true),
  ('meta_refresh_14d', 'Meta 14-day refresh', 'Reads the previous 14 days of figures again, because Meta revises recent days. Read only.', 'job', null, '05:30', null, 'meta', true),
  ('reminders', 'Task and approval reminders', 'One in-app notification a day to each person with overdue or due-today tasks or, for approvers, items awaiting approval. No e-mail.', 'job', null, '08:15', null, null, true),
  ('integration_health', 'Integration health check', 'Runs the read-only verify of each integration whose credentials are set, and records the result. Integrations nobody set up are skipped.', 'job', 360, null, null, null, true),
  ('credential_expiry', 'Credential expiry check', 'Expiry dates are not reported by the provider APIs used here. Notifies marketing admins once a day when an integration''s latest live check failed authentication.', 'job', null, '07:00', null, null, true)
on conflict (code) do nothing;

-- Claim a job for one run: one conditional UPDATE, so of two overlapping workers
-- exactly one gets the row back. The Supabase client cannot express this
-- update-returning race safely, which is why it is a function. security definer
-- so that the caller needs no wider grant; the check inside decides who may: the
-- service role (the scheduled worker) or a marketing admin pressing "Run now".
-- A disabled job cannot be claimed, so it never runs.
create or replace function public.mkt_claim_job(p_code text, p_lock_minutes integer default 15)
returns setof public.mkt_automations
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (coalesce(current_setting('role', true), '') = 'service_role' or (auth.uid() is not null and app.mkt_can('admin'))) then
    raise exception 'marketing: running a job needs the admin permission' using errcode = '42501';
  end if;
  if exists (select 1 from public.mkt_settings where jobs_paused) then
    return;
  end if;
  return query
    update public.mkt_automations
       set locked_until = now() + make_interval(mins => greatest(1, least(coalesce(p_lock_minutes, 15), 120)))
     where code = p_code and enabled and (locked_until is null or locked_until < now())
    returning *;
end;
$$;

-- Record how a claimed run ended and release the lock. p_ran_at is the caller's
-- clock (the instant the schedule was evaluated at); the same people may already
-- edit this row directly, so taking it from them widens nothing.
create or replace function public.mkt_finish_job(p_code text, p_status text, p_result text, p_duration_ms integer, p_next_due timestamptz, p_ran_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not (coalesce(current_setting('role', true), '') = 'service_role' or (auth.uid() is not null and app.mkt_can('admin'))) then
    raise exception 'marketing: running a job needs the admin permission' using errcode = '42501';
  end if;
  if p_status not in ('ok', 'failed') then
    raise exception 'marketing: a finished run is ok or failed' using errcode = '23514';
  end if;
  update public.mkt_automations
     set last_run_at = coalesce(p_ran_at, now()), last_status = p_status, last_result = left(coalesce(p_result, ''), 300),
         last_duration_ms = greatest(0, coalesce(p_duration_ms, 0)), next_due_at = p_next_due, locked_until = null
   where code = p_code;
end;
$$;

revoke all on function public.mkt_claim_job(text, integer) from public, anon;
revoke all on function public.mkt_finish_job(text, text, text, integer, timestamptz, timestamptz) from public, anon;
grant execute on function public.mkt_claim_job(text, integer) to authenticated, service_role;
grant execute on function public.mkt_finish_job(text, text, text, integer, timestamptz, timestamptz) to authenticated, service_role;

-- What pings the worker: pg_cron, which production already runs for delivery
-- (0017). This migration creates only the function it would call, modelled on
-- app.dispatch_from_cron(). It schedules NOTHING: applying it starts no job.
--
-- Switching the schedule on is a deliberate act after the release is deployed
-- and the connections are verified (docs/marketing/RELEASE.md, "Scheduling the
-- worker"): a person stores the URL and the bearer secret in Vault and runs
-- cron.schedule once. Without both secrets the function returns null and sends
-- nothing, so even a scheduled job is inert. A re-run of this migration leaves
-- whatever schedule a person created exactly as it is.
--
-- Where the extensions are absent (the test database, plain local Postgres) the
-- block is a no-op. Dynamic SQL, so that it is not even parsed there.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net')
     and exists (select 1 from pg_namespace where nspname = 'vault') then
    execute $fn$
      create or replace function app.marketing_run_from_cron() returns bigint
      language plpgsql security definer set search_path = public as $body$
      declare endpoint text; token text; request_id bigint;
      begin
        select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'clear_advance_marketing_run_url';
        select decrypted_secret into token from vault.decrypted_secrets where name = 'clear_advance_marketing_run_secret';
        if endpoint is null or token is null then return null; end if;
        if endpoint !~ '^https://' then raise exception 'invalid marketing run URL'; end if;
        -- The worker may run for up to 300 seconds (maxDuration); pg_net waits as long.
        select net.http_post(url := endpoint, headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || token),
          body := '{}'::jsonb, timeout_milliseconds := 300000) into request_id;
        return request_id;
      end $body$;
    $fn$;
    execute 'revoke all on function app.marketing_run_from_cron() from public, anon, authenticated, service_role';
  end if;
end $$;
-- ================================================ end SCHEDULED OPERATIONS

-- 0031_lead_notes.sql - working notes on a lead, kept by the people who ring it.
--
-- An agency that rings new leads before the clinic does needs somewhere to say
-- "tried to call, waiting for a call back" that is not a stage change. The stage
-- says where a lead is; this says what happened on the way there. Several notes
-- accumulate on one lead, newest first, each with who wrote it and when.
--
-- These are the agency's own notes, so they are readable and writable by
-- platform admins only. A clinic user holds the lead page too, and a note like
-- "difficult on the phone" is not something to find out the patient's clinic can
-- read. Widening it later is one policy, not a rewrite.
--
-- Not the "Note from the call" (leads.booking_note): that one is written on
-- purpose for the clinic and goes into their email. Nothing here is ever sent
-- anywhere, to the clinic or to an ad platform.
--
-- Written to be re-runnable (`if not exists`, `drop policy if exists`) for the
-- same reason 0029 is.

create table if not exists public.lead_notes (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  lead_id         uuid not null,
  body            text not null check (char_length(btrim(body)) between 1 and 2000),
  created_by      uuid default auth.uid() references auth.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  -- The lead must belong to the organisation written on the note, so a note can
  -- never be filed under one client's id against another client's lead. The same
  -- composite key appointments use (0004); it also removes notes with their lead.
  constraint lead_notes_lead_organization_fkey
    foreign key (lead_id, organization_id)
    references public.leads (id, organization_id)
    on delete cascade
);

create index if not exists lead_notes_lead_idx
  on public.lead_notes (lead_id, created_at desc);

alter table public.lead_notes enable row level security;

drop policy if exists "lead notes readable by platform admins" on public.lead_notes;
create policy "lead notes readable by platform admins"
  on public.lead_notes for select to authenticated
  using (app.is_platform_admin());

-- Authored as yourself: a note cannot be filed under someone else's name.
drop policy if exists "lead notes writable by platform admins" on public.lead_notes;
create policy "lead notes writable by platform admins"
  on public.lead_notes for insert to authenticated
  with check (app.is_platform_admin() and created_by = auth.uid());

-- Working notes, not a record: a mistyped one can be removed.
drop policy if exists "lead notes removable by platform admins" on public.lead_notes;
create policy "lead notes removable by platform admins"
  on public.lead_notes for delete to authenticated
  using (app.is_platform_admin());

-- No update policy and no update grant: a note is written once.
grant select, insert, delete on table public.lead_notes to authenticated;

comment on table public.lead_notes is
  'Agency working notes on a lead ("tried to call, waiting for a call back"). Platform admins only; never sent to a clinic or an ad platform.';

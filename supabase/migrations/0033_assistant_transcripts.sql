-- 0033_assistant_transcripts.sql
--
-- Conversation records for the chat assistant.
--
-- 0032 stored no message text at all. Martin lifted that on 2026-11-21 (see the
-- unlock note in CLAUDE.md): to judge whether the assistant answers well, and to
-- see what a visitor actually did before an enquiry, the platform operator needs
-- the conversation itself, not a count of its messages.
--
-- What this adds, and the limits it keeps:
--
--   - assistant_events: one row per thing that happened in a session - what the
--     visitor wrote, what the assistant answered, and a closed list of actions
--     (opened the form, sent an enquiry, ...).
--   - Phone numbers and e-mail addresses are removed from visitor text before it
--     gets here (lib/assistant/guard.ts, redactContact). The contact details of
--     someone who enquires live on the lead, where the clinic can see them; a
--     transcript is for the platform operator and has no need of them.
--   - A row dies with its session: the foreign key cascades, so the existing
--     30-day purge of assistant_sessions removes the transcript with it. There is
--     no second retention clock to forget about.
--   - Readable by platform admins only. Not by the clinic's users: this is the
--     operator's view of the pilot, and a visitor may have typed something about
--     their health that the clinic's front desk has no reason to read.
--   - Written only through the two functions below, by the service role. The
--     organisation is read from the session row; a caller cannot name a tenant.

create table if not exists public.assistant_events (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  session_id      uuid not null references public.assistant_sessions (id) on delete cascade,
  created_at      timestamptz not null default now(),
  -- visitor / assistant = one side of a turn, with text. action = something the
  -- visitor did, named from a closed list, with no text.
  kind            text not null check (kind in ('visitor', 'assistant', 'action')),
  name            text check (
    name is null or name in (
      'suggestion_clicked', 'cta_clicked', 'form_opened', 'form_cancelled',
      'lead_submitted', 'lead_failed', 'closed'
    )
  ),
  body            text check (body is null or char_length(body) between 1 and 4000),
  -- Small, enumerated facts about the row (was this an unanswered question, was
  -- the model unavailable). Never free text.
  meta            jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  constraint assistant_events_shape check (
    (kind = 'action' and name is not null and body is null)
    or (kind in ('visitor', 'assistant') and name is null and body is not null)
  )
);

create index if not exists assistant_events_session_idx
  on public.assistant_events (session_id, id);
create index if not exists assistant_events_organization_idx
  on public.assistant_events (organization_id, created_at desc);

alter table public.assistant_events enable row level security;

drop policy if exists "assistant events readable by platform admins" on public.assistant_events;
create policy "assistant events readable by platform admins"
  on public.assistant_events for select to authenticated
  using (app.is_platform_admin());

-- No insert/update/delete policy: nobody edits a conversation record.
grant select on table public.assistant_events to authenticated;

-- A scripted client holding one session token must not be able to fill the table.
-- A real conversation is capped at max_messages_per_session turns (two rows each)
-- plus a handful of actions; this is comfortably above that and far below abuse.
-- ---------------------------------------------------------------- one turn
create or replace function public.assistant_log_turn(
  p_session uuid,
  p_question text,
  p_answer text,
  p_meta jsonb
)
returns table (o_logged boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.assistant_sessions%rowtype;
  existing integer;
begin
  select * into s from public.assistant_sessions where id = p_session;
  if not found then
    return query select false;
    return;
  end if;
  select count(*) into existing from public.assistant_events where session_id = s.id;
  if existing >= 600 then
    return query select false;
    return;
  end if;

  insert into public.assistant_events (organization_id, session_id, kind, body)
  values (s.organization_id, s.id, 'visitor', left(p_question, 4000));
  insert into public.assistant_events (organization_id, session_id, kind, body, meta)
  values (
    s.organization_id, s.id, 'assistant', left(p_answer, 4000),
    case when jsonb_typeof(p_meta) = 'object' then p_meta else '{}'::jsonb end
  );
  return query select true;
end;
$$;

-- -------------------------------------------------------------- one action
create or replace function public.assistant_log_action(
  p_session uuid,
  p_name text,
  p_meta jsonb
)
returns table (o_logged boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  s public.assistant_sessions%rowtype;
  existing integer;
begin
  select * into s from public.assistant_sessions where id = p_session;
  if not found then
    return query select false;
    return;
  end if;
  select count(*) into existing from public.assistant_events where session_id = s.id;
  if existing >= 600 then
    return query select false;
    return;
  end if;

  insert into public.assistant_events (organization_id, session_id, kind, name, meta)
  values (
    s.organization_id, s.id, 'action', p_name,
    case when jsonb_typeof(p_meta) = 'object' then p_meta else '{}'::jsonb end
  );
  return query select true;
end;
$$;

revoke execute on function public.assistant_log_turn(uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.assistant_log_action(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.assistant_log_turn(uuid, text, text, jsonb) to service_role;
grant execute on function public.assistant_log_action(uuid, text, jsonb) to service_role;

comment on table public.assistant_events is
  'What happened in an assistant conversation: visitor text (contact details removed), assistant replies, and named actions. Deleted with its session after 30 days. Platform admins only.';

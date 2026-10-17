-- 0029_clinic_booking_alert.sql — the "ready to book" hand-off to the clinic.
--
-- Where an agency rings new leads before the clinic does, the clinic needs to
-- hear about the ones a person has actually spoken to and confirmed want an
-- appointment, and only those. The signal is the existing Qualified stage; this
-- migration adds the three things the alert needs, nothing else.
--
-- All three columns live on tables that already have RLS and policies, so no
-- policy changes: members still read their own organisation's rows and operators
-- still update their own leads.
--
-- Written to be re-runnable (`if not exists`). Production already held these
-- columns without this migration being recorded, so the first push failed on
-- the first statement and held back everything after it. Nothing changes for a
-- database that has not got them yet.

-- Where the "ready to book" email goes. Separate from notification_email on
-- purpose: that one tells whoever rings first that a lead arrived, this one tells
-- the clinic that a lead is confirmed. Null = no alert is sent.
alter table public.organizations
  add column if not exists booking_alert_email text;

alter table public.leads
  -- What the caller learned that the clinic should know before ringing back
  -- ("prefers afternoons", "asked about financing"). Free text from a person.
  add column if not exists booking_note text,
  -- Set once, the first time the clinic was alerted for this lead. It is what
  -- makes the alert fire once however many times the stage is saved or moved.
  add column if not exists clinic_alerted_at timestamptz;

comment on column public.organizations.booking_alert_email is
  'Clinic address for the one-off "confirmed lead, call to book" email sent when a lead first becomes Qualified. Null disables it.';
comment on column public.leads.booking_note is
  'Note from the qualifying call, included in the clinic alert.';
comment on column public.leads.clinic_alerted_at is
  'When the clinic was alerted that this lead is ready to book. Null = not yet. Cleared only to retry a failed send.';

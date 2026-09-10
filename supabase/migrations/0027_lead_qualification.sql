-- Qualification answers captured by a client's landing-page quiz.
--
-- A flat jsonb map of question id -> chosen value. Written by the ingestion
-- endpoint on insert, and merged on a repeat POST carrying the same event_id,
-- because a page may ask some of its questions after the lead is already saved.
--
-- This is context for the clinic, not measurement. Nothing here is ever sent to
-- an ad platform: lib/delivery/payload.ts builds user_data and attribution from
-- named columns and does not read this one. That separation is deliberate --
-- some of what a dental client asks is health data, and health data must not
-- reach Meta or Google under any circumstances.
--
-- Lawful basis for the sensitive answers is the explicit consent the landing
-- page takes before asking them. The column sits on the lead row, so it
-- inherits the same RLS policies and the same deletion path: an erasure request
-- removes these answers with everything else, with nothing extra to remember.
--
-- Values stay opaque strings. The platform does not model any one client's
-- questionnaire -- it stores what that client's page asked, and the page owns
-- the meaning.
alter table public.leads
  add column if not exists qualification jsonb;

comment on column public.leads.qualification is
  'Landing-page qualification answers, question id -> value. Clinic context only; never sent to ad platforms.';

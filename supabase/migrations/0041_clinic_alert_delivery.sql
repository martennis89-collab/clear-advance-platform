-- 0041_clinic_alert_delivery.sql — did the "ready to book" email reach the clinic?
--
-- Until now the only record of the alert was leads.clinic_alerted_at: the moment
-- the mail provider accepted the message. That says the email was handed over,
-- not that it arrived. Whoever qualifies a lead needs to see the difference,
-- because a bounced alert means the clinic does not know and nobody rings the
-- patient.
--
-- Four columns on a table that already has RLS and policies, so no policy
-- changes: members read their own organisation's rows. The columns are written
-- by the service role only (the send, the provider's webhook, the status check);
-- nothing in the application lets a user set them.
--
-- Not a framework. One alert, one message, one current state. No event log, no
-- per-recipient table, no history of states.
--
-- Additive and re-runnable.

alter table public.leads
  -- The mail provider's id for the alert message. What a delivery event is
  -- matched on; an id we never issued matches nothing.
  add column if not exists clinic_alert_email_id text,
  -- The address the alert was sent to, as it was at that moment. The setting on
  -- the organisation can change later; this says where this one went.
  add column if not exists clinic_alert_to text,
  -- What the provider last told us about the message.
  add column if not exists clinic_alert_status text,
  -- When the provider says that happened (or when we recorded it).
  add column if not exists clinic_alert_status_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'leads_clinic_alert_status_check') then
    alter table public.leads
      add constraint leads_clinic_alert_status_check
      check (clinic_alert_status is null or clinic_alert_status in ('sent', 'delayed', 'delivered', 'opened', 'bounced', 'complained', 'failed'));
  end if;
end $$;

-- A delivery event arrives carrying the provider's message id and nothing else.
create unique index if not exists leads_clinic_alert_email_id_key
  on public.leads (clinic_alert_email_id)
  where clinic_alert_email_id is not null;

comment on column public.leads.clinic_alert_email_id is
  'Mail provider id of the "ready to book" alert sent for this lead. Null = none sent, or sent before delivery tracking existed.';
comment on column public.leads.clinic_alert_to is
  'Address the alert was sent to at the time.';
comment on column public.leads.clinic_alert_status is
  'Last delivery state reported by the mail provider: sent (accepted by the provider), delayed, delivered (accepted by the recipient''s mail server), opened, bounced, complained, failed.';
comment on column public.leads.clinic_alert_status_at is
  'When that state was reached, as reported by the provider.';

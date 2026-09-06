-- Confirming an enquiry to the person who made it.
--
-- The clinic already gets "you have a new lead". The patient gets nothing, which
-- is the wrong way round: they are the one waiting, and silence after a form
-- submission is the moment a lead decides to fill in a competitor's form too.
--
-- The identity is per client and must be the clinic's own. Someone who filled in
-- a form on diamondclinic.bg expects a reply from the clinic, not from an agency
-- they have never heard of. Null means send nothing: a client without a verified
-- sending domain must not have mail sent on their behalf from ours.

alter table public.organizations
  add column if not exists patient_email_from text
    check (patient_email_from is null or patient_email_from ~ '@'),
  -- Replies go to a mailbox the clinic actually reads, which is rarely the same
  -- address a transactional sender is verified for.
  add column if not exists patient_email_reply_to text
    check (patient_email_reply_to is null or patient_email_reply_to ~ '@');

comment on column public.organizations.patient_email_from is
  'From header for mail to patients, e.g. "Diamond Clinic <hello@send.diamondclinic.bg>". Null disables patient email entirely for this client.';

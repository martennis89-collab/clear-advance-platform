-- 0010_destination_types.sql — one client, one destination, two kinds of it.
--
-- V0.6 assumed every client had a Stape container, which made onboarding a
-- client a multi-day job: billing, a container, a GTM server container, a DNS
-- record on someone else's domain. That is the right destination eventually,
-- and it is the only one that keeps ad credentials out of this database. But it
-- cannot be the only way to start.
--
-- So `provider` now means something. 'stape' posts to the client's own
-- container and stores no ad credentials. 'meta_capi' posts straight to Meta's
-- Conversions API and therefore does hold a token.
--
-- That token is the reason for the encryption below. It is scoped to one pixel
-- and can only send events -- it cannot spend money, alter campaigns or read
-- the account -- but it can poison a client's optimisation, so it is never
-- stored in the clear and never leaves the server.

alter table public.integrations
  add column if not exists meta_pixel_id text,
  -- AES-256-GCM, as iv:tag:ciphertext. The key lives in the environment, never
  -- in this database, so a dump on its own decrypts nothing.
  add column if not exists meta_capi_token_encrypted text,
  -- Shown in the admin UI so an operator can tell which token is set without
  -- the value ever being sent back to a browser.
  add column if not exists meta_capi_token_hint text;

alter table public.integrations
  add constraint integrations_provider_check
  check (provider in ('stape', 'meta_capi'));

-- A container destination needs a URL; a Meta destination does not.
alter table public.integrations alter column endpoint_url drop not null;

alter table public.integrations drop constraint if exists integrations_endpoint_url_check;

alter table public.integrations add constraint integrations_endpoint_url_check check (
  endpoint_url is null
  or endpoint_url ~ '^https://'
  or endpoint_url ~ '^http://127\.0\.0\.1(:[0-9]+)?/'
  or endpoint_url ~ '^http://localhost(:[0-9]+)?/'
);

-- Each provider must actually carry what it needs to send anything. Enforced
-- here rather than in the application, because a half-configured destination
-- fails silently at dispatch time, hours later, in a queue nobody is watching.
alter table public.integrations add constraint integrations_provider_complete check (
  (provider = 'stape' and endpoint_url is not null)
  or (provider = 'meta_capi'
      and meta_pixel_id is not null
      and meta_capi_token_encrypted is not null)
);

comment on column public.integrations.meta_capi_token_encrypted is
  'AES-256-GCM ciphertext. Decrypted only in the dispatcher, never returned to a browser.';

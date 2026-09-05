-- An integration endpoint must be HTTPS. Hashed personal data is still personal
-- data, and a bearer secret in a plaintext request is a secret in the clear.
--
-- The one exception is loopback: a stand-in container running on the same
-- machine. Without it the delivery layer cannot be exercised end to end before
-- a client's real container exists, which is how it reached V0.6 unverified.
-- The carve-out cannot be widened by a hostname that merely starts the same
-- way -- 127.0.0.1.example.com does not match, because a port or a path must
-- follow immediately.

alter table integrations drop constraint if exists integrations_endpoint_url_check;

alter table integrations add constraint integrations_endpoint_url_check check (
  endpoint_url ~ '^https://'
  or endpoint_url ~ '^http://127\.0\.0\.1(:[0-9]+)?/'
  or endpoint_url ~ '^http://localhost(:[0-9]+)?/'
);

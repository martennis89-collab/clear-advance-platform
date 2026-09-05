-- Onboarding a client was a set of shell scripts, which does not survive
-- contact with a second client. These policies let the platform console do it.
--
-- They are written as RLS rather than handed to the service-role key on the
-- server, so the database stays the boundary. If the guard in the application
-- were ever wrong, a non-admin still writes nothing.
--
-- `api_keys` is deliberately absent. It has no policy at all and must keep
-- none: a key hash is invisible to every signed-in user, which the isolation
-- suite asserts. Minting one runs through the service role, guarded in the
-- action, and the plaintext is shown once and never stored.

create policy "organizations writable by platform admins"
  on public.organizations for insert to authenticated
  with check (app.is_platform_admin());

create policy "organizations updatable by platform admins"
  on public.organizations for update to authenticated
  using (app.is_platform_admin())
  with check (app.is_platform_admin());

create policy "integrations writable by platform admins"
  on public.integrations for insert to authenticated
  with check (app.is_platform_admin());

create policy "integrations updatable by platform admins"
  on public.integrations for update to authenticated
  using (app.is_platform_admin())
  with check (app.is_platform_admin());

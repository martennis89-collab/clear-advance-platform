-- The database half of GET /api/health.
--
-- The health endpoint is public and must not hold the service-role key just to
-- ask "are you there?". The anonymous role has no table privileges at all
-- (0015), so it cannot probe with a select either. This function is the one
-- thing anon may call: it reads no table and returns true, which proves the
-- app reached Postgres through PostgREST - the same path every page uses.

create or replace function public.health_check()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select now() is not null
$$;

revoke all on function public.health_check() from public;
grant execute on function public.health_check() to anon, authenticated, service_role;

comment on function public.health_check() is
  'Returns true. Called anonymously by GET /api/health to prove the database answers. Reads nothing.';

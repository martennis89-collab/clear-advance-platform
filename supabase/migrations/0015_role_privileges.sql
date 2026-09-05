-- 0015_role_privileges.sql — make API privileges explicit and portable.
--
-- Local Supabase grants common table privileges during bootstrap. A fresh
-- hosted project does not necessarily inherit those grants, so RLS policies
-- alone are insufficient: PostgREST can reject the role before RLS runs.

grant usage on schema public, app to authenticated, service_role;

-- No public browser request talks to PostgREST directly. All unauthenticated
-- ingestion enters through our server route and its service-role client.
revoke all privileges on all tables in schema public from anon;
revoke all privileges on all sequences in schema public from anon;

-- Server-only operations need every table while RLS remains an additional
-- guard for authenticated users.
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;

-- Signed-in users get only the verbs backed by an RLS policy. In particular,
-- api_keys receives no authenticated grant and therefore remains unreadable.
grant select, insert, update on table public.organizations to authenticated;
grant select on table public.profiles to authenticated;
grant select on table public.organization_members to authenticated;
grant select, update on table public.leads to authenticated;
grant select on table public.lead_status_history to authenticated;
grant select, insert, update on table public.appointments to authenticated;
grant select, insert, update, delete on table public.sales to authenticated;
grant select on table public.tracking_events to authenticated;
grant select, insert, update on table public.integrations to authenticated;
grant select on table public.event_deliveries to authenticated;

-- Preserve the same server-only posture for future migrations unless a later
-- migration deliberately grants a narrower authenticated capability.
alter default privileges in schema public
  grant all privileges on tables to service_role;
alter default privileges in schema public
  grant all privileges on sequences to service_role;

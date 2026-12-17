-- TEMPLATE. Not a migration, never applied automatically, never run as-is.
-- Preferred route: the console, /admin/clients/<slug>, "Approved events".
-- Use this only when the console is not available, and only after the client
-- (or Martin, on their behalf) has approved the exact list in writing.
--
-- Replace the slug and the list. Include 'sale' ONLY if the client has approved
-- sending sale amounts to this destination: 'sale' is Purchase and carries the amount.
-- Run inside a transaction and check the row count is 1 before committing.
--
-- The database stamps event_policy_approved_by (the session user; null in the SQL
-- editor, which has no signed-in user) and event_policy_approved_at.

begin;

update public.integrations
set approved_events = array['lead_created','lead_qualified','appointment_booked','appointment_attended']  -- EDIT; add 'sale' only with approval
where organization_id = (select id from public.organizations where slug = 'REPLACE-WITH-SLUG');

-- Expect: 1 row, and the list you intended.
select o.slug, i.approved_events, i.event_policy_approved_at
from public.integrations i join public.organizations o on o.id = i.organization_id
where o.slug = 'REPLACE-WITH-SLUG';

-- commit;   -- uncomment only after checking the output above
rollback;

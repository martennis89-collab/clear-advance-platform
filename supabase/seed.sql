-- Seed data for local development.
--
-- Organisations only. Users are created through the Supabase Auth admin API
-- (`npm run user:create`) because auth.users owns password hashing, and API
-- keys through `npm run key:create` because only their hash is stored.

insert into public.organizations (slug, name, domain, industry, currency, timezone, client_type, locale, default_phone_country)
values
  ('kamborlieva', 'Dr Kamborlieva', 'kamborlieva.bg', 'dental', 'EUR', 'Europe/Sofia', 'lead_generation', 'bg', 'BG')
on conflict (slug) do nothing;

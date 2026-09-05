# Backlog

Open items that are decided but not scheduled, and proposals awaiting review. Only an
item explicitly marked approved may be built; `CLAUDE.md` still governs what is locked.

---

## 1. Capture click identity before production — DONE 2026-09-05

The platform and Kamborlieva landing page now preserve `_fbp`, `_fbc`, `fbclid`,
`gclid`, `gbraid`, `wbraid`, `ttclid`, and `msclkid` only when the visitor has
granted marketing consent. Refusal removes stale identifiers from browser storage and
both API boundaries strip identifiers from typed columns and touch JSON while retaining
ordinary UTM and referrer context.

Raw client IP and user agent are deliberately not stored. Advertising identity is
removed after 90 days by `public.purge_expired_ad_identity`; production must schedule
`npm run attribution:purge` daily. Unit and HTTP ingestion checks cover consent granted,
consent refused, JSON sanitisation, and retention cleanup.

This remains capture-only work. The event engine, Meta/Google outcome delivery, and ROAS
reporting stay locked to their roadmap milestones.

---

## 2. Put `clear-advance-platform` under version control — DONE 2026-09-05

The verified V0.3 baseline is commit `90b256e` on `main`. The mistakenly initialised
empty repository under `Documents/ChatGPT/Clear Advance Dashboard Server Side` is not
the application and should not be used for future work.

## 3. Production deployment

Hosted Supabase project, Vercel deploy, real ingestion API key, `app.clearadvance.bg`
and `api.clearadvance.bg` DNS. Then the cutover check: verify a real submission lands
before Kamborlieva's page is pointed at production.

Prerequisites: merge the landing page's uncommitted work, publish the Bulgarian privacy
notice, schedule the 90-day attribution purge, configure and test Resend, and run the
isolation plus end-to-end ingestion checks against the hosted environment.

## 4. Local Supabase Studio image — RE-PULLED 2026-09-05

The corrupt Studio image was deleted and pulled again
(`ghcr.io/supabase/studio:2026.08.17-sha-0c1da8f`). Not yet proven: the next full
`npx supabase start` (without `-x studio,...`) is the confirmation. If it fails the same
way, the workaround remains
`npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor`.

## 5. Tenant locale and phone-country configuration

Bulgarian UI shipped in V0.3 for client #1, but the shared `/o/[org]` application and
notification template now assume every future client reads Bulgarian. Lead validation
also accepts only Bulgarian phone numbers, while organisation defaults assume dental,
EUR and Europe/Sofia.

Before client #2: add organisation locale and default phone country, validate with those
values after resolving the API key, localise client-facing copy and notification
templates, and remove country/industry/currency defaults that can silently create a
misconfigured tenant.

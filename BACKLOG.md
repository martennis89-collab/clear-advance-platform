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

## 3. Stape container for Kamborlieva — BLOCKED

See `STAPE.md` for the full runbook and what I found in the account (EU region, no
containers, no billing info). Blocked on two things only Martin can unblock: billing
information in Stape, and DNS access to `diamondclinic.bg` for the container's
first-party subdomain. Doing it before the domain exists produces third-party cookies
and has to be redone.

Key finding: use an **sGTM container**, not the Meta CAPI Gateway. The gateway is
Meta-only and driven by browser pixel events, so it cannot carry `appointment_attended`
or `sale`.

## 4. Machine verification blocked by a full disk — PARTLY FIXED 2026-09-05

`C:` reached **0 bytes free** (457.7 GB used), which is what has been crashing Docker
Desktop all day — including the "corrupt" Supabase Studio image, which was really an
interrupted pull. Clearing the npm cache recovered 2.4 GB and unblocked `npm`, but
Docker's engine is still returning 500s and the local Supabase stack will not start.

Consequently **`npm run verify:isolation`, `npm run verify:ingestion` and
`npm run verify:delivery` have not been run against V0.6.** The unit tests (13) pass,
typecheck and production build are clean, but the database-backed checks are pending.

Largest consumers measured: Docker 39.1 GB, Chrome 7.6 GB, npm cache 3.1 GB (cleared),
Temp 1.2 GB, all `node_modules` together only 2.6 GB. Docker is the target — but a
blanket `docker system prune -a --volumes` would destroy the `fieldmind-*` and `clone-*`
volumes, which look like other live projects. Prune deliberately, not broadly.

## 5. Production deployment

Hosted Supabase project, Vercel deploy, real ingestion API key, `app.clearadvance.bg`
and `api.clearadvance.bg` DNS. Then the cutover check: verify a real submission lands
before Kamborlieva's page is pointed at production.

Prerequisites: merge the landing page's uncommitted work, publish the Bulgarian privacy
notice, schedule the 90-day attribution purge, configure and test Resend, and run the
isolation plus end-to-end ingestion checks against the hosted environment.

## 6. Local Supabase Studio image — RE-PULLED 2026-09-05

The corrupt Studio image was deleted and pulled again
(`ghcr.io/supabase/studio:2026.08.17-sha-0c1da8f`). Not yet proven: the next full
`npx supabase start` (without `-x studio,...`) is the confirmation. If it fails the same
way, the workaround remains
`npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor`.

## 7. Tenant locale and phone-country configuration

Bulgarian UI shipped in V0.3 for client #1, but the shared `/o/[org]` application and
notification template now assume every future client reads Bulgarian. Lead validation
also accepts only Bulgarian phone numbers, while organisation defaults assume dental,
EUR and Europe/Sofia.

Before client #2: add organisation locale and default phone country, validate with those
values after resolving the API key, localise client-facing copy and notification
templates, and remove country/industry/currency defaults that can silently create a
misconfigured tenant.

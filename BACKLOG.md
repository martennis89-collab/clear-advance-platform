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

The 90-day deletion rule remains in force now that outcome delivery exists.

---

## 2. Put `clear-advance-platform` under version control — DONE 2026-09-05

The verified V0.3 baseline is commit `90b256e` on `main`. The mistakenly initialised
empty repository under `Documents/ChatGPT/Clear Advance Dashboard Server Side` is not
the application and should not be used for future work.

## 3. Stape container for Kamborlieva — IN PROGRESS

The EU South container exists on the Free plan and `t.diamondclinic.bg` is registered
with Stape. It is waiting for the DNS CNAME and a Google Tag Manager server-container
configuration. See `STAPE.md` for the exact record and remaining sequence.

Key finding: use an **sGTM container**, not the Meta CAPI Gateway. The gateway is
Meta-only and driven by browser pixel events, so it cannot carry `appointment_attended`
or `sale`.

## 4. Machine verification blocked by a full disk — RESOLVED 2026-09-05

`C:` reached **0 bytes free** (457.7 GB used), which is what had been crashing Docker
Desktop all day, including the "corrupt" Supabase Studio image, which was really an
interrupted pull. Space has since been reclaimed (113 GB free) and the full verification
suite now runs: unit 27/27, isolation 32/32, ingestion 8/8, delivery 37/37.

Worth knowing if it recurs: Docker was the largest consumer at 39.1 GB, then Chrome at
7.6 GB and the npm cache at 3.1 GB. All `node_modules` in `Documents` together came to
only 2.6 GB, so they are not the place to look. A blanket
`docker system prune -a --volumes` would destroy the `fieldmind-*` and `clone-*`
volumes, which belong to other live projects — prune deliberately, not broadly.

## 5. Production deployment

Hosted Supabase project, Vercel deploy, real ingestion API key, `app.clearadvance.bg`
and `api.clearadvance.bg` DNS. Then the cutover check: verify a real submission lands
before Kamborlieva's page is pointed at production.

Prerequisites: merge the landing page's uncommitted work, publish the Bulgarian privacy
notice, schedule dispatch plus the 90-day attribution purge, configure and test Resend,
and run isolation, ingestion, and delivery checks against the hosted environment.

Before campaigns optimize against the new stream, use Meta Events Manager Test Events
with the real Kamborlieva pixel and verify receipt of `Lead`, `QualifiedLead`,
`Schedule`, `AppointmentAttended`, and `Purchase`; then clear test mode, resolve
every Diagnostics warning, inspect Event Match Quality, and configure the
campaign/custom conversions to optimize for the intended outcome. The local suite
proves routing and payload shape but cannot prove acceptance by a production pixel that
is not connected locally.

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

## 8. Ecommerce event-source connections — APPROVED, AFTER KAMBORLIEVA CUTOVER

Clear Advance must support ecommerce clients without taking over or continuously
maintaining their websites. The client gives us access to the system that proves an
order happened and to their Meta destination; Clear Advance verifies the source,
records the fact, and reliably sends the correct conversion to that client's pixel.

This work starts only after Dr Kamborlieva's production cutover and the checks in item
5 are complete. It also depends on the client-generalisation work in item 7. Build:

- an ecommerce client type and explicit industry selection;
- tenant-scoped `commerce_connections` for Stripe, Shopify, WooCommerce, Tradefy and
  signed custom webhooks;
- an immutable, tenant-scoped order/conversion fact table;
- database-triggered `Purchase` events derived from those facts -- never an endpoint
  that writes or invents tracking events directly;
- provider signature verification;
- order-level idempotency using the provider event id and order id;
- Supabase Cron-backed delivery retries, so reliability does not depend on Vercel
  Hobby cron support;
- console health for received, delivered, failed and manually replayable events; and
- ecommerce-specific onboarding instead of "landing-page configuration".

Interim production fallback: Vercel Hobby runs the delivery queue once daily at
02:07 UTC. New landing-page leads still dispatch immediately; Supabase Cron must
replace the daily retry before ecommerce connections or higher event volume go live.

For each client, Clear Advance should become the only server-side `Purchase` sender
after Test Events verification. Existing browser pixel funnel events may remain on the
client's site, but duplicate server senders must be disabled or share the same Meta
event id.

Iliana Stoykova's currently minted landing-page API key must not be placed in her
frontend. Leave it unused or revoke it; ecommerce sources will use their own verified
connection and signing secret.

The product boundary remains: **clients give us access to their order source and Meta
destination; Clear Advance reliably sends the right conversion to the right client's
pixel without managing their website.**

### Next-chat handoff — ecommerce platform

Objective: implement the first complete ecommerce path without requiring access to, or
ongoing management of, the client's storefront. Start with one provider (Stripe is the
preferred first vertical slice), but keep the connection and order-fact contracts
provider-neutral.

Non-negotiable architecture and isolation rules:

- resolve the tenant and Meta destination from the authenticated `commerce_connection`;
  never trust an organisation, pixel, or account id supplied in a webhook body;
- verify the provider signature against that connection's encrypted secret before any
  data is accepted, and reject stale signed requests where the provider supports it;
- upsert one immutable order/conversion fact using provider event id plus provider order
  id for idempotency; an endpoint must never insert a Meta tracking event directly;
- let a database trigger derive the tenant-scoped `Purchase` event and delivery job;
- store source timestamps as UTC/RFC 3339; use organisation timezone only for values
  manually entered by an operator;
- reject or quarantine future timestamps and facts outside Meta's accepted event-time
  window instead of retrying them indefinitely;
- corrections must preserve history: void or supersede the original fact and create a
  corrected fact/event with its own idempotency identity; never edit a delivered fact;
- send `Purchase` with an ISO currency, value, event time, order id, stable event id,
  and the strongest legitimately available hashed match data;
- never allow one tenant's connection, fact, delivery, replay action, secret, or Meta
  response to be read or used by another tenant, including through service-role code;
  automated isolation tests must prove this; and
- make Clear Advance the sole server-side `Purchase` sender after Test Events confirms
  the integration, or deliberately share event ids with any unavoidable duplicate.

First implementation slice:

1. Add ecommerce client type and onboarding, then create a Stripe connection whose
   signing secret and Meta destination are scoped to Iliana's organisation.
2. Receive and verify a Stripe completed-payment webhook; store its immutable order
   fact, including value, currency, source customer identifiers and timestamps.
3. Derive and immediately dispatch one Meta `Purchase`; retry transient failures with
   Supabase Cron and classify permanent failures for review instead of blind retry.
4. Show connection health plus received, delivered, permanently failed and replayable
   events in the console. Replays must reuse the original event id.
5. Add Shopify, WooCommerce, Tradefy and signed custom webhooks only after this vertical
   slice passes the same contract and isolation suite.

Definition of done: duplicate provider delivery produces one order fact and one Meta
event; a forged signature stores nothing; cross-tenant ids cannot redirect or expose
data; a valid purchase appears in the correct client's Meta Test Events with the right
value/currency and match data; transient failures recover automatically; permanent
failures are actionable in the console; and no ecommerce secret or Clear Advance API
key is exposed to the storefront browser.

## Marketing OS: found in use

Feature freeze from release for 30 days (`docs/marketing/OPERATIONS.md`, section 3).
Improvements that real use turns up are listed here, one line each with the date and who
raised it, and are not built during the freeze. Defects are fixed, not listed.

Deferred by agreement before release, to be reconsidered only if use shows a need: dark
mode, drag and drop, semantic search, a custom automation builder, creative collections,
public report links, writes to Meta, further playbook expansion, deeper statistical
modelling, UI customisation, provider webhooks.

| Date | Raised by | What |
|---|---|---|

# Clear Advance — System Overview

> A single, self-contained reference for what Clear Advance is, how it is
> structured, and how it works. Written to be read by both engineers and
> machines (LLMs, agents). If this document and the code disagree, the code and
> the numbered `supabase/migrations/` win — treat the "Source of truth" links in
> each section as authoritative.

```yaml
document:
  title: Clear Advance — System Overview
  status: living
  last_reviewed: 2026-09-11
  audience: [engineers, ai-agents, technical-onboarding]
  scope: platform + surrounding ecosystem (agency, client landing pages, clients)
subject:
  name: Clear Advance Platform
  kind: multi-tenant SaaS (lead + conversion-measurement infrastructure)
  primary_repo: clear-advance-platform
  repo_remote: https://github.com/martennis89-collab/clear-advance-platform
  runtime: Next.js 16 (App Router) on Vercel + Supabase (Postgres/Auth/RLS)
  app_domain_documented: app.clearadvance.bg        # ARCHITECTURE.md
  api_domain_seen_in_clients: https://api.clearadvance.eu   # client env (verify which is canonical)
  current_scope: V0.1–V0.8 (maintenance + production hardening)
```

---

## 1. What Clear Advance is

**Clear Advance** is a lead-generation and marketing operation run by
**ClearAdvance Marketing** (trading in Bulgaria; Meta business name
"ClearAdvance Marketing BG"). It runs paid social campaigns (mostly Meta) for
local service businesses — primarily Bulgarian dental clinics — builds their
landing pages, and measures the results.

**Clear Advance Platform** (this repo) is the software backbone of that
operation: **multi-tenant lead and measurement infrastructure**. It:

1. **Receives leads** from many separate client websites through one
   authenticated API.
2. **Records the real offline journey** of each lead — contacted → qualified →
   booked → attended → won — as a lightweight CRM.
3. **Returns consented conversion outcomes to advertising platforms** (Meta
   today; Google/GA4 planned) so campaigns can be optimised on *patients and
   sales*, not on cheap form-fills.

### The core idea (read this before judging any change)

> A browser pixel can only see `lead_created`. Everything that actually matters
> to a clinic — the lead was **qualified**, an appointment was **booked**, the
> patient **attended**, the case was **won** — happens offline, days or weeks
> later, where Meta and Google are blind.
>
> The CRM is **not the product**. It is the apparatus that produces a
> trustworthy stream of those later conversion events. Judge any proposal by
> whether it improves what we can eventually send back to an ad platform as
> fact.

*Source of truth: `PRODUCT.md`, `CLAUDE.md` ("Why the pipeline exists"),
`ARCHITECTURE.md`.*

---

## 2. System context (the ecosystem)

```
                        ClearAdvance Marketing (the agency)
                                     │ runs Meta ad campaigns for clients
                                     ▼
   ┌──────────────────────┐   POST /api/v1/leads    ┌───────────────────────────┐
   │ CLIENT LANDING PAGES │  ───────────────────▶   │  CLEAR ADVANCE PLATFORM    │
   │  (one repo each,     │   Bearer ca_sk_...      │  (this repo, one deploy)   │
   │   "dumb on purpose") │                         │                           │
   │  - kamborlieva-lp    │   GET /api/v1/config    │  • Ingestion API          │
   │  - anton-petev-...   │  ◀───────────────────   │  • Postgres (Supabase)    │
   └──────────────────────┘   { meta_pixel_id }     │  • CRM pipeline           │
                                                    │  • Event engine          │
   ┌──────────────────────┐   POST /api/v1/outcomes │  • Delivery queue         │
   │ CLINIC / SHOP        │  ───────────────────▶   │  • Master + client console│
   │ BACK-OFFICE SYSTEMS  │   POST /api/v1/commerce  └────────────┬──────────────┘
   │ (e.g. Zubite, Shopify│                                       │ hashed events
   │  backend, Stripe)    │                                       ▼
   └──────────────────────┘                          Meta CAPI (direct)  /  Stape sGTM container
                                                                        │
                                                                        ▼
                                                                 Meta / Google
```

**The important inversion:** landing pages never talk to Meta, Google or Stape.
They talk only to Clear Advance. Adding a fourth ad platform later changes *one*
codebase, not seven websites.

### Actors

| Actor | Interface | Auth | Sees / can do |
|---|---|---|---|
| Clear Advance staff ("Martin") | `/admin` (English) | Supabase Auth + `profiles.is_platform_admin` | Every client; onboarding; destinations; erasure |
| Client owner / staff (e.g. a clinic) | `/o/<slug>` (Bulgarian, or `locale`) | Supabase Auth + `organization_members` row | Their own organisation only |
| Client landing page (machine) | `POST /api/v1/leads`, `GET /api/v1/config` | `Authorization: Bearer ca_sk_...` | Write leads; read its own public pixel id |
| Client back-office (machine) | `POST /api/v1/outcomes`, `POST /api/v1/commerce/<id>` | Ingestion key / HMAC signature | Report appointments, sales, paid orders |
| Vercel Cron / DB cron | `GET`/`POST /api/v1/dispatch`, purge route | `CRON_SECRET` / `DISPATCH_SECRET` | Drain delivery queue; purge expired ad identity |

---

## 3. Repository map

The platform is **one deployable**. Client-facing sites live in their own repos.

| Repo (under `~/Documents/GitHub/`) | Role | Stack | Notes |
|---|---|---|---|
| **`clear-advance-platform`** | The platform (this doc's subject) | Next.js 16, Supabase, Vercel | All intelligence lives here |
| `kamborlieva-lp` | Landing page — **client #1**, Dr Kamborlieva / Diamond Dental Clinic | Next.js | Reference implementation of the "dumb landing page" contract |
| `clear-advance-leadgen-completion` | Lead-gen completion work (branch `codex/leadgen-completion` also exists here) | — | Not inspected for this document |
| `anton-petev-dental-center` (also under `~/Documents/ClearAdvance Marketing/Anton Petev Dental Centre/work`) | Landing page — client, Anton Petev Dental Centre, Haskovo | Create React App (Yarn Classic) + FastAPI/Mongo | Migrated off Emergent → Vercel + Render + Atlas; forwards leads to Clear Advance. See its `MIGRATION.md` |

### Inside `clear-advance-platform`

```
app/                        Next.js App Router
  page.tsx                  "/" → redirects to /login, /admin, or /o/<slug>
  login/  no-access/        auth entry points (invite-only; no public signup)
  admin/                    MASTER CONSOLE (Clear Advance staff, English)
    page.tsx                every client + lead/booked/won tallies + revenue
    clients/new/            onboarding form (V0.7)
    clients/[slug]/         one client: settings, destination, API keys, commerce, erasure
    clients/actions.ts      server actions: createOrganization / createMetaClient ...
    clients/commerce-actions.ts
  o/[org]/                  CLIENT CONSOLE (org members, Bulgarian)
    page.tsx                the funnel (or CommerceOrders for ecommerce clients)
    leads/  leads/[id]/     lead list + detail + status/appointment/sale actions
  api/
    health/route.ts         GET → {ok:true}
    v1/leads/route.ts       ★ the one door in: POST a lead
    v1/config/route.ts      GET public browser config (pixel id) for a landing page
    v1/outcomes/route.ts    POST appointment/sale from a client's own software
    v1/commerce/[connection]/route.ts   POST a verified paid order (HMAC-signed)
    v1/dispatch/route.ts    GET (Vercel Cron) / POST (DISPATCH_SECRET) → drain delivery queue
    v1/maintenance/purge-attribution/route.ts   scheduled 90-day ad-identity purge

lib/
  supabase/{server,client,admin}.ts   three clients, used deliberately (see §5)
  auth.ts                  route guards (UX only — RLS is the real boundary)
  validate.ts              inbound lead validation + BG phone → E.164
  ingest/{apiKeys,rateLimit,outcome}.ts
  pipeline.ts  events.ts   the 6-stage pipeline and the 5-event stream, named once
  delivery/{dispatch,meta,payload}.ts   the delivery worker + Meta CAPI shaping + PII hashing
  crypto.ts                AES-256-GCM for the one secret the DB may hold (Meta CAPI token)
  notify.ts                "you have a new lead" email (Resend, env-gated)
  patient-email.ts         lead confirmation email to the patient
  commerce/{stripe,direct,receive}.ts   ecommerce ingestion
  money.ts                 integer minor units only, never a float

supabase/migrations/       0001 … 0027, numbered, additive, replayable (schema source of truth)
scripts/                   *.mjs helpers: user:create, key:create, verify:*, dispatch, purge
tests/                     node:test suites (validate, meta, payload, money, erasure, commerce, …)
proxy.ts                   Next 16 "middleware": only refreshes the Supabase session cookie
```

Root docs: `README.md` (setup), `CLAUDE.md` (rules for agents), `ARCHITECTURE.md`
(target picture + version map), `PRODUCT.md` (product contract + drift test),
`ROADMAP.md` (milestones), `BACKLOG.md` (decided-but-unscheduled), `ECOMMERCE.md`
/ `ECOMMERCE-PILOT-PLAN.md`, `STAPE.md`, `LEADGEN-ZUBITE-AUDIT.md`.

---

## 4. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Web framework | **Next.js 16.3.4**, App Router, React 19, TypeScript | *Not* the Next.js in most training data: middleware is `proxy.ts`; `cookies()`, `params`, `searchParams` are async. React Compiler is on. Read `node_modules/next/dist/docs/` before writing routing code. |
| Styling | Tailwind CSS 4 | |
| Hosting | **Vercel**, one deployable | `next.config.ts` caps build workers at 4 (memory). |
| Database | **Supabase** = Postgres + Auth + Row Level Security | One project, one database for **all** tenants. |
| Auth | Supabase Auth, **invite-only** | No public signup until the product is sold self-serve. |
| Payments (ecommerce) | Stripe SDK + a provider-agnostic `direct` connector | |
| Phone parsing | `libphonenumber-js` | Server re-validates; a landing page is not trusted. |
| Email | Resend (HTTP API) | Env-gated; unconfigured = log and carry on. |
| Scheduled work | Vercel Cron + a Postgres `cron.job` (`pg_cron` + `pg_net` + Vault) | See §12 / §17. |
| Tests | `node:test` via `tsx`, plus `pglite` for DB-level tests | `npm test`, `npm run verify:*`. |

---

## 5. Architecture

### 5.1 Deployment topology

```
Browser ──▶ app.clearadvance.bg            Vercel (Next.js, SSR + API routes)
                 │
                 ├── Server Components / Server Actions ──▶ Supabase (RLS, as the signed-in user)
                 ├── /api/v1/*  (machine callers)        ──▶ Supabase (service role, tenant from key)
                 └── /api/v1/dispatch (cron)             ──▶ Meta Graph API  /  client's Stape container

Supabase project
   ├── Postgres  (all tenants, RLS-isolated)
   ├── Auth      (invite-only users)
   ├── Vault     (clear_advance_dispatch_url / _secret for the DB cron)
   └── cron.job  "clear-advance-delivery"  → net.http_post → /api/v1/dispatch (POST, DISPATCH_SECRET)
```

### 5.2 The three Supabase clients (choose deliberately)

*Source of truth: `lib/supabase/`, `CLAUDE.md`.*

| Client | Key | RLS | Use for |
|---|---|---|---|
| `lib/supabase/server.ts` | anon, acting as signed-in user | **enforced** | **Default.** All console pages and server actions. |
| `lib/supabase/client.ts` | anon, browser | **enforced** | Browser components. |
| `lib/supabase/admin.ts` | **service role** | **bypassed** | Ingestion API routes and `scripts/` **only**. The single file allowed to read `SUPABASE_SERVICE_ROLE_KEY` in the app runtime. Never imported under a `"use client"` boundary or exposed via `NEXT_PUBLIC_*`. |

### 5.3 Isolation model — RLS is the boundary

- **Every tenant-scoped table carries `organization_id`.** No exceptions.
- **Postgres RLS is what stops a cross-tenant leak**, not application `if`
  statements. `lib/auth.ts` guards exist only to route the right person to the
  right page; every query they run is *also* RLS-filtered, so a wrong guard
  still returns zero rows.
- Any new table gets RLS enabled and policies written **in the same migration**
  that creates it.
- `profiles.is_platform_admin` (set by SQL only) is the cross-org read grant for
  Clear Advance staff.
- `api_keys` has RLS enabled with **zero policies** — not even a platform admin
  reads key hashes through the browser client. Service role only.

---

## 6. Data model

*Source of truth: `supabase/migrations/0001_…`–`0027_…`; row shapes in `lib/types.ts`.*

```
organizations                         one row per client (tenant)
  slug, name, domain, client_type ('lead_generation' | 'ecommerce'),
  locale ('bg'|'en'), default_phone_country, industry, currency, timezone,
  status ('active'|'paused'|'archived'), notification_email,
  patient_email_from, patient_email_reply_to
  │
  ├── organization_members   (user_id, role: owner|admin|member|viewer)
  ├── api_keys               (name, key_prefix, key_hash = SHA-256, last_used_at, revoked_at)
  │
  ├── leads                                                        ← "where the money starts"
  │     name, phone_e164, email, consent_privacy, consent_marketing,
  │     status (pipeline enum), source, event_id (dedupe + pixel dedupe),
  │     landing_page, referrer, first_touch jsonb, last_touch jsonb,
  │     utm_* / campaign_id / adset_id / ad_id           (lifted from last_touch)
  │     fbclid gclid wbraid gbraid fbp fbc               (only if consent_marketing; purged after 90d)
  │     qualification jsonb   (landing-page quiz answers; clinic context only, NEVER sent onward)
  │     is_test               (recorded at ingestion from the destination's test_mode, never revisited)
  │     source_system, source_lead_id   (when another system owns the enquiry)
  │     │
  │     ├── lead_status_history   (from_status, to_status, changed_by, note)  ← every transition, by trigger
  │     ├── appointments          (scheduled_at, status: scheduled|attended|no_show|cancelled)
  │     └── sales                 (amount_minor int, currency, occurred_at ≠ created_at, note)
  │
  ├── integrations            one destination per org: provider ('stape'|'meta_capi'),
  │                           meta_pixel_id, encrypted CAPI token, meta_test_event_code,
  │                           enabled, test_mode
  ├── tracking_events         APPEND-ONLY conversion stream (see §7). No insert policy at all.
  ├── event_deliveries        mutable delivery state (attempts, next_attempt_at, status) — kept
  │                           OUT of the immutable event stream
  ├── commerce_connections    (ecommerce) provider 'stripe' | 'direct', signing_secret_encrypted,
  │                           enabled, livemode, source_url, consent_notice_verified
  └── commerce_orders         provider_event_id, provider_order_id, amount_minor, currency,
                              occurred_at, consent_marketing, match_data (hashed identifiers), livemode

profiles                      mirrors auth.users; holds is_platform_admin
```

Notes:

- **Money is always an integer in minor units** (`amount_minor`; 2990 = 29.90
  BGN). Never a float. `lib/money.ts` is the only place that formats it.
- **A sale is never edited or deleted** (`0042`). A mistake is voided once,
  with a reason, and the right amount recorded as a new sale; revenue counts
  only sales that are not voided, and a voided sale's unsent `Purchase` is
  not delivered. The console's sale form carries a one-time key
  (`source_system = 'console'`), so a double submit records one sale.
- `sales.occurred_at` is stored separately from `created_at` because Google's
  offline-conversion import wants *when the sale happened*, not when it was
  typed in.
- `first_touch` / `last_touch` are stored verbatim as the landing page captured
  them, so a future attribution model can re-read whatever it needs.

---

## 7. The pipeline and the event stream

### 7.1 CRM pipeline (`lib/pipeline.ts`)

```
new ─▶ contacted ─▶ qualified ─▶ booked ─▶ attended ─▶ won
                                                   └▶ lost   (exit, not a stage — kept out of funnel counts)
```

- **Any** transition is permitted (a receptionist correcting a mistake must not
  be blocked). `nextStage()` only suggests the primary button.
- Every transition is written to `lead_status_history` by a **database
  trigger**, so history cannot drift from the current status.
- Booking an appointment advances the lead to `booked`; marking one `attended`
  advances it to `attended`; recording a sale advances it to `won` — each **in
  the same database transaction** as the domain write.
- **Dashboard numbers are counted in Postgres (`0043`).** `funnel_summary()` and
  `conversion_signal_summary()` (security invoker, so RLS decides what each
  caller sees) feed the clinic overview, the admin client list and the
  conversion-signal table through `lib/funnel.ts`. Never tally rows in a page:
  Supabase returns at most 1,000 per request, so an in-memory count silently
  stops growing. Real leads only (`is_test` is counted apart); revenue is active
  sales in the organisation's currency; a failed query shows "—", never 0. Lead
  lists are paged (`lib/lead-list.ts`, 50 per page).

### 7.2 Conversion event stream (`lib/events.ts`, table `tracking_events`)

`EVENT_SEQUENCE`, in the order the money moves:

| Internal name | Derived from | Meta CAPI event name (`lib/delivery/meta.ts`) |
|---|---|---|
| `lead_created` | lead insert | `Lead` |
| `lead_qualified` | status → qualified | `QualifiedLead` |
| `appointment_booked` | appointment created | `Schedule` |
| `appointment_attended` | appointment → attended | `AppointmentAttended` (custom — Meta's catalogue has no equivalent) |
| `sale` | sale recorded (with value) | `Purchase` |

Rules that make this stream trustworthy:

- **Append-only. Written only by database triggers** from `lead_status_history`
  and `sales`. Never insert from application code; never expose an endpoint that
  writes it; never edit a row. We intend to report this stream to ad platforms
  *as fact*, so it must be something nobody can author.
- `lead_created` **reuses the landing page's own `event_id`**, so the browser
  pixel and the server-side copy **deduplicate into one conversion** at Meta.
- **A `won` lead with no `sale` emits nothing.** A valueless conversion is
  exactly the signal we are trying to stop sending.
- **One conversion per lead per stage** (`0041`). `lead_qualified`,
  `appointment_booked` and `appointment_attended` use the event id
  `<lead id>:<event name>` and are emitted only the first time a lead reaches
  that stage; moving a lead back and forth is kept in `lead_status_history`
  but sends nothing new. Every sale is still its own `Purchase`.

---

## 8. API surface (`/api/v1`)

All ingestion routes: `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`,
in-memory sliding-window rate limiting, tenant resolved from the key.

### 8.1 `POST /api/v1/leads` — the one door in

*Source of truth: `app/api/v1/leads/route.ts` + `lib/validate.ts`.*

```
Authorization: Bearer ca_sk_<43 url-safe chars>
Content-Type: application/json

{
  "name": "Maria",                 // required, ≥2 chars, ≤120
  "phone": "0888123456",           // required; normalised to E.164 with org.default_phone_country
  "email": "maria@example.bg",     // optional; format-checked
  "consent_privacy": true,         // REQUIRED true — no lawful basis to store without it → 400
  "consent_marketing": true,       // gates advertising identifiers (below)
  "event_id": "ld-1",              // shared with the browser pixel; also the idempotency key
  "landing_page": "...", "referrer": "...",
  "first_touch": { "utm_source": "...", ... },   // stored verbatim (string values only, capped)
  "last_touch":  { "utm_campaign": "...", "fbclid": "...", ... },
  "fbp": "fb.1...", "fbc": "fb.1...",            // stored only if consent_marketing
  "qualification": { "q1": "adult", "q7": "braces" },  // quiz answers; ≤24 keys; NEVER sent to ad platforms
  "source_system": "zubite", "source_lead_id": "abc"   // optional; lets outcomes find this lead later
}
```

Behaviour:

- **`organization_id` in the body is ignored, always.** The tenant is the one
  the API key belongs to.
- **Rate limits:** 20/min per IP, 120/min per API key (IP checked first, before
  touching the DB). `429` with `Retry-After`.
- **Idempotency:** unique partial index `(organization_id, event_id)`. A retry
  with the same `event_id` returns the original `lead_id` with
  `deduplicated: true`; a re-post carrying new `qualification` answers is
  **merged** onto the existing row.
- **Advertising identifiers** (`fbclid`, `gclid`, `wbraid`, `gbraid`, `ttclid`,
  `msclkid`, `fbp`, `fbc`) are dropped from typed columns **and** from the touch
  JSON unless `consent_marketing === true`. Ordinary UTM / referrer context is
  kept regardless. Kept identifiers are deleted after **90 days**.
- **Raw client IP and user agent are never stored.**
- After responding: writes a patient confirmation email and a "new lead" email
  to the clinic (both env-gated, neither throws), then — if `consent_marketing`
  — sends this lead's `lead_created` event immediately via `after()`. The
  delivery queue remains the durable retry path.
- Responses: `201 {ok:true, lead_id}` · `200 {ok:true, lead_id, deduplicated:true}`
  · `400 {ok:false, error:'invalid_input', field}` · `401` · `429` · `500`.

### 8.2 `GET /api/v1/config` — public browser config

Same bearer key. Returns **only already-public values**:
`{ ok:true, client:<slug>, meta_pixel_id: <id|null> }` (null when no destination
is enabled). The **CAPI token is never returned** — the platform sends the
server-side event itself. `Cache-Control: private, no-store`. Rate limit 60/min
per IP.

### 8.3 `POST /api/v1/outcomes` — "what happened to a lead", from the clinic's own software

*Source of truth: `app/api/v1/outcomes/route.ts` + `lib/ingest/outcome.ts`.*

Same key-derives-tenant rule. Body identifies the lead by `lead_reference`
(our id) **or** by `(source_system, source_lead_id)`. `outcome` is one of
`appointment_scheduled` / `appointment_attended` / `sale` (sale carries
`amount_minor` + `currency`). It writes **domain rows only** (`appointments` /
`sales`); the conversion event and the lead's status are derived by the **same
triggers** the console uses — one set of rules, not two. Idempotent on
`(source_system, source_event_id)`. Rate limits 60/min IP, 300/min key.

### 8.4 `POST /api/v1/commerce/<connection-id>` — verified paid orders

*Source of truth: `ECOMMERCE.md`, `lib/commerce/`.*

For `client_type = 'ecommerce'`. Header
`x-ca-signature: t=<unix-seconds>,v1=<hex>` = HMAC-SHA256 of `` `${t}.${body}` ``
with the connection's signing secret (same scheme as Stripe; 5-minute replay
window). Key points:

- **Identifiers must arrive already SHA-256 hashed** (`em`, `ph`, `fn`, …). A
  raw email is refused with `unhashed_em` — raw customer PII never crosses the
  wire into the platform. `fbp`/`fbc` are sent literally (Meta matches them raw).
- `event_id` **is the shop's own order id**, so the shop and the platform can
  both send during a migration and Meta still records **one** sale.
- Two connector kinds: `stripe` (webhooks — card only) and `direct` (the shop's
  backend reports every paid order regardless of payment method). For a market
  with heavy cash-on-delivery, Stripe-only would report a biased subset — worse
  than reporting nothing.

### 8.5 `GET|POST /api/v1/dispatch` — drain the delivery queue

`GET` = Vercel Cron, checks `CRON_SECRET`. `POST` = the Postgres cron job (via
`net.http_post`) and verification scripts, checks `DISPATCH_SECRET`. `?batch=N`
(capped 200). Using the wrong secret fails silently on every retry — keep them
distinct.

### 8.6 `GET /api/health`

Public, for an uptime monitor. Calls `public.health_check()` (`0044`) with the
anon key, the one function the anonymous role may run, within 3 s.
`200 { ok:true, service, database:'ok' }` when the database answered,
`503 { ok:false, service, database:'unavailable' }` when it did not. No error
text ever leaves; `Cache-Control: no-store`.

---

## 9. Lead lifecycle, end to end

```
1. Visitor lands on a client page (Meta ad click). Cookie banner. Pixel loads
   ONLY after marketing consent, using meta_pixel_id from GET /api/v1/config.

2. Visitor submits the form.
   landing page → POST /api/v1/leads  (Bearer ca_sk_..., event_id = its pixel event id)

3. Platform: rate-limit → resolve tenant from key → validate → insert `leads`
   row (organization_id from the key; is_test from the destination's test_mode).
   Trigger writes tracking_events('lead_created') reusing the same event_id.

4. Platform (after responding): patient confirmation email + clinic "new lead"
   email; if consent_marketing, deliver `lead_created` now (queue still owns retries).

5. Meta receives `Lead`. Because event_id matches the browser pixel's, the two
   collapse into one conversion.

6. Clinic works the lead in /o/<slug> (or via POST /api/v1/outcomes from their
   own system). Each step is a DB-atomic transition:
      contacted → qualified → booked (appointment) → attended → won (sale)
   Every transition: lead_status_history (trigger) + tracking_events (trigger).

7. Scheduled dispatcher drains event_deliveries: builds a payload, SHA-256
   hashes all PII, posts to the client's destination (Meta CAPI direct, or the
   client's Stape sGTM container). Backoff on failure; consent re-checked at
   send time; success recorded only if the destination accepts ≥1 event.

8. Meta / Google now optimise the campaign on booked / attended / won — the
   events a pixel could never see.

9. After 90 days, purge_expired_ad_identity clears fbp/fbc/click ids from the
   lead row. The lead and its history remain.
```

---

## 10. Delivery subsystem

*Source of truth: `lib/delivery/dispatch.ts`, `lib/delivery/meta.ts`,
`lib/delivery/payload.ts`, `ROADMAP.md` V0.6–V0.7, `STAPE.md`.*

- **Queue, not inline.** A receptionist marking "attended" must never wait on an
  HTTP call to Meta/Stape or see an error when a destination is down. The row
  stays queued; the worker retries.
- **`event_deliveries`** holds mutable delivery state (attempts, `next_attempt_at`,
  status) and is deliberately separate from the immutable `tracking_events`.
- **Backoff:** 1m, 2m, 4m, … capped at 6h. Every attempt is recorded — a
  silently-failed conversion is worse than one that never existed, because it
  makes the ad platform's model confidently wrong.
- **Claiming is atomic** (`SELECT … FOR UPDATE SKIP LOCKED`-style lease), so two
  workers never send the same event; delivery rows and events are bound to the
  same org by a composite FK even for service-role code.
- **One run drains up to its batch.** `claim_event_deliveries` hands out 5 at a
  time; `dispatchDueEvents` keeps claiming until the batch (≤200) is used, the
  queue is empty, or 40 s have passed. Unsent claims lapse after 2 minutes and go
  in the next run, with no attempt used. A row whose event or lead no longer
  exists fails **permanently**.
- **Tracking health is counted in SQL** (`delivery_health_summary()`, `0045`):
  delivered, queued, retryable failures, permanent failures, skipped, and
  **stalled** (waiting more than 15 minutes past due: the per-minute dispatch
  job is not draining the queue). Shown on each client page and, for failing or
  stalled clients, in the `/admin` list.
- **PII is SHA-256 hashed in `buildPayload`** — the single normalisation point —
  before anything leaves. No raw name/phone/email reaches a tagging container.
- **Meta constraints:** `event_time` within the last 7 days and never in the
  future; API version pinned (`v25.0`); success recorded only when Meta's
  response reports ≥1 accepted event.
- **Consent is re-checked at send time**, not just at capture.
- **Two destination providers** (`integrations.provider`):
  - `meta_capi` — posts straight to Meta's Conversions API. A client with just a
    Pixel ID + CAPI token can be live the same day. The token is encrypted
    (AES-256-GCM, `iv:tag:ciphertext` base64) under `CREDENTIAL_ENCRYPTION_KEY`
    (held outside the DB), never returned to a browser, never put in a URL.
    Rationale for allowing it in the DB at all: a CAPI token is scoped to one
    pixel and can only send events — it cannot spend money or read the account.
  - `stape` — posts to the **client's own** Stape server-side GTM container,
    which holds the ad credentials. Still the only answer that also serves
    Google/GA4. Blocked on the client's DNS `CNAME` + a GTM server container
    (`STAPE.md`); direct Meta works without that dependency.
- **Google Ads / GA4 tags, ad-spend ingestion, ROAS: not started, locked.**

---

## 11. Consent and privacy model

| Consent | Meaning | Enforced where |
|---|---|---|
| `consent_privacy` | Lawful basis to store the patient's contact details. **Required `true`** or the lead is rejected (`400`), not saved. | `lib/validate.ts` |
| `consent_marketing` | May keep advertising identifiers and send server-side conversions. | `lib/validate.ts`, `leads/route.ts`, re-checked in `lib/delivery/dispatch.ts` |

- Advertising identifiers (`fbp`, `fbc`, `fbclid`, `gclid`, `wbraid`, `gbraid`,
  `ttclid`, `msclkid`) are kept **only** with marketing consent and **deleted
  after 90 days** (`purge_expired_ad_identity`, scheduled daily).
- **Raw IP and user agent are never stored.**
- `qualification` (a landing page's own quiz answers) is **not** gated on
  marketing consent — it is the clinic's own intake data, given directly to the
  clinic — and is **never** forwarded to an ad platform.
- **Never log patient data.** Log the org slug and the lead id. Not the name,
  phone, or email. (`CLAUDE.md` non-negotiable #6.)
- **Erasure (V0.8):**
  - *Test-data purge* — deletes `leads.is_test` rows (and non-livemode
    payments) and everything derived by cascade. `is_test` is recorded once at
    ingestion and never re-derived, so a real patient can't become deletable by
    toggling a setting.
  - *Right-to-be-forgotten* — one lead and its entire trail. Browser callers
    must be a platform admin; server-side code with no user session proceeds.
    Financial facts are otherwise immutable; the erasure path is the one place
    they can be removed, and it announces itself with a session flag no ordinary
    caller sets. It does **not** retract a conversion Meta already accepted — the
    console says so at the point of erasure.

---

## 12. Scheduled jobs

| Job | Trigger | Auth | What it does |
|---|---|---|---|
| Delivery drain (frequent) | Postgres `cron.job` `clear-advance-delivery` → `net.http_post` → `POST /api/v1/dispatch` | `DISPATCH_SECRET` via Vault secrets `clear_advance_dispatch_url` / `clear_advance_dispatch_secret` | Drains `event_deliveries` (~every few minutes). Migration `0017` creates the job; the two Vault secrets are per-environment and set by hand (not in a migration). |
| Delivery drain (daily sweep) | Vercel Cron `GET /api/v1/dispatch?batch=200` @ `07 2 * * *` | `CRON_SECRET` | Catch-up batch. |
| Attribution purge | Vercel Cron `GET /api/v1/maintenance/purge-attribution` @ `17 2 * * *` | `CRON_SECRET` | Runs `purge_expired_ad_identity` (90-day rule). Manual: `npm run attribution:purge`. |
| Immediate lead delivery | `after()` in `POST /api/v1/leads` | — | Sends just the new `lead_created` event; queue still owns retries. |

*Source of truth: `vercel.json`, `README.md` "Order delivery retries",
migration `0017_commerce_cron.sql`.*

---

## 13. Environments, config and secrets

*Source of truth: `.env.example`.*

| Variable | Purpose | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | RLS-enforced client | Public. |
| `SUPABASE_SERVICE_ROLE_KEY` | Bypasses RLS | **Server-only.** Never `NEXT_PUBLIC_`, never imported outside `lib/supabase/admin.ts` (app runtime) or `scripts/env.mjs`. |
| `RESEND_API_KEY` / `NOTIFICATION_FROM_EMAIL` | Lead/patient email | Empty ⇒ log and carry on. Recipient is `organizations.notification_email`. |
| `NOTIFICATION_RESEND_API_KEY` | Key owning the platform sender's domain | Optional. A Resend key authorises only its own account's domains, and our sender lives apart from the client domains. Empty ⇒ `RESEND_API_KEY`. |
| `APP_BASE_URL` | Deep links into a lead | e.g. `https://app.clearadvance.bg`. |
| `DISPATCH_SECRET` | `POST /api/v1/dispatch` (DB cron, scripts) | Keep **distinct** from `CRON_SECRET`. |
| `CRON_SECRET` | Vercel Cron `GET` requests | Vercel sends it automatically as `Authorization: Bearer …`. |
| `CREDENTIAL_ENCRYPTION_KEY` | AES-256-GCM for stored Meta CAPI tokens | 32 bytes hex (`openssl rand -hex 32`). Rotating it makes every stored token unreadable — they must be re-entered. |
| `META_GRAPH_BASE` | Local stand-in for Meta's API in tests | Ignored when `NODE_ENV=production`. Leave unset. |
| Vault: `clear_advance_dispatch_url` / `clear_advance_dispatch_secret` | The DB cron's call target + shared secret (= `DISPATCH_SECRET`) | Set in Supabase Vault, not a migration. Locally use `http://host.docker.internal:3100/api/v1/dispatch`. |

Ingestion API keys: format `ca_sk_` + 32 random bytes base64url. **Only the
SHA-256 hash is stored** (`api_keys.key_hash`); the plaintext is shown once at
creation. `key_prefix` (first ~12 chars) is kept so a human can tell two keys
apart.

> Domain note: `ARCHITECTURE.md` documents the app at `app.clearadvance.bg`,
> while at least one connected client points `CLEAR_ADVANCE_API_URL` at
> `https://api.clearadvance.eu`. Confirm which host is canonical for new
> integrations before quoting one.

---

## 14. Local development

*Source of truth: `README.md`, `CLAUDE.md` "Commands".*

```bash
npm install
npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor
cp .env.example .env.local          # paste the URL + keys that `supabase start` printed
npm run db:reset                    # re-apply migrations + seed

npm run user:create -- you@example.com CHANGE_ME --platform-admin
npm run user:create -- clinic@example.bg CHANGE_ME --org kamborlieva --role owner
npm run key:create  -- kamborlieva "Kamborlieva landing page"   # prints the key ONCE

npm run dev                         # :3100
npm run verify:isolation            # prove tenant isolation via RLS
npm run verify:ingestion
npm run verify:delivery
npm test                            # node:test suites
npm run typecheck
```

Send a test lead:

```bash
curl -X POST http://localhost:3100/api/v1/leads \
  -H "Authorization: Bearer ca_sk_..." -H "Content-Type: application/json" \
  -d '{"name":"Maria","phone":"0888123456","consent_privacy":true,"event_id":"ld-1"}'
```

---

## 15. Testing and verification

| Command | Proves |
|---|---|
| `npm test` | Unit + DB-level suites (`validate`, `meta`, `payload`, `money`, `datetime`, `cron-auth`, `outcome`, `patient-email`, `erasure`, `commerce*`, `direct-commerce`). |
| `npm run verify:isolation` | A member of one org cannot read another's rows, through the app layer. |
| `npm run verify:ingestion` | Lead validation, consent gating, touch sanitisation, retention purge. |
| `npm run verify:delivery` | Drives both destinations through the real dispatcher: recovery, concurrency-safe claiming, per-client keys/pixels/receivers, no raw PII or plaintext secret leaves. |
| `npm run verify:outcomes` | `/api/v1/outcomes` → domain rows → triggered events. |
| `npm run typecheck` | Regenerates Next's route types (`next typegen`), then `tsc`. A stale `.next` cannot fail it. |

**CI (`.github/workflows/ci.yml`)** runs on every pull request and push to
`main`. Job `checks` runs typecheck, `npm test` and `npm run build`. Job
`delivery` starts a throwaway local Supabase (all migrations), runs `next dev`,
waits for `/api/health`, then runs `npm run verify:delivery` against a local
Meta stand-in. No production secret is used. To make a red check block merging,
require both jobs in the branch protection rule for `main`.

Stape delivery is proven only against local stand-ins so far — not yet against a
real container (`STAPE.md`, waiting on DNS + GTM).

---

## 16. Onboarding a client (V0.7 console)

*Source of truth: `app/admin/clients/new/`, `app/admin/clients/actions.ts`,
`ARCHITECTURE.md`.*

Done from `/admin`, not a folder of shell scripts. The default Meta path is one
submission:

```
/admin/clients/new
  → client details (name, slug, domain, industry, currency, timezone, locale,
                    default_phone_country, client_type, notification_email)
  + Meta Pixel ID + CAPI token + Test Event Code
  ⇒ creates: organization (isolated tenant)
           + integrations row (provider = meta_capi, enabled, test_mode)
           + one-time ingestion API key (ca_sk_...)
  ⇒ returns the only two values the landing page needs:
           CLEAR_ADVANCE_API_KEY   (+ the API base URL)
```

Paste the key into the client's landing-page repo. Their leads then appear under
their organisation in the same shared app — **no new CRM, dashboard, or
database.** The client detail screen (`/admin/clients/[slug]`) is where later
edits and the more advanced Stape path live. Users are added by invitation only.

---

## 17. Conventions and non-negotiables

*Verbatim intent from `CLAUDE.md` / `PRODUCT.md` — apply to every change:*

1. **Multi-tenant, always.** Dr Kamborlieva is client #1, **not** the product.
   No code, column, route, or copy string may assume one clinic, one country,
   one treatment, or one currency. If it would need rewriting when client #2
   arrives, it is wrong.
2. **Every tenant-scoped table carries `organization_id`.**
3. **RLS is the isolation boundary.** New table ⇒ RLS + policies in the same
   migration.
4. **The service-role key never enters browser or shared runtime code.**
5. **A caller never chooses its own tenant** — it is derived from the hashed API
   key; `organization_id` in a body is ignored.
6. **Schema changes are numbered, additive, replayable SQL files** in
   `supabase/migrations/`. No dashboard-only schema edits.
7. **Never log patient data** — org slug and lead id only.
8. **`tracking_events` is append-only**, written only by DB triggers. No
   endpoint writes it, no row is edited.
9. **Build only the active milestone.** A future-feature stub is scope creep —
   "the first 200 lines of the thing we said we would not build yet". Stop and
   ask.
10. **Money is integer minor units**, never a float.

### Drift test (a change is off-course if it…)

- needs a second dashboard, database, or CRM for client #2;
- hardcodes one client's country / language / treatment / currency / workflow;
- improves generic CRM convenience without improving follow-up or the
  reliability of a future conversion signal;
- weakens tenant isolation, consent handling, auditability, or signal
  consistency;
- implements a locked milestone early.

---

## 18. Roadmap status

*Source of truth: `ROADMAP.md`, `ARCHITECTURE.md` version map.*

| Version | Adds | Status |
|---|---|---|
| V0.1 | Supabase, auth, organizations, members, roles, RLS, admin + client shells | done |
| V0.2 | `api_keys`, `leads`, ingestion API, lead list; Kamborlieva connected | done |
| V0.3 | CRM pipeline, status history, appointments, lead-notification email; Bulgarian client UI | done |
| V0.4 | Sales & revenue (integer minor units; `occurred_at`) | done |
| V0.5 | Event engine (`tracking_events`, trigger-derived) | done |
| V0.6 | Stape delivery, `event_deliveries`, dispatcher, tracking health | done — **pending a real Stape container** |
| V0.7 | Client onboarding console; Meta CAPI as a destination | done |
| V0.8 | Erasure — test-data purge + right-to-be-forgotten | done |
| Later | **LOCKED**: Google/GA4 container tags, ad-spend ingestion, ROAS, automated Stape provisioning, workflow builders, AI, SMS, billing, self-serve signup | not started |

---

## 19. Known gaps / things to verify

- **Stape**: no production container proven yet — blocked on the client's DNS
  `CNAME t.diamondclinic.bg → eut.stape.net` and a GTM server container
  (`STAPE.md`). Direct Meta CAPI is the live path meanwhile.
- **Canonical domain**: `.bg` (docs) vs `.eu` (a client's env). Reconcile.
- **Supabase migrations are not auto-applied by the Vercel deploy.** At least one
  committed migration (`0026_external_source_ids.sql`) reached `main` without
  being applied to production and had to be run by hand. There is no
  `supabase db push` step in the pipeline yet — check for other un-applied
  migrations and add a pre-deploy check.
- **No email sends yet, though the key is now configured.** `RESEND_API_KEY` and
  `NOTIFICATION_FROM_EMAIL` are set in production, but a Resend key may only send
  from a domain verified in its own account, and neither sender clears that bar:
  `diamondclinic.bg` is still `pending` (its `send` CNAME is blocked by a
  leftover `MX` at the same name, which must be deleted first), and
  `clearadvance.eu` was registered in a different Resend account - hence
  `NOTIFICATION_RESEND_API_KEY`. Both senders fail closed, logging and leaving
  lead capture untouched, so the symptom is silence rather than an error.
- Per-client landing pages have their own gaps tracked in their own repos (e.g.
  `anton-petev-dental-center/work/MIGRATION.md`).

---

## 20. Glossary

| Term | Meaning |
|---|---|
| **Organisation / tenant** | One client. Row in `organizations`, keyed by `slug`. |
| **Ingestion key** | `ca_sk_…` bearer token. Identifies the tenant for `/api/v1/*`. Stored hashed. |
| **`event_id`** | Idempotency key for a lead **and** the dedupe key shared with the browser Meta pixel so one action isn't counted twice. |
| **`last_touch` / `first_touch`** | Raw attribution context (UTM, referrer, click ids) captured by the landing page, stored verbatim as JSON. |
| **Advertising identifier** | `fbp`, `fbc`, `fbclid`, `gclid`, `wbraid`, `gbraid`, `ttclid`, `msclkid`. Consent-gated, 90-day retention. |
| **`qualification`** | A landing page's own quiz answers. Clinic context only; never sent to an ad platform. |
| **Pipeline** | `new → contacted → qualified → booked → attended → won` (+ `lost` exit). |
| **`tracking_events`** | Append-only conversion stream: `lead_created`, `lead_qualified`, `appointment_booked`, `appointment_attended`, `sale`. |
| **`event_deliveries`** | Mutable per-destination delivery attempts for those events. |
| **Destination / integration** | Where a client's events are sent: `meta_capi` (direct) or `stape` (client's sGTM container). One per org. |
| **Direct connector** | Ecommerce ingestion where the shop's backend reports every paid order (any payment method), not just Stripe card webhooks. |
| **Platform admin** | Clear Advance staff. `profiles.is_platform_admin = true`. Reads across all orgs; uses `/admin`. |
| **`is_test`** | Recorded once at ingestion from the destination's `test_mode`; makes a lead safely purgeable without touching real data. |
```

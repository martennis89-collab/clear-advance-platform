# Roadmap

One milestone at a time. `CLAUDE.md` lists what is forbidden until the milestone that
owns it is unlocked. `BACKLOG.md` holds decided-but-unscheduled work and proposals
still under review.

### V0.1 — Multi-tenant foundation — DONE
Supabase project, `organizations`, `profiles`, `organization_members`, roles, RLS
policies and helpers, Supabase Auth (invite-only), platform-admin shell at `/admin`,
client dashboard shell at `/o/[org]`.

### V0.2 — Leads — DONE
`api_keys` (hashed), `leads` with attribution columns, `POST /api/v1/leads` with
validation, rate limiting and idempotent dedupe, read-only lead list, `kamborlieva-lp`
switched from HighLevel to Clear Advance.

**Milestone:** submit the form on Kamborlieva's landing page, refresh Clear Advance, and
the lead appears under her organisation — while another organisation's user cannot see
it.

---

### V0.3 — CRM pipeline — DONE
`New -> Contacted -> Qualified -> Booked -> Attended -> Won/Lost` with every transition
recorded by a database trigger, `appointments` (booking advances the lead to Booked,
marking one attended advances it to Attended), and the **lead notification email**
(`lib/notify.ts`, Resend, env-gated - unconfigured logs and carries on).

**Bulgarian UI** shipped with it: everything under `/o/[org]` is Bulgarian, `/admin`
stays English for Clear Advance staff.

**V0.3 hardening** adds role-aware write policies, database-atomic appointment →
pipeline advancement, and consented capture plus 90-day retention of irrecoverable
advertising identity. Remaining production and multi-tenant generalisation work is in
`BACKLOG.md`; it does not unlock V0.4.

### V0.4 — Revenue — DONE
`sales` in integer minor units (never a float), treatment value and sale date on a won
lead, revenue on the client overview and in the master console. Recording a sale moves
the lead to Won inside the same database transaction, like appointments in V0.3.
`occurred_at` is stored separately from `created_at` because Google's offline
conversion import wants when the sale happened, not when it was typed in.

### V0.5 — Event engine — DONE
`tracking_events`: `lead_created`, `lead_qualified`, `appointment_booked`,
`appointment_attended`, `sale`. Derived by trigger from `lead_status_history` and
`sales`, so the machine stream and the human timeline cannot drift apart, and
append-only with no insert policy at all — an event we report to Meta as fact must not
be something an endpoint can invent. `lead_created` reuses the landing page's own
event id so the browser pixel and our server copy deduplicate into one conversion.
A won lead with no sale emits nothing: a valueless conversion is the signal we are
trying to stop sending.

### V0.6 — Stape — DONE, PENDING A REAL CONTAINER
`integrations` (one destination per client) and `event_deliveries` (mutable delivery
state, kept out of the immutable event stream). A dispatcher drains the queue on a
schedule via `POST /api/v1/dispatch`, with backoff, attempt counting and consent
re-checked at send time. Personal data is SHA-256 hashed before it leaves, so no raw
patient detail reaches a tagging container. Credentials for Meta and Google live in the
client's Stape container, not our database.

Proven by `npm test` (27/27) and `npm run verify:delivery` (37/37) against local
stand-ins. **Not** yet proven against the real Stape container — see `STAPE.md`, which
is waiting on DNS verification and its GTM server-container configuration.

### V0.7 — Onboarding — DONE

A client is created, credentialled and connected from `/admin`, not from a folder of
shell scripts. The default Meta path is one submission: client details, Pixel ID, CAPI
token and Test Event Code create the isolated tenant and enabled test destination, then
return the only two values the landing page needs. The client detail screen remains the
place for later edits and the more advanced Stape path.

`integrations.provider` now decides the destination. `stape` posts to the client's own
container and stores no ad credentials — still the right answer, and the only one that
also serves Google and GA4. `meta_capi` posts straight to Meta's Conversions API, so a
client with a pixel and nothing else can be live the same day: no container, no Tag
Manager, no DNS, no waiting on someone else's domain administrator.

That second option is a deliberate reversal. V0.6 held that ad credentials never enter
this database, and for Google that still holds. A Meta CAPI token is a narrower thing:
scoped to one pixel, able only to send events, unable to spend money, change campaigns
or read the account. The worst a leak buys is poisoned optimisation — bad, bounded, and
not the same risk as a Google refresh token. So it is allowed, and it is encrypted with
AES-256-GCM under a key held outside the database, never returned to a browser, and
never placed in a URL where a log could keep it.

The landing page reads only the public pixel id through its server-held ingestion key.
The platform dispatches its `lead_created` event after responding and the scheduled
worker remains the durable retry path. Queue rows are atomically leased, and enabling a
destination reactivates events recorded before it existed.

Proven by `npm run verify:delivery` (37/37), which drives both destinations through the
real dispatcher and asserts recovery, concurrency-safe claiming, central Lead delivery,
separate client keys/pixels/receivers, and that no raw patient detail or plaintext secret
reaches either destination. Delivery rows and events are bound to the same organisation
by a composite foreign key, including for service-role code. Meta success is recorded
only when its response reports at least one accepted event.

### Monthly outcome reporting — BUILT, PENDING ACCEPTANCE (unlocked 2026-11-12)
Daily Meta campaign spend with one read-only agency token, joined to the outcome
stream: one monthly table per client (spend → enquiries → qualified → booked →
attended → won → revenue, cost per stage, by campaign), one page and one email on the
9th. A narrow exception to the locked ad-spend and ROAS items below, not a repeal.
See `REPORTING-PLAN.md`.

### Later — LOCKED
Ad-spend ingestion beyond the monthly report, ROAS dashboards, Google/GA4 container tags, automated Stape provisioning,
workflow builders, AI, billing, and self-serve onboarding.

### V0.8 — Erasure — DONE

Two deletions, deliberately narrow, because the schema is otherwise built to make
deleting hard and that is worth preserving.

**Test data.** `leads.is_test` is recorded at ingestion from the destination's test
mode and never revisited — deriving it later would make a real patient deletable the
moment someone toggled a setting. Purging removes those leads and Stripe payments that
were not livemode, and cannot reach anything else. Everything derived goes with them by
cascade: appointments, status history, sales, conversion events, delivery rows.

**Erasure.** One lead and their entire trail, for a person exercising their right to be
forgotten. `commerce_orders.match_data` holds hashed identifiers, and a hash of a known
individual is pseudonymised rather than anonymous — still personal data. Commerce
history was previously immutable against update *and* delete, which made an erasure
request impossible to honour. It now distinguishes the two: a financial fact can still
never be altered, but it can be removed entirely inside the erasure path, which
announces itself with a session flag no ordinary caller sets.

Authorisation asks whether a person is doing this rather than which role they hold: a
browser call always carries a JWT subject, so a signed-in user must be a platform admin,
while server-side code with no user proceeds. Proven by four tests, including that a
real lead and a live payment survive a purge, that erasure cannot cross tenants, and
that a signed-in non-admin is refused.

What it does not do is retract a conversion Meta has already accepted. The console says
so at the point of erasure rather than leaving the operator to assume otherwise.

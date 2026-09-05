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

Proven by 13 unit tests and by `npm run verify:delivery` (17/17) against a local
stand-in container. **Not** yet proven against a real Stape container — see `STAPE.md`, which is blocked on billing and
on the client's domain.

### Later — LOCKED
Ad spend ingestion, ROAS, tracking health monitoring, onboarding wizard, Stape
provisioning via the Stape API, AI.

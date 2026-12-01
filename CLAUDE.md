# CLAUDE.md — Clear Advance Platform

Guidance for Claude Code working in this repository. These rules override default
behaviour.

## What this is

**Clear Advance Platform is multi-tenant SaaS infrastructure.**

Dr Kamborlieva is client #1 connected to the platform. She is **not** the product. Never
write code, a column, a route or a copy string that assumes there is one clinic, one
country, one treatment or one currency. If a piece of code would need rewriting when
client #2 arrives, it is wrong.

The public landing pages live in their own repos (the first is
`../kamborlieva-lp`). They know exactly one thing: *"send this lead to Clear Advance."*
All intelligence — storage, attribution, CRM, tracking — lives here.

## The non-negotiables

1. **Every tenant-scoped table carries `organization_id`.** No exceptions.
2. **Postgres RLS is the isolation boundary**, not application `if` statements. Route
   guards are a convenience for good UX; the database is what actually stops a leak. Any
   new table gets RLS enabled and policies written in the same migration that creates it.
3. **The service-role key never enters browser or shared runtime code.** It is not
   imported into a client component, not into anything under a `"use client"` boundary,
   and never exposed through `NEXT_PUBLIC_*`. In the application runtime,
   `lib/supabase/admin.ts` is the only file allowed to read
   `SUPABASE_SERVICE_ROLE_KEY`; server-only maintenance scripts may read it through
   `scripts/env.mjs`.
4. **A caller never chooses its own tenant.** The ingestion API derives
   `organization_id` from the hashed API key. An `organization_id` in a request body is
   ignored, always.
5. **Schema changes are SQL files** in `supabase/migrations/`, numbered, additive,
   replayable. No schema edits made only through the Supabase dashboard.
6. **Never log patient data.** Log the org slug and the lead id. Not the name, not the
   phone, not the email.

## Forbidden until explicitly unlocked

Do not build, scaffold, stub, mock, or "prepare for" any of the following. They are all
real parts of the product (see `ARCHITECTURE.md`) and all of them come later:

- ROAS, cost and ad-spend figures of any kind
- Attribution reporting, dashboards with charts, exports, filters
- Direct Google Ads API calls from this codebase. Google conversions go through the
  client's container, which keeps refresh tokens out of this database entirely
- Campaign / ad-spend ingestion
- AI features of any kind
- Automations and workflow builders (the new-lead notification in `lib/notify.ts`
  is the one exception, and it is not a framework - do not generalise it)
- SMS
- Billing, self-serve signup, client onboarding wizard, Stape provisioning

If a task appears to require something on this list, **stop and ask** rather than
building a small version of it. A stub is not a compromise — it is the first 200 lines of
the thing we said we would not build yet.

**Unlocked 2026-09-13 by Martin: partner provisioning.** Zubite is a Clear Advance
customer that brings its own clinics, so every clinic created on Zubite is enrolled
here automatically through `POST /api/v1/partner/organizations`. This is a narrow
exception to "self-serve signup" and "client onboarding wizard", not a repeal of
them. Keep it that narrow:

- Only a partner key (`ca_pk_`, table `partner_keys`) can create an organisation.
  A platform operator mints it from the console (Partner key, on `/admin`), which
  revokes the partner's previous keys, or with `npm run partner:key`.
- A partner reaches only organisations it created, found by its own
  `external_ref`. It can never address an organisation by slug or id, and it can
  never revoke a key an administrator minted by hand.
- Organisations are created with fixed settings and no advertising destination.
  Connecting a Meta pixel or container remains a deliberate act in the console.
- A partner may not choose any organisation setting, read leads, or manage users.
  If a partner seems to need more than `external_ref` and `name`, stop and ask.

**Unlocked 2026-10-13 by Martin: the "ready to book" clinic alert.** A client may use
an agency that rings new leads before the clinic does. When a lead is first moved to
Qualified, the clinic gets one "confirmed lead, call to book" email
(`lib/booking-alert.ts`). This is a second automation beyond the new-lead email, and it
is as narrow as that one. Keep it that narrow:

- One fixed trigger (the stage becomes Qualified), one fixed recipient column
  (`organizations.booking_alert_email`), one fixed email. No other stage, event or
  recipient, nothing configurable per client, no rules, templates or workflow builder.
- Sent once per lead (`leads.clinic_alerted_at`). A failed send releases the claim so
  saving the stage again retries; it never blocks the stage change itself.
- If a client asks for anything beyond that (another stage, SMS, reminders, a second
  recipient, per-client wording), **stop and ask** rather than extending it.

**Unlocked 2026-11-19 by Martin: the text chat assistant, as a pilot.** A visitor on a
client's landing page can talk to an assistant that answers from that clinic's approved
knowledge and, if they ask, sends a consultation request into the same lead pipeline a
questionnaire uses (`lib/assistant/`, `ASSISTANT.md`). This is a narrow exception to "AI
features of any kind", for one clinic (SNAP Dental Care) and one service (Invisalign),
for development and internal testing. Keep it that narrow:

- It is a second way INTO the lead pipeline, never a second pipeline. Leads are written
  only by `lib/leads/create.ts`, which the questionnaire route also calls. Do not give
  the assistant its own lead table, inbox, notification or conversion event.
- Text only. No voice, audio or speech.
- Conversations are recorded, within limits Martin set on 2026-11-21 (this replaces the
  original "no message text is stored"): `assistant_events` holds what the visitor wrote,
  what the assistant answered and a closed list of visitor actions, so the operator can
  judge the answers and see what led to an enquiry. The limits are the rule now:
  phone numbers and e-mail addresses are removed before storage (`redactContact`); the
  record is deleted with its session after 30 days; only platform admins can read it, not
  the clinic's users; the visitor is told in the notice before the first message. Still
  never: message text in application logs, in `leads`, in `tracking_events`, or sent to
  an ad platform.
- A visitor is answered only from knowledge a named person approved. Seeding writes
  drafts; nothing in code may approve an entry or enable an assistant on its own.
- Public use needs `ASSISTANT_ENABLED=true` AND the assistant row enabled. Neither is to
  be switched on, and no real patient text is to reach a model provider, without Martin's
  separate approval after the privacy and clinical reviews.
- The operator's list of conversations and the page for one conversation
  (`/admin/clients/<slug>/assistant`) are in scope as of 2026-11-21. They are a list and
  a transcript: no charts, funnels, filters or exports.
- Still locked, and not to be started under this unlock: knowledge-editing UI, usage or
  conversion dashboards beyond that list, billing or per-service entitlements, further
  services or clinics, automations triggered by a conversation. If the pilot seems to
  need one, **stop and ask**.

**Unlocked 2026-11-21 by Martin: patient e-mail follow-up.** A clinic records what came
of a consultation (proposed, deciding and why, accepted, started), works a list of tasks,
and may have a sequence of e-mails sent to the patient from its own approved wording
(`lib/followups/`, `FOLLOWUPS.md`, migrations 0034-0035). This is a narrow exception to
"Automations and workflow builders", built to the specification Martin supplied. It is
built on a branch and is not deployed, migrated or switched on. Keep it that narrow:

- E-mail only. SMS and Viber stay locked; the `channel` columns accept nothing else, and
  widening them is part of unlocking those, not a refactor.
- Off by default, four times over: `FOLLOWUP_SENDING` must be exactly `true`, the global
  switch in `followup_global` un-paused, the clinic's `sending_enabled` on, and a sequence
  switched on by the clinic's owner. Nothing in code may turn any of them on, seed one as
  on, or approve a template or a purpose on a clinic's behalf. Setting the environment
  flag, applying the migrations to production and enabling a clinic each need Martin's
  separate approval.
- It sits beside the pipeline and never inside it. No lead status is added or renamed.
  Follow-up code does not write `leads`, `appointments` or `sales` - where it records
  attendance or "not proceeding" it calls the existing actions in
  `app/o/[org]/leads/actions.ts` - and nothing it does may produce a `tracking_events`
  row. The stage is derived in the view `followup_lead_state` and nowhere else.
- No patient-level follow-up data goes to Meta, Google or any other ad platform: not a
  reason, an outcome, a consent, a message or the fact that one was sent.
- An unknown outcome is stored as unknown. Never infer "did not start" from a missing
  date, and never enrol anyone because of silence.
- When consent, the lead's state or a needed detail is unclear, the answer is "do not
  send, create a task" (`sendBlockedBy`). Do not add a path that sends without asking it.
- No AI drafting, rewriting or personalisation of messages. Wording is the master text or
  what a person at the clinic typed.
- Message text, names and addresses are never logged; `followup_events.detail` and
  `followup_actions.skip_reason` hold codes, not prose.
- The service-role client is used for exactly three follow-up paths that have no user:
  the worker route, the provider webhook and the unsubscribe page. Everything a member of
  staff does goes through their own session and RLS.
- Still locked, and not to be started under this unlock: reporting dashboards, charts,
  rates, filters and exports beyond the counts on the Today screen and in
  `/admin/follow-ups`; cost figures; a visual workflow builder; an inbox that stores
  patients' replies; agency account-manager roles; billing or usage metering. The
  specification asks for several of these; `FOLLOWUPS.md` lists each collision. If the
  module seems to need one, **stop and ask**.

**Unlocked 2026-11-22 by Martin: patient education, the clinic's weekly newsletter.** A
clinic owns a list of subscribers and sends them one educational issue a week under its
own name; Clear Advance writes the articles and a clinician reviews them (`lib/newsletter/`,
`NEWSLETTER.md`, migration 0036). Built to the specification Martin supplied ("Rebuild Plan
v2.1"). It is a further exception to "Automations and workflow builders", and - for this
module only - to "Attribution reporting, dashboards with charts, exports, filters" and to
the agency account-manager roles the follow-up unlock left locked. It is on a branch: not
merged, not migrated, not switched on. Keep it that narrow:

- A subscription is its own fact. Newsletter code never reads a lead's status to decide who
  is written to, never writes `leads`, `appointments` or `sales`, and nothing it does may
  produce a `tracking_events` row. `leads.consent_marketing` is about advertising match
  data and is never treated as a newsletter permission.
- Nobody is subscribed by code. "Subscribed" needs evidence a person typed or a form
  supplied; bringing enquiries in creates "no permission - review" and nothing else.
  Do not add a path that makes anyone eligible from a status, a questionnaire or silence.
- One clinic's list is that clinic's. The same address on two lists is two unrelated rows,
  and an unsubscribe, bounce or complaint touches one of them. Do not introduce a shared
  contact, a global suppression list or a cross-clinic lookup by address.
- A platform admin does not see a clinic's subscribers, issues or deliveries by being a
  platform admin: only when assigned (`newsletter_agency_assignments`). Across clinics they
  get counts from `newsletter_agency_summary`. Do not widen an RLS policy to
  `app.is_platform_admin()` on a table that holds subscribers or deliveries.
- The provider is one shared Resend account, each message sent on its own through the
  send API, with this application as every clinic's list (Martin's decision, 22 November
  2026; NEWSLETTER.md section 12). Never use Resend Broadcasts, contacts, segments or
  topics for this: their unsubscribe is account-wide and would join clinics together.
  One recipient per request, always, with that person's own one-click unsubscribe address.
- A newsletter request from a form (`newsletter` on `POST /api/v1/leads`) is its own
  consent with its own evidence. It is never derived from `consent_marketing` (the cookie
  choice that gates advertising identifiers) and never changes it. It never lifts a stop,
  and it can never cause an enquiry to be refused or lost.
- Only the person's own opt-in makes a subscriber. Do not make `legal_basis_documented`,
  an import, or any status eligible for sending.
- The module itself - the screens and the form opt-in - is ON for every clinic by default
  (Martin, 22 November 2026; migration 0037 backfills existing clinics and a trigger gives
  every new one its row). An operator may switch it off for one clinic and that is kept.
- SENDING is off by default, several times over: `NEWSLETTER_SENDING` exactly `true`, the
  global switch un-paused, the clinic's sending switch, a verified sender, a named
  clinician's review, the clinic's approval of that exact version, and a schedule. Nothing
  in code may turn one of those on, seed one as on, mark a sender verified, record a
  review, or approve an issue. Setting the environment flag, lifting the global stop and
  allowing sending for a clinic each need Martin's separate approval.
- The article is the library's reviewed text; a clinic edits its own introduction and
  sign-off. No AI drafting, rewriting or personalisation of what is sent.
- "Accepted by the provider" is never shown, stored or counted as "delivered".
- Analytics show newsletter figures only, each rate with what it is a share of. No
  appointment, treatment or revenue figure is placed beside them, and nothing is attributed
  to an e-mail. No cost figures.
- Names, addresses and message text are never logged; `newsletter_audit_events.detail`
  holds codes and numbers.
- The service-role client is used for the worker route, the provider webhook and the
  subscriber's own page, and nowhere else in this module.
- Still locked: SMS and Viber, AI of any kind in this module, billing or usage metering,
  a visual workflow builder, attribution of outcomes to messages, and dashboards, exports
  or filters anywhere outside `/education`. If the module seems to need one, **stop and ask**.

**Unlocked 2026-11-26 by Martin: the Marketing OS, Clear Advance's own agency workspace.**
Martin supplied the "Master Build Instruction - ClearAdvance Marketing OS" (25 November)
and the "Final Completion, Stabilization and Release" instruction (26 November), and
authorised this entry in the second. It is the agency's internal system for marketing
intelligence, creative production, campaigns, experiments and reporting (`/marketing`,
`lib/marketing/`, `MARKETING-OS.md`, migrations 0038-0039). For this module only it is an
exception to: ad-spend and cost figures; attribution reporting, charts, filters and
exports; campaign and ad-spend ingestion; AI features; the fixed automations; and an
onboarding wizard for MARKETING clients. Creative production, experiment management and
the read-only integration infrastructure are part of it. Keep it that narrow:

- It is an agency workspace. Every `mkt_` table is readable only by marketing staff
  (`app.is_mkt_staff()`): platform admins and people in `mkt_staff`. No policy on a `mkt_`
  table may be widened to organisation members. Clinic-facing screens for any of this are
  a separate unlock.
- Being marketing staff gives no access to patients. The only bridge to the CRM is
  `mkt_funnel`, which returns counts per campaign and ad. Do not add a `mkt_` column,
  function or query that carries a lead's id, name, phone, e-mail, note or answers, and do
  not give `mkt_staff` any policy on `leads`, `appointments`, `sales` or `organizations`.
- A marketing client LINKS to its organisation (`mkt_clients.organization_id`); it never
  duplicates one. The marketing onboarding wizard creates marketing records only. Creating
  an organisation, a login or an API key stays in the console (V0.7), and self-serve signup
  stays locked.
- Marketing code never writes `leads`, `appointments`, `sales` or `lead_status_history`,
  and nothing it does may produce a `tracking_events` row.
- Nothing about a patient or an outcome is sent to Meta, Google or any ad platform by this
  module. Hashing does not make it permissible. `mkt_settings.external_event_allowlist` is
  empty and adding to it sends nothing; a real integration needs its own review and unlock.
- Meta is read-only: campaigns, ad sets, ads and insights in. No call that creates, edits,
  publishes, pauses or budgets anything at Meta exists, and none is to be added without
  Martin's separate approval. Direct Google Ads API calls stay locked. Ad-platform and
  provider credentials live in the deployment environment, never in the database, a log,
  a browser response or a model's context.
- AI is off unless `MARKETING_AI_ENABLED` is exactly `true` and a key is set. A model may
  draft and recommend; it never approves, publishes, spends or sends, and every draft is
  created by a person pressing a button under their own permissions. What it retrieves
  from research or an imported file is untrusted data. No patient-level data reaches a
  model provider; none exists in these tables to send.
- Creative generation through a provider (Higgsfield) may submit a generation request and
  fetch the result when a person asks for it. It publishes nothing, and a generated asset
  is "in production" until a linked ad's delivery is observed.
- Master knowledge is referenced, not copied: a client pins a published playbook version
  and differs from it only through `mkt_client_overrides`. Publishing a version moves no
  client and rewrites no brief or experiment.
- Operational, evidence and applicability status are three derived values
  (`lib/marketing/status.ts`). Do not merge them, and do not store a status that can be
  derived from linked records.
- Approval is the database's decision, not a screen's. An approved asset, brief or offer
  whose approval-relevant content changes loses its approval; an ad keeps pointing at the
  exact asset version it ran with; a campaign made here cannot be published without
  approval; and a campaign that was already live at Meta when it was imported is recorded
  as externally live and NOT as internally approved.
- An import never destroys figures: what it replaces is kept, and rolling it back restores
  what was there before.
- Starter playbooks and starter concepts are drafts for review. Nothing in code may mark
  them reviewed, approve a knowledge item on someone's behalf, or present a forecast, a
  fixture or an observational result as a measured fact. A capability that is still a
  pilot is not advertised: concepts that depend on it are held until someone confirms it.
- The automations are a fixed list of rules with switches (`lib/marketing/automations.ts`).
  They create tasks and notifications. Not a workflow builder; none may spend, publish or
  send anything outside the application.
- The service-role client is used by the worker route (`/api/v1/marketing/run`) and
  nowhere else in this module. Scheduling that route is a deployment decision.
- Applying migrations 0038-0039 to production, deploying, setting `MARKETING_AI_ENABLED`
  and setting any provider credential each need Martin's approval at the time.
- Still locked, and not to be started under this unlock: writes to Meta (publishing,
  budgets, pausing), Google Ads, SMS/Viber, billing or usage metering, a visual workflow
  builder, clinic-facing marketing screens, public report links, sending reports by
  e-mail, sending conversion or patient data to any ad platform, and dashboards, exports
  or filters anywhere outside `/marketing` and `/education`. If the module seems to need
  one, **stop and ask**.

Currently in scope: maintenance and production hardening of **V0.1-V0.7**. V0.4
(revenue) and V0.5 (event engine) were unlocked by Martin on 2026-09-05 and are built.
V0.6 (delivery) and V0.7 (console onboarding) are built. Stape delivery awaits
container configuration and DNS verification (`STAPE.md`); direct Meta delivery is
available without that dependency.

`tracking_events` exists and is append-only, written only by database triggers from
`lead_status_history` and `sales`. Never insert into it from application code, never
expose an endpoint that writes it, and never edit a row: we intend to report that
stream to ad platforms as fact, so it has to be something nobody can author.

**Why the pipeline exists:** every stage after `new` is a conversion event that Meta
and Google cannot see today. `lead_created` is the signal that makes ad platforms buy
cheap junk leads; `booked`, `attended` and `won` are the signals that make them buy
patients. The CRM is not the product - it is the apparatus that produces trustworthy
conversion signal. Judge any proposal by whether it improves what we can eventually
send back.

## Stack and conventions

- Next.js 16.3.4, App Router, TypeScript, Tailwind 4. One deployable on Vercel.
- **This is not the Next.js in your training data.** Read `node_modules/next/dist/docs/`
  before writing routing code. Notably: middleware is now `proxy.ts`; `cookies()`,
  `params` and `searchParams` are all async.
- Supabase: Postgres + Auth + RLS. Three clients, used deliberately:
  - `lib/supabase/server.ts` — RLS-enforced, acting as the signed-in user. **Default.**
  - `lib/supabase/client.ts` — browser, anon key, RLS-enforced.
  - `lib/supabase/admin.ts` — service role, bypasses RLS. Ingestion and scripts only.
- Comments explain *why*, not *what*. Match the tone of `../kamborlieva-lp`.

## Commands

```bash
npm run dev            # Next dev server on :3100
npx supabase start     # local Postgres + Auth (Docker)
npm run db:reset       # re-apply migrations + seed to the local database
npm run user:create    # create a user (see scripts/create-user.mjs)
npm run key:create     # mint an ingestion API key for an org
npm run verify:isolation  # prove tenant isolation via RLS
npm run typecheck
```

<!-- BEGIN:clearadvance-meta-standard -->
## Meta advertising standard (mandatory)

Adopted 2026-11-15 (ClearAdvance Meta Andromeda Standard, playbook v1.0). This block is the binding minimum for **any** agent working here, Claude Code, Codex or a cloud agent. It is complete on its own; the longer documents are an addition, not a prerequisite.

**It applies when a task touches** Meta (Facebook / Instagram) advertising: campaign strategy, creative briefs, ad copy or creative, a landing page Meta ads send people to, the conversion events we send to Meta, or a performance review or client report.

**Precedence:** law and Meta's current policies, then this repo's rules and the owner's recorded decisions (the stricter rule wins), then the standard, then its templates. If two rules point in different directions and neither is clearly stricter, stop and ask the owner. This standard is documentation and a review process. It unlocks nothing in "Forbidden until explicitly unlocked": no ROAS or ad-spend figures, no attribution reporting, no AI features, no new automation, no Google Ads calls.

**The chain.** offer, distinct concept hypotheses, creative matrix, campaign structure, landing-page match, measurement, review. A deliverable that skips a link is not finished.

**Rules.**
1. Build a portfolio of *materially different* motivations and messages, not crops, resizes, synonyms or colour swaps. Tag every creative NEW CONCEPT or PURPOSEFUL ITERATION (of which concept, why, with data that the parent has potential). No fixed creative counts, no "Andromeda hacks". Meta does not require 10, 20 or 50 creatives per ad set.
2. Small local dental budgets (about EUR 400/month): start with three distinct concepts and one prospecting ad set. A starting heuristic, not a quota. Do not fragment ad sets. Choose the campaign objective only after checking the events, the business goal, compliance and current Ads Manager options.
3. Judge results by qualified and attended consultations, then treatment starts and revenue, never by cheap leads or clicks alone. Own B2B ads and non-dental clients adapt the outcome chain (qualified, booked, attended, client or purchase). Dental-only items (clinician sign-off) do not apply to them.
4. Website landing pages, not Meta Instant Forms. The platform's existing lead source of origin is kept; the creative ID goes in `utm_content` and matches the ad name. No follow-up-reminder features and no new tracking pipelines, schema or API under this standard.
5. Nothing sensitive goes to Meta: no conditions, diagnoses, treatment plans, clinical notes, appointment purpose, clinical form answers or outcomes, via Pixel, Conversions API, URLs (path, query, fragment), referrers, parameters, event names, advanced matching or offline uploads. Renaming an event does not make a sensitive payload acceptable.
6. In this repo that means: an event reaches Meta only if the client has approved it (`integrations.approved_events`, see `META_EVENT_ALLOWLIST.md` where present); a new or changed event, parameter or destination is a request to the owner for review against current Meta policy, never something to just build; patient data is never logged.
7. Every claim, price, credential, offer, testimonial and comparison needs verifiable proof; never invent proof. No guarantees, invented discounts or scarcity, fear or pressure. No wording that implies the viewer's health status or a personal attribute. No before/after images unless the owner's current rules allow them (default: none). Treatment-related claims need a named clinician's sign-off (dental clients).
8. Natural, spoken Bulgarian for Bulgarian audiences. Mark statements as **[Meta-documented]**, **[ClearAdvance heuristic]** or **[Our data]**, so a heuristic is never presented as Meta policy.

**Approval gate, before anything is called final.** Check: one commercial goal and one CTA; each concept has a motivation and a falsifiable hypothesis; each is distinct from live concepts or a labelled iteration; claims and proof are verified; copy is local and natural; required approvals are in place; the landing page delivers the exact ad promise on a phone; creative IDs and lawful attribution are planned; success is defined downstream of clicks. Report PASS, PARTIAL PASS or FAIL, with the exceptions.

**Pending approvals block publication.** A required approval that is not recorded (named clinician sign-off on treatment claims; the owner's or client's approval of claims for other work; written permission for third-party marks or likenesses; the current Bulgarian dental advertising rules, which are still unconfirmed; the owner's OK for any launch action) means the work is **not publishable**, whatever else passes. PARTIAL PASS may continue as a draft only, with the open approvals listed first. FAIL is not sent to design and not called ready.

**Boundaries.** Never launch, activate, edit or pause a campaign, ad or audience, change spend, change a Pixel, dataset or Conversions API setting, upload to an ad account, send live events or deploy, without the owner's explicit OK for that action. That includes any Meta Ads connector tool that writes. Read-only analysis is fine when asked.

**Full documents.** The playbook, brief template, QA checklist and review template live in the owner's master folder, `marketing/meta-andromeda-standard/`, which is not part of this repository and may not be reachable from your session. If you cannot open them, work from this block; for strategy, copy or creative work ask the owner for the playbook instead of improvising beyond it.
<!-- END:clearadvance-meta-standard -->

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

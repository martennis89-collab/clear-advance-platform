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

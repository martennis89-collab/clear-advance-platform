# Patient follow-up — what is built, what is not, and what needs a decision

Written 21 November 2026 for the branch `followups/phase-1`. Source brief:
"ClearAdvance Follow-up & Treatment Conversion System — Implementation Plan v1.0".
Unlock and its limits: `CLAUDE.md`, "Unlocked 2026-11-21".

## Status in one paragraph

Everything below is code and SQL files on a branch. **No migration has been applied to
any Supabase project, nothing is deployed, and no e-mail has been sent to anyone.** The
module was exercised only against an in-memory Postgres (pglite) with synthetic people
and a fake mail provider. Merging this branch to `main` deploys the code to production on
Vercel; with the migrations not yet applied and every switch off, the deployed code does
nothing visible (the follow-up links do not appear, the screens say "not switched on").

## 1. Audit: what was already here, and how it is used

| Area | What exists (verified in code) | What the follow-up module does with it |
|---|---|---|
| Tenancy | `organizations`, `organization_members` (owner, admin, member, viewer), `profiles.is_platform_admin`; RLS helpers `app.is_org_member`, `app.can_manage_org`, `app.is_platform_admin` | Reused as is. One helper added: `app.is_org_admin` (owner, admin, platform admin) for publishing and switching sequences on |
| Leads | `leads` with real contacts, written only by `lib/leads/create.ts`; statuses `new, contacted, qualified, booked, attended, won, lost`; `lead_status_history` by trigger | **Read only.** No status added or renamed. No follow-up code writes `leads` |
| Appointments | `appointments` with `scheduled, attended, no_show, cancelled`; a trigger moves the lead to Booked / Attended | **Read only.** No-show and cancelled are taken from here. The follow-up screens record attendance by calling the existing `updateAppointmentStatus` action |
| Sales | `sales`; a trigger moves the lead to Won | **Read only.** A sale is treated as "treatment accepted". It is not a start |
| Conversion events | `tracking_events`, written only by triggers from `lead_status_history` and `sales`, delivered to Meta / a container | **Untouched.** Recording a follow-up outcome produces no status change and no event (pinned by a test). No follow-up data goes to any ad platform |
| E-mail | Resend over `fetch` in `lib/patient-email.ts`, `lib/notify.ts`, `lib/booking-alert.ts`; `organizations.patient_email_from` / `patient_email_reply_to`, null = send nothing | The provider adapter (`lib/followups/provider.ts`) is the same call plus an idempotency key. The same two columns are the sending identity. Unconfigured still means "send nothing" |
| Immediate enquiry confirmation | `sendLeadConfirmation` already e-mails the patient when a lead arrives | Left alone. The default "enquiry not booked" sequence therefore sends **nothing** and only reminds the team (see decision D7) |
| Scheduling | `vercel.json`: three daily crons. `lib/cron-auth.ts`. Supabase `pg_cron` + `pg_net` calls `/api/v1/dispatch` every minute (migration 0017) | A worker route is added but **not scheduled** (decision D1) |
| Erasure | `erase_lead`, `purge_test_data`, `delete_client` | Follow-up rows cascade from the lead and from the organisation. Pinned by tests. The do-not-send list survives erasure as hashes only |
| UI | `/o/[org]` for clinics (Bulgarian, English per organisation), `/admin` for operators (English) | Same components, colours and tone. No second design system |

## 2. The mapping decision

The brief's lifecycle has eleven stages; the pipeline has seven statuses. Rather than add
statuses (which would create conversion events), the stage is **derived**:

```
leads.status + latest appointment + lead_followups row  ->  followup_lead_state.stage
```

| Stage | Comes from |
|---|---|
| `new_enquiry` | status `new` |
| `contacted` | status `contacted` or `qualified` |
| `consultation_booked` | status `booked`, latest appointment scheduled (or none) |
| `consultation_no_show` / `consultation_cancelled` | status `booked`, latest appointment `no_show` / `cancelled` |
| `consultation_attended` | status `attended`, nothing recorded since |
| `treatment_proposed`, `decision_pending` (+ reason, + callback date) | status `attended` and `lead_followups.post_stage` |
| `treatment_accepted` | status `won` (a sale), or status `attended` and `accepted_on` set |
| `treatment_started` | `started_on` set — only ever by a person confirming a date |
| `closed_not_proceeding` | status `lost` |

The CASE expression in the view `followup_lead_state` (migration 0034) is the only place
this is written. Application code reads `stage` and never recomputes it.

Consequences worth knowing:

- **Unknown is stored as unknown.** A consultation whose time has passed while the
  appointment is still "scheduled" is `outcome_unconfirmed`: a flag, a task for the
  clinic, and no enrolment. A lead that accepted and has no start date is shown as
  "accepted, start not confirmed". Nothing anywhere computes "did not start".
- **The module learns about changes by looking, not by being told.** Stages change in
  code that does not know this module exists (lead page, triggers, `/api/v1/outcomes`).
  `reconcile` compares each lead's stage with the stage last acted on and reacts to the
  difference. It runs when a clinic opens the Today screen and when the worker runs.
- **Switching the module on does not enrol history.** Leads that arrived before
  `enabled_at` are recorded where they stand and nothing more.
- **The safety property is the check at the moment of sending**, not the reaction. Several
  writes cannot be one transaction through the Supabase client, so a reaction can be late
  or missing. Every step is re-checked against the lead's current state when it comes due
  (`sendBlockedBy` in `lib/followups/sequences.ts`). A missing reaction costs a message
  that was not sent, never one that should not have been.

## 3. Data model (migrations 0034 and 0035)

All tenant tables carry `organization_id`, have RLS enabled and policies in the same
migration, reference the lead through the composite key `(lead_id, organization_id)`, and
are re-runnable. `followup_global` is the one platform-wide table.

| Table | Purpose | Who writes |
|---|---|---|
| `followup_global` | Database half of the kill switch. One row; paused by default | Platform admin |
| `followup_settings` | Per clinic: module on/off, sending on/off, pause, quiet hours, approved purposes, contact details | Row created and the two switches changed by a platform admin only (trigger); the rest by an owner |
| `lead_followups` | What the clinic recorded after the consultation; flags; the stage last acted on; version; unsubscribe token | Operators (owner, admin, member) |
| `followup_events` | Append-only history. Codes and dates, never message text | Operators, signed as themselves; the worker |
| `followup_consents` | One row per permission decision, per purpose (`service`, `follow_up`, `marketing`). Latest wins; none means no | Operators; the unsubscribe link |
| `followup_suppressions` | Do-not-send list, as SHA-256 of the address | Operators; the worker. No update or delete for anyone signed in |
| `followup_tasks` | Staff tasks, created once per cause | Operators; the worker |
| `followup_templates`, `followup_template_versions` | The clinic's own copies of the wording, versioned. Published versions are immutable (trigger) | Drafts by operators; publishing by an owner (trigger) |
| `followup_sequences`, `followup_sequence_versions` | Sequences as data. Created as drafts | Switching on by an owner (trigger) |
| `followup_enrolments` | One lead in one sequence version. Unique per cause | Operators (through the engine); the worker |
| `followup_actions` | The outbox. Claimed with `claim_followup_actions` (service role only, `skip locked`) | The engine; the worker |
| `followup_messages` | Every message word for word, with the template version | The worker. Staff may insert only a test addressed to no lead |
| `followup_message_events` | Provider events, unique per provider event id | The webhook (service role) |
| `followup_inbound` | The fact that a patient replied. Not the text | Operators |

The master library (13 templates, 8 sequences) is **code**, not a table
(`lib/followups/templates.ts`, `sequences.ts`). A clinic's copy records which master
version it started from; a new master never overwrites a copy.

## 4. What is built

| Phase | Built | Evidence |
|---|---|---|
| 1 Audit | This file | — |
| 2 Schema, RLS | Migrations 0034, 0035 | `tests/followup-database.test.mts`: 10 tests — RLS on every table, nothing granted to anon, cross-clinic read and write refused in every table and through the view, viewer / receptionist / owner / platform admin limits, immutability of published wording, sent messages and history, erasure, client deletion, both migrations re-runnable |
| 3 Clinic workspace | `/o/[org]/follow-ups` (Today: six sections, counts, quick attendance, tasks); `/o/[org]/follow-ups/[lead]` (outcomes with reasons, corrections, permissions, pause, do-not-contact, reply, tasks, automation, messages, history); `/admin/follow-ups` (switches and counts only) | Type-checked and built. **Not exercised in a browser** (see section 6) |
| 4 Templates and sequences | Clinic copies provisioned as drafts; draft / publish / restore version / restore master; tag whitelist; escaped renderer; editor with live preview and phone width; test send to the signed-in person only; sequences listed with their blockers, switched on by an owner | Scenario tests; editor not exercised in a browser |
| 5 Worker | `lib/followups/worker.ts`, `GET/POST /api/v1/followups/run`; send-time guard; idempotency key in the outbox, the message table and at the provider; three attempts with back-off; quiet hours hold a step; pauses drop it; delivery webhook with signature check; unsubscribe page `/u/<token>`; global switch (environment + database); per-clinic switch | Scenario tests with a fake provider; `tests/followup-webhook.test.mts` |
| 6 Scenarios | `tests/followup.test.mts`: 31 tests | See the table below |

Scenarios from the brief and where each is tested (`tests/followup.test.mts` unless noted):

| Scenario | Result |
|---|---|
| Same trigger noticed twice, and by two workers at once | One enrolment, one task or send per step |
| Treatment started just before a send | Not sent; rest cancelled. Also when the reaction never ran: stopped by the send-time check, reason on file |
| Reply before the next step | Sequence paused, task created, nothing sent; resumes only when staff say so |
| Outcome unknown | Flag and one task; no post-consultation enrolment; cleared when answered |
| Opt-out, permanent bounce, complaint, do-not-contact | Sequences stopped; address suppressed by hash for that clinic only; duplicate and late webhooks change nothing |
| Template changed while enrolled | A scheduled step keeps the version pinned when it was scheduled; later steps use what is published then; a draft changes nothing live |
| Provider time-out | Retried with the same key: one message. Three failures: marked failed, task for a person |
| Wrong outcome corrected | Enrolment stopped, steps cancelled, correction and reason in history |
| Cross-tenant | Another clinic's staff, using the same service code with their own session, can read and change nothing (also `followup-database.test.mts`) |
| Appointment moved | Old reminder cancelled, new confirmation and reminder |
| Required tag missing | Not sent; task naming the missing fields |
| Marketing without permission | Never starts from an enquiry; cannot be switched on without the purpose approved; needs an unsubscribe link or is not sent |
| Every switch | Environment flag, no provider, global pause, clinic switch off, clinic pause, no sender: each alone stops sending, with the reason recorded and the provider never called |
| Two people edit one lead | Second save refused by version |
| Nothing a patient typed becomes markup; links only https | Renderer tests |
| Patient data in logs | A failing provider run is captured and checked for names, addresses and subjects |

## 5. The switches — why nothing can be sent by accident

A message is handed to the mail provider only if **all** of these are true at that moment:

1. `FOLLOWUP_SENDING` is exactly the string `true` (environment). Unset in every environment today.
2. `RESEND_API_KEY` is present.
3. `followup_global.sending_paused` is false. Default: true. Changed in `/admin/follow-ups`.
4. `followup_settings.enabled` and `sending_enabled` are true for the clinic. Default: no row at all. Platform admin only, enforced by a database trigger.
5. The clinic has not pressed its own pause.
6. `organizations.patient_email_from` is set.
7. The clinic has approved the message's purpose.
8. The sequence was switched on by an owner, which requires every template in it to be published by an owner.
9. The lead has a recorded permission for that purpose, an address that is not suppressed, no reply waiting, no "do not contact", no unconfirmed outcome, and has not moved past the step.
10. Every tag the message uses has a value.

The same ten apply to a test send, except 7–9 (a test goes only to the signed-in person,
with example values and a banner).

## 6. What is simulated or not verified — read before trusting anything above

- **The real provider call has never run.** Tests use a fake. `lib/followups/provider.ts`
  is the same `fetch` as `lib/patient-email.ts` plus an `Idempotency-Key` header, but it
  has not been exercised against Resend.
- **The screens were not opened in a browser.** There is no local Supabase on the machine
  this was built on (Docker not running) and it must not be pointed at production. The
  pages type-check and `next build` succeeds; nobody has clicked through them.
- **The migrations ran only in pglite.** Not in a real Supabase project. The view uses
  `security_invoker`, which needs Postgres 15 or later.
- **`npm run verify:isolation` was not run and does not cover the new tables.** It needs a
  running Supabase stack. The pglite tests ask the same questions of the same SQL.
- **The Resend webhook payload shape** (`email.bounced` with `data.bounce.type`
  `Permanent` / `Temporary`, `svix-*` headers) is taken from Resend's documentation as
  read on 21 November 2026, not from a real delivery.
- **The Bulgarian wording** of the 13 templates and of the screens is a first draft. It
  has not been reviewed by a native-speaking clinician or by a lawyer.
- **The English wording** of the 13 templates and of the task titles (added 22 November
  2026 for clinics whose language is English) is likewise a first draft, unreviewed. A
  clinic receives the library in its own language; drafts nobody has edited or published
  follow a later change of the clinic's language, anything edited or approved does not.
  The example values in the editor preview (patient name, clinic, dates) are still Bulgarian.
- **Replies are not received by this application.** They go to the clinic's own mailbox
  (`patient_email_reply_to`). A reply pauses automation only when a member of staff
  records it on the lead's follow-up page. Until then the next step can still be sent.
- **Volume.** Reads are capped at PostgREST's 1,000 rows and reconciliation at 500 leads a
  pass. Honest at one clinic's volume, as the existing admin page says of itself.

## 7. Deferred

Not built, and why:

- Scheduling of the worker (decision D1).
- Inbound reply handling and an inbox (needs an inbound address per clinic; decision D5).
- A step editor for sequences. Steps are shown, not edited; `cleanSteps` validates the shape and is not yet called from a screen.
- Operator editing of the master library in the console (it is code; a change is a pull request).
- Agency account managers with assigned clinics (decision D8).
- Per-step sending windows, frequency caps across sequences, message budgets.
- Message retention and purge (decision D9).
- SMS, Viber, AI drafting: locked in `CLAUDE.md`. The `channel` columns accept only `email`.

## 8. Collisions with items still locked in `CLAUDE.md`

Built to the minimum; listed here rather than decided:

| Brief asks for | Locked item | What was built instead |
|---|---|---|
| Clinic and agency reporting dashboards, funnel, cohort views (§11) | "Attribution reporting, dashboards with charts, exports, filters" | Six counts on the Today screen and a table of counts per client in `/admin/follow-ups`. No charts, rates, filters or exports |
| Cost per lead, cost per booked consultation, message cost (§11) | "ROAS, cost and ad-spend figures of any kind" | Nothing |
| Pipeline with filters by service, source, coordinator (§2) | "filters" | Nothing. The Today screen is fixed sections |
| "Follow-up-associated starts", lift tests (§11) | Attribution reporting | Nothing |
| Billing / usage, billable units (§2, §8) | "Billing" | Nothing |
| SMS, Viber adapters (§9, phase 5) | "SMS" | Nothing; the schema refuses any channel but e-mail |
| AI drafting (phase 5) | "AI features of any kind" | Nothing |
| Self-service adoption, onboarding clone (phase 2, 5) | "client onboarding wizard", "self-serve signup" | An operator switches the module on per client; that provisions the drafts |

## 9. Decisions for Martin

| # | Decision | What the code does until then |
|---|---|---|
| D1 | **How often the worker runs, and from where.** `vercel.json` has only daily crons; a sub-daily Vercel cron depends on the plan, and adding one that the plan does not allow fails the deployment. The alternative already used for `/api/v1/dispatch` is Supabase `pg_cron` + `pg_net` with two Vault secrets (migration 0017). Every 10–15 minutes is enough: reminders and quiet hours are in hours | **Nothing is scheduled.** `vercel.json` is unchanged. The route exists (`GET` with `CRON_SECRET`, `POST` with `FOLLOWUP_RUN_SECRET`). Tasks and outcomes still update when a clinic opens Today; no message can go out without the worker |
| D2 | **Legal review of each purpose under Bulgarian law** (Electronic Communications Act, GDPR): is an appointment confirmation and reminder a service message; is a post-consultation check-in covered by anything short of explicit consent; what wording must a marketing message carry | Three separate purposes; each needs its own recorded permission; `follow_up` and `marketing` are never implied; all sequences off |
| D3 | **Sender-domain verification per clinic** (SPF, DKIM, DMARC in Resend, in which Resend account) | `patient_email_from` being set is taken to mean "verified", as `lib/patient-email.ts` already does. There is no separate "verified" flag |
| D4 | **Whether a pause drops or holds steps that come due.** Holding risks a burst of stale messages when the pause is lifted; dropping loses them | **Drops**, with the reason recorded, for the clinic pause, the global pause and the per-clinic switch. Quiet hours hold. A per-lead pause holds |
| D5 | **Replies.** Staff recording a reply by hand is the only way automation learns of one. An inbound address per clinic (Resend inbound) would make it automatic, and would mean storing patients' replies here | Manual. The text of a reply is never stored |
| D6 | **Is "accepted the privacy notice on the enquiry form" a sufficient basis for service messages** (appointment confirmation, reminder, no-show)? | Yes: `service` is taken from `leads.consent_privacy`, the same basis the existing confirmation e-mail acts on. A recorded withdrawal overrides it |
| D7 | **The enquiry confirmation.** The existing immediate e-mail and the `enquiry_received` template say the same thing | The existing e-mail keeps sending; the template is in the library and no default sequence uses it |
| D8 | **Operator access to patients.** The brief wants agency staff to see named patients only by assignment. Today every platform admin can read every clinic's leads, and that is true of these tables too | Unchanged: platform admins read across clinics. The operator overview itself shows counts only |
| D9 | **How long message bodies are kept.** They hold a patient's address and the text sent | Kept until the lead is erased or the client deleted. No purge job |
| D10 | **`leads.consent_marketing`** records consent to advertising cookies on the landing page. Is it also consent to marketing e-mail? | No. A marketing sequence starts only from a permission a member of staff recorded |

## 10. Rollout checklist

Each step is a separate, deliberate act. None has been done.

- [ ] Review this pull request. **Merging to `main` deploys to production.**
- [ ] Apply `0034_followup_state.sql` and `0035_followup_messaging.sql` to a **non-production** Supabase project first; run `npm run verify:isolation` there after extending it to the new tables.
- [ ] Open the screens against that project with synthetic leads; walk the Today screen, an outcome, a correction, a template edit and publish.
- [ ] Have the Bulgarian wording reviewed (templates and screens).
- [ ] Decide D1–D10.
- [ ] Apply the two migrations to production (Martin's approval). The code tolerates their absence, so the order relative to the merge does not matter; until they are applied the module is simply not there.
- [ ] `/admin/follow-ups`: switch the module on for one clinic. This sends nothing. Staff can now record outcomes and work tasks.
- [ ] With the clinic's owner: fill in contact details, review and publish each template, approve purposes.
- [ ] Verify the clinic's sending domain; set `patient_email_from` and `patient_email_reply_to`.
- [ ] Create the Resend webhook for `email.delivered`, `email.bounced`, `email.complained` to `/api/v1/followups/resend`; set `FOLLOWUP_RESEND_WEBHOOK_SECRET`.
- [ ] Schedule the worker (D1).
- [ ] Only then, with explicit approval: set `FOLLOWUP_SENDING=true`, allow sending for the clinic, lift the global pause, and send a test to yourself from the template editor.
- [ ] The owner switches on one service sequence. Watch the first days: "not sent" reasons on each lead, tasks, the do-not-send list.

To stop everything at once: "Pause all sending now" in `/admin/follow-ups`, or unset
`FOLLOWUP_SENDING`. To remove the module from a clinic: switch it off there; its data stays.
Rollback of the code is a revert of the merge; the tables can stay, unused.

## 11. Where things are

```
supabase/migrations/0034_followup_state.sql        state, history, permissions, tasks, settings, the view
supabase/migrations/0035_followup_messaging.sql    wording, sequences, outbox, messages
lib/followups/domain.ts        stages, reasons, outcome rules, Today sections, counts   (pure)
lib/followups/templates.ts     tag whitelist, validation, renderer, master templates    (pure)
lib/followups/sequences.ts     master sequences, quiet hours, sendBlockedBy             (pure)
lib/followups/store.ts         small reads and writes; permissions; suppression hash
lib/followups/engine.ts        reconcile, react, enrol, outcomes, replies, opt-out
lib/followups/library.ts       a clinic's templates and sequences; tag values; test send
lib/followups/worker.ts        the outbox worker; provider events
lib/followups/provider.ts      Resend adapter and the environment switch
lib/followups/webhook.ts       webhook signature and event mapping
app/o/[org]/follow-ups/        clinic screens and actions
app/admin/follow-ups/          operator switches and counts
app/api/v1/followups/run       worker route (not scheduled)
app/api/v1/followups/resend    delivery webhook
app/u/[token]                  unsubscribe page
tests/followup*.mts            43 tests and their harness
```

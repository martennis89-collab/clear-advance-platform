# Marketing OS: requirements audit

The specification, part by part, against what exists on 26 November 2026. Written to be
checked, so it says "not built" where that is the case.

## How to read "verified"

Four levels, used precisely:

| Level | Meaning |
|---|---|
| **Browser** | Done by hand-driven Chromium against a local Postgres with every migration applied and PostgREST in front of it, signed in as a real user under row level security |
| **Tested** | Covered by an automated test on the real migrations (in-memory Postgres) |
| **Rendered** | The page was opened in the browser with realistic records and showed no error; its forms were not submitted |
| **Built** | Code exists and typechecks. Not exercised |

The local stack was Postgres 16 + PostgREST + a small stand-in for Supabase Auth, because
the Supabase container images could not be downloaded in the build environment. It is
the real database and the real REST layer. It is **not** Supabase Auth and it has **no
Storage service**, so sign-in was a stand-in and **no file upload was ever exercised**.

Nothing was run against Meta, Higgsfield or an AI provider. No credentials were supplied.

## Numbers

- Automated tests: **433 in the suite, 432 pass.** 141 are new for this module
  (domain 63, database 17, security 17, integrations 22, AI 12, content 10).
- The one failure, `tests/newsletter-analytics.test.mts`, is in the newsletter module and
  **also fails on the untouched `main` commit**: it depends on the calendar date and
  started failing when the date passed 25 November. Not caused by this work, not fixed.
- One existing test was changed: `tests/delete-client.test.mts` now ignores foreign keys
  with `ON DELETE SET NULL` (they cannot block a delete). The marketing client's link to
  its organisation is the first such key.
- `npm run typecheck`: clean. `npm run build`: succeeds.
- Seed library: 9 playbooks, 63 angles, 138 concepts, 277 hooks, 45 knowledge items,
  14 prompts.

## What was done in the browser

- Every `/marketing` route opened as a platform admin with an empty database, then again
  with realistic records: no server error, no console error.
- Master library loaded through its button.
- Known-client setup for Dr Anton Petev: draft created, terms loaded as unconfirmed, no
  organisation invented.
- The onboarding wizard, steps 1 to 7, to activation: brand saved, Invisalign assigned,
  playbook version pinned, 17 of 36 concepts held for unverified facts with the reason,
  7 onboarding tasks created.
- A brief built in the studio's builder, sent for review and approved; the review task
  closed itself.
- A task created; an opportunity converted to a task; a report draft generated.
- A playbook version published by a director; the client was offered the update and not
  moved.
- AI strategist asked a question with no AI configured: answered from records, labelled.
- Access: a clinic owner, a signed-in user with no access and an anonymous visitor get
  404 (or the login page) on every marketing page, export and search endpoint tried. A
  marketing director who is not a platform admin reaches the Marketing OS and gets 404 on
  `/admin` and on a clinic's dashboard and leads. A producer is shown no Approve button.
- 30 pages at 375 px wide.

Created through the real service functions on that stack rather than by clicking:
clients, briefs, assets (by link), a campaign, a 38-row performance import, an
experiment and its evaluation. So those functions ran under real row level security,
but their **forms** were only rendered.

## Not exercised at all

File upload and storage. Asset approval by clicking. The campaign plan form. The CSV
import screen's mapping step. Experiment evaluation by clicking. Research save, import
and research-to-concept. The offer builder. Calendar rescheduling. Settings edits.
Knowledge editing, version compare and restore. Matrix overrides. Economics model
saving. Bulk task operations. The command palette. The print layout. Every Integration
Centre action. The worker route beyond "401 without a secret". Tablet widths. Any
accessibility tooling. The existing clinic screens beyond one landing page.

## Requirement by requirement

**Parts I-II: vision, existing application, architecture**

| Requirement | State |
|---|---|
| Integrated into the existing application; no second auth, CRM or app | Done. Same deployable, database and login |
| Existing functionality protected | Tested by the existing 292 tests (291 pass; see above). No existing table altered. Existing clinic screens not walked in the browser |
| Modular monolith with domain boundaries | Done (`MARKETING-OS.md` §3) |
| Domain events | **Not built as an event system.** Service functions plus eight fixed automations do the work the examples describe |
| Durable, idempotent background processing | Partial. One worker route, idempotent by dedupe keys, tested. **Not scheduled.** No queue |
| Zod, TanStack Table/Query, Recharts, drag-and-drop, dark mode | **None used.** The repository has none of them and the module follows it. There are no charts |
| pgvector / semantic search | **Not built.** Search is substring matching across 15 record types |
| Vitest and Playwright in the repository | **Not added.** Tests use the repository's `node:test`. The browser scripts used for QA are not committed |
| Thumbnails, asset versioning, hash deduplication | Versioning and deduplication tested. **No thumbnail generation**: images are shown from signed links at full size |
| Structured logs, sync logs, AI usage logs, health | Sync runs, AI usage and an audit trail are tables. **No error-monitoring hook, no new health check** |

**Part III: design and navigation**

| Requirement | State |
|---|---|
| Sixteen areas, grouped | Done: six groups in the sidebar. Rendered |
| Global search, command palette | Built; search endpoint verified to 404 for outsiders. Palette interaction not exercised |
| Client switcher, breadcrumbs, saved views, quick create | Built |
| Treatment switcher | Only on the coverage matrix |
| Recently viewed, favourites | **Not built**, except favourite assets and saved views |
| Keyboard shortcuts | Ctrl/Cmd+K only |
| Table, board, matrix, gallery, calendar views | Built |
| Light and dark mode | Light only; the application has no dark mode |
| Responsive | 29 of 30 pages have no sideways scroll at 375 px. **Known defect:** `/marketing/strategist` scrolls 44 px sideways on a phone; cause not found |

**Parts IV-VII: intelligence, methodology, playbooks, B2B**

| Requirement | State |
|---|---|
| Versioned knowledge with source, evidence class, confidence, approval | Built and rendered. Editing, compare and restore not exercised |
| Distinguishing platform requirements, documentation, expert opinion, operating rules, hypotheses, observations, validated findings | Done; seven classes, shown on every item |
| Inheritance: master → treatment → client, with overrides and effective preview | Tested (pinning, overrides, history kept) and seen in the browser |
| Update notifications, change comparison | Browser |
| **Selective** acceptance of updates | **Not built.** A client accepts a whole version or stays |
| Rollback | Knowledge and prompts: built. **Playbooks: not built** |
| Patient Acquisition Engine, Andromeda principles, value equation, customer principles, awareness, testing framework | Loaded. Methodology name editable |
| Official Meta documentation references | **None loaded.** A placeholder item says a person must add and review them. No Andromeda requirement or number is claimed |
| Invisalign playbook: 12 angles, ≥3 concepts and ≥5 hooks each, personas, motivations, objections | Done and tested: 36 concepts, 73 hooks, 14 personas, 15 motivations, 17 objections |
| Seven starter playbooks | Done, marked starter. **Thinner than Invisalign**: 2 concepts per angle and shared boilerplate for restrictions, landing page and production |
| B2B playbook, 15 angles, CTA „Заяви разговор с нас“ | Done and tested |
| Treatments addable without code | Built |

Content caveats that matter:

- **The Bulgarian copy has not been read by a native speaker.** It passes an automated
  check for guarantees, superlatives and false urgency, nothing more.
- B2B angles 8 and 9 advertise the AI patient assistant, which per `CLAUDE.md` is a
  one-clinic pilot that is not switched on. They should not run until it is.
- "Invisalign" is used as a brand name in copy. Nothing enforces that a clinic is a
  verified provider.
- 34 of 45 knowledge items are loaded as approved because they restate the
  specification. That approval is the loader's, not a person's.

**Parts VIII-IX: clients and the matrix**

| Requirement | State |
|---|---|
| Client workspace | Eight tabs, rendered. Reports and integrations are not tabs on the client; they are filtered views elsewhere |
| Onboarding wizard with drafts and a review step | Browser |
| Automatic assignment of playbooks, tasks, standards | Browser and tested |
| Unsuitable concepts held with a reason | Browser and tested |
| Existing clients, linked not duplicated; Petev's terms unconfirmed | Browser. ClearAdvance and Diamond set-up use the same code path and were not clicked |
| Import and reconciliation of Higgsfield projects and spreadsheets | **Partial.** Performance CSV and research CSV only. Existing creatives are uploaded one at a time. No Higgsfield import |
| Cross-client matrix with filters, saved views, search, export | Rendered; the export endpoint verified for access. **No date filter. No performance figures in cells** |
| Three separate statuses, derived, with audited manual overrides | Tested extensively; rendered |

**Parts X-XI: studio and library**

| Requirement | State |
|---|---|
| Brief builder from effective configuration | Browser |
| Editable structured briefs, versions, compare, copy, export | Create and approve in the browser; edit, compare and export built |
| Selecting brand assets and reference creatives in the builder | **Not built** |
| Generating copy variations | **Not built.** The brief uses the concept's copy |
| Requesting creative generation | **Not built** (no Higgsfield API) |
| Higgsfield prompt export and manual workflow | Rendered |
| Diversity checker | Built and tested. **It is a word-overlap heuristic, not AI**, and says it knows nothing of Meta's grouping |
| Asset upload, metadata, preview | Built. **Never exercised**: no storage service locally |
| Review, annotate, request revision, approve | Built with a 15-item checklist. "Annotate" is a review note and comments, not marks on the image |
| Rights and patient-consent rules | Tested: the database refuses approval without them |
| Bulk tag, favourites, version compare, duplicate detection | Built; duplicate detection tested |
| Collections, secure sharing, bulk download | **Not built** |
| Naming convention | Tested, round-trips. Agency code is a setting; **the pattern itself is not configurable** |

**Parts XII-XIII: campaigns and testing**

| Requirement | State |
|---|---|
| Campaign planning, launch checklist, approval, preview | Rendered |
| Default architecture and budget heuristics, labelled as heuristics | Built; heuristics editable |
| Meta read integration | Built, fixture-tested, **never run live**, field names unverified |
| Meta writes behind approval | **Not built, deliberately** (`MARKETING-OS.md` D9). A dry-run payload is shown |
| Publication versus delivery kept apart; status from data | Tested; seen with imported data |
| Manual linking and confirmation | Rendered |
| Experiments with every required field; observational versus controlled | Rendered; evaluation tested |
| Decision support with evidence, reasoning, confidence, impact, action, risk; configurable thresholds; no universal rules | Tested |
| Evidence quality, inconclusive outcomes, no manufactured significance | Tested. One statistical test (two proportions), refused for small samples |

**Part XIV: research**

Built: records, filters, CSV import, analysis by a person, research-to-concept with a
duplication check. **None of it exercised.** No screenshot upload on a research record.
Ad Library adapter untested against the real API.

**Parts XV-XVII: performance, economics, cross-client**

| Requirement | State |
|---|---|
| Full funnel from spend to accepted treatment | Rendered with realistic data; arithmetic tested |
| Contact attempts; treatment proposals; treatment starts as distinct from acceptance | **Not available.** The CRM has "contacted" and "won". The follow-up module's finer stages are not read |
| Collected revenue | **Not tracked anywhere in the platform.** Not shown |
| Landing page visitors | Only if present in an imported file |
| Attribution by exact identifier; unattributed never assigned | Tested and rendered |
| First and last touch, attribution confidence, authorised reconciliation of unattributed enquiries | **Not built.** A lead carries one set of identifiers |
| Event-date versus cohort reporting stated | Rendered on the page |
| Every denominator defined, zero handled | Tested |
| Privacy defaults, event allowlist, audit interface | Nothing is sent anywhere. The allowlist is a setting that sends nothing. The "audit interface" is one settings tab |
| Economics calculator, three scenarios, saved models, actual versus forecast | Rendered; arithmetic tested; saving not exercised |
| Learnings, promotion to master with review | Tested |
| Cross-client comparison | By angle and concept only. **Not by offer, persona, market, campaign structure, landing page or follow-up** |
| Opportunity engine with dismiss, defer, approve, convert | Tested; convert done in the browser. Ten kinds of opportunity, all rule-based |

**Part XVIII: AI strategist**

Built: provider adapter (Anthropic and OpenAI), retrieval from records, untrusted-data
wrapping, draft proposals a person must create, usage logging, prompt library with
versions and approval. Tested with fixtures. **Never run with a model.** Without a key it
answers from records, which was done in the browser.

One thing to check before switching it on: the Anthropic adapter sends a refusal-fallback
option and a beta header that the engineer took from current guidance. It has not been
run, so a first call may be rejected until that is adjusted.

Not built: testing a prompt from the prompt screen; a dedicated clinical-claim review
flow (the prompt exists; the review aid is the keyword scan and the checklist).

**Parts XIX-XX: operations and reporting**

| Requirement | State |
|---|---|
| Command Centre with founder and director views | Rendered both |
| Calendar: month, week, agenda, filters, export | Rendered. Rescheduling is by a date form, **not drag and drop**. One fixed time zone (Europe/Sofia). The export is a download, not a subscribable feed |
| Weekly rhythm | Loaded; editable |
| Tasks: list, board, dependencies, recurrence, comments, mentions, bulk | Create done in the browser; the rest built |
| Attachments | **Not built.** Link an asset or a URL |
| Approval workflows for the nine listed things | Enforced by database triggers and tested for briefs, assets, offers, campaigns, reports, knowledge, prompts, learnings and playbook versions. **Brand profiles, budget changes and experiment decisions have no approval step** |
| Director workspace with SOPs and glossary | Rendered |
| Reports: periods, kinds, drafts, approval, history, freshness, missing-data warnings | Draft generated in the browser; approval built |
| PDF | Through the browser's print dialog. **No PDF is generated by the application** |
| Shareable authorised views; branded templates | **Not built** |
| Never sent automatically | True: nothing in this module sends anything |
| Clinic-facing visibility | Not exposed. Clinics see nothing |

**Parts XXI-XXV: integrations, data, security, automation, imports**

| Requirement | State |
|---|---|
| Integration Centre with status, requirements, capabilities, history, test, sync | Rendered. No action pressed |
| Credentials configured in the interface, per organisation | **Not built, deliberately.** Environment variables, one token for the agency |
| Webhooks | **Not built** |
| Typed adapters, fixtures, mock never shown as live | Tested |
| Data integrity: keys, constraints, idempotent imports and sync, audit | Tested |
| ERD and architecture diagram | In `MARKETING-OS.md` |
| Tenant isolation and granular permissions, enforced server-side | Tested (17 security tests) and checked in the browser |
| Roles: clinic administrator, clinic user | Exist as the application's own roles and have **no** access here |
| Retention settings, export and deletion workflows for marketing data | **Not built** |
| Compliance checklist | Built. A person approves; nothing here is legal or clinical sign-off |
| Automation engine: conditions, schedules, dry run, approvals | **Eight fixed rules with on/off switches.** Not configurable beyond that. Dry run exists in code, not on screen |
| Import: CSV | Built with preview, validation, duplicate handling, rollback. Tested through the service; the screen was only rendered |
| Import: XLSX, strategy documents, brand documents, Higgsfield metadata | **Not built** |
| Reconciliation workspace | **No dedicated screen.** Imported ads appear as "Unclassified" on their campaign for a person to assign. **No AI-assisted classification**; matching is by naming convention only |

**Parts XXVI-XXVIII: QA, deployment, documentation**

| Scenario | State |
|---|---|
| A. New clinic | Browser, end to end |
| B. Creative production | Brief built and approved in the browser. **Upload, review and approval of the asset not exercised** |
| C. Campaign and testing | Through service functions on the real stack with imported data; the matrix updated. Not by clicking, and not with the Meta fixture in the browser |
| D. Experiment evaluation | Through the service function; learning and task created. Not by clicking |
| E. Playbook update | Browser, to "update offered". Accepting it was tested, not clicked |
| F. Cross-client intelligence | Page rendered; aggregation and suppression not checked against hand-computed figures |
| G. Marketing director | Browser, as a non-admin director |
| H. Missing credentials | This is the only way it was ever run |
| I. Unauthorised access | Browser and 17 tests |
| J. Regression | Existing tests. Existing screens not walked |

Deployment: documented, **not performed**. Documentation: this file, `MARKETING-OS.md`,
the integration guide, the director's guide, the founder's overview. There is no
separate administrator guide; the relevant parts are in `MARKETING-OS.md` §5, §9 and §11.

## Known defects and open questions

1. **`CLAUDE.md` has no unlock for this module** and was not edited. See
   `MARKETING-OS.md` §2.
2. **An approved record can be edited in place** by anyone who can write, and stays
   approved, unless the edit goes through a function that resets it (briefs, offers and
   knowledge do; a direct change to an approved asset's file does not). Closing this
   changes who can edit what, so it was left for a decision.
3. **A campaign can be marked live without approval.** Imports create campaigns as live,
   so guarding the status would break them.
4. **"Approved by" and "status confirmed by" are not tied to the person acting** at the
   database level.
5. **Re-importing the same days and then rolling the second import back** loses the
   first import's figures for those days.
6. A manual ad status is overridden by the next Meta sync (a choice that was made for
   you; say if it should be the other way).
7. Days are UTC days for both delivery and the enquiry cohort, so figures near midnight
   Sofia time fall on the neighbouring day.
8. Client totals count every enquiry in the period; campaign and ad rows count only
   exact identifier matches. They do not add up, and the screen says so.
9. `/marketing/strategist` scrolls sideways on a phone.
10. The playbook header shows the treatment name twice when the English and Bulgarian
    names are the same.
11. The newsletter test that fails on `main`.

## What is needed from ClearAdvance

1. Decide on the `CLAUDE.md` unlock.
2. Review the branch; decide on defects 2-6.
3. Have a native speaker read the Bulgarian copy, and a clinician read the starter
   playbooks, before a client inherits them.
4. Approve applying migration 0038 and deploying.
5. Confirm each client's configuration, and Dr Anton Petev's terms.
6. Supply credentials if wanted (`INTEGRATIONS.md`) and verify the Meta field names
   against Meta's documentation before the first sync.
7. Import the history that only you have: an Ads Manager export per client, the existing
   creative files, and what you remember of past tests.

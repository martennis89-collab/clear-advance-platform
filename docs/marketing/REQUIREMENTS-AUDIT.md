# Marketing OS: final requirements audit

State on 26 November 2026, after the final completion and stabilisation run. Written to
be checked: where something is not built, not verified or depends on someone else, it
says so.

## Release status

**The branch is ready to merge and release** in the sense the completion instruction
defines: every release-critical item is built, enforced server-side and verified; the
application is usable with no external credentials; the migrations are proven not to
touch anything existing. Nothing has been deployed and no migration has been applied to
a hosted database: that needs Martin's approval at the time (`docs/marketing/RELEASE.md`).

Three things are true and should not be lost in that sentence:

1. **No integration has been run live.** There were no credentials. Meta, the Ad Library,
   Higgsfield and the AI provider are verified against fixtures and, as far as could be
   reached, against the providers' official SDK source. The providers' documentation
   websites could not be reached from the build environment.
2. **The Bulgarian copy and the clinical content have not been reviewed by a person.**
   A model improved them. The system records that neither sign-off exists and shows it.
3. **There is no staging environment.** Verification was on a local stack built from the
   real migrations, described below.

## How it was verified

| Level | Meaning |
|---|---|
| **Browser** | A workflow driven in Chromium: form opened, realistic synthetic data entered, submitted, the response read, the page reloaded, persistence and related records checked in the database, the permission checked as a lower role and by direct API request, and a bad input tried |
| **Tested** | An automated test on the real migrations in an in-memory Postgres |
| **Fixture** | Code exercised against a recorded or scripted provider response. Says nothing about the live service |

The local stack: PostgreSQL 16 for the three QA passes, and PostgreSQL 17.12 (production runs 17.6) for the final run, each with migrations 0001-0039 applied in order; PostgREST in
front of it, so row level security decided every read and write; **the real Supabase
storage service** (`supabase/storage-api`) with the private bucket; a small stand-in for
Supabase Auth (password login and JWTs: the one part that is not the real thing).
Synthetic clients, enquiries and files only.

### Numbers

| | |
|---|---|
| Automated tests | **574 of 574 pass**, on any calendar date, in memory and again with every test database on a PostgreSQL 17.12 server. 52 test files; 19 are the Marketing OS's, with 282 tests |
| Type check | Clean |
| Production build | Succeeds; 53 `/marketing` routes |
| Browser workflows | 30 workflow groups across three QA passes, all passing after fixes |
| Defects found in browser QA and fixed | About 20 in application code, 5 closed in the database (below) |
| Routes on the production build | 57 opened with realistic data: no server error, no console error, no sideways scroll |
| Responsive | 56 routes at 1440, 768 and 375 px; AI strategist additionally at 320, 390 and 430 px |
| Migration safety | 0038 + 0039 applied twice on a fresh PostgreSQL 17 database: a fingerprint of every existing column, constraint, policy, trigger, index, grant and function body is identical before and after. Results in `RELEASE.md`, "PostgreSQL 17" |
| Migration history | Production records 0001-0030 although 0031-0037 are applied. Reconciled object by object in `MIGRATION-RECONCILIATION.md`; the repair is prepared and has not been run |
| Scheduled jobs | 13 (8 rules, 5 jobs) with schedules in Europe/Sofia, a claim that prevents overlap, a global pause, and no schedule created by the release. 26 tests; the worker and the Automations screen driven on the production build |

## The six release-critical defects

| Defect | Resolution | Verified |
|---|---|---|
| **Approved asset editable while staying approved** | Database trigger. The file of an approved or ready asset cannot be changed (the error says to upload a new version). Any other approval-relevant change returns it to draft. Each version is its own row; approval history is an append-only table written by trigger; an ad records the exact asset version and file hash it carries; the approver is always the signed-in person. Briefs and offers lose approval the same way | Tested (13 integrity tests). Browser: rename keeps approval; changing format drops it with a message; in-place file replacement refused three ways (storage upsert, storage PUT, direct SQL); v2 starts as draft while v1 stays approved |
| **Campaign could be marked live without approval** | New workflow enforced by trigger: draft → awaiting approval → approved → ready → published ↔ paused → archived. Approved, ready and published are unreachable without an approver. "Active delivery" is derived from ads, not stored. Imported and synced campaigns are recorded as external with the platform's own status and a separate review status, can never be given an approver, and can be marked reviewed or adopted into the workflow | Tested. Browser: every illegal jump refused through the screen and by direct PATCH with both a producer's and a director's token |
| **Import rollback destroyed earlier figures** | Every write an import makes is recorded with what it replaced. Apply and rollback are each one database transaction under a per-client lock. Rollback restores previous figures, in either order for overlapping imports, and leaves anything a later import, a sync or a person has since changed. An identical file writes nothing. A failure part-way writes nothing | Tested (initial, duplicate, updated, overlapping both orders, partial failure, manual and sync figures, unauthorised). Browser: sums compared in the database after each of nine steps, ending with one hand-entered day restored exactly as typed |
| **AI strategist page overflowed on a phone** | The real cause: unbroken environment-variable names in a narrow cell. Long tokens now wrap; hidden labels are contained | Browser: 0 px overflow at 320, 375, 390, 430 and 1440, empty and with a long conversation. The page also reaches a quiet network state |
| **Date-dependent newsletter test** | The test now stamps its own timestamps. Production newsletter code unchanged | Passes on any date |
| **Deletion test ignored SET NULL keys** | Reviewed and kept, with new tests: deleting an organisation through the real `delete_client` leaves the marketing client unlinked with all its history, returns nothing from the funnel for that organisation, never gave its users access, and no `mkt_` table may reference a tenant table other than through that one link | Tested |

### Further gaps found during QA and closed in the database

| Gap | Now |
|---|---|
| An ad planned with a draft creative could be marked published by direct request | Refused at publication as well as at linking |
| Relabelling an ad as "imported" bypassed the approved-creative rule | The exception depends on the campaign having come from the platform, which a person cannot set |
| A producer could insert a fake successful connector run | Connector runs need the admin permission |
| A producer could change a client's ad account or sync setting | Admin permission, by trigger |
| A producer could mark library content "reviewed" by direct request | Approve permission, by trigger |

## Completion checklist

### 1. Release-critical: all done

Asset integrity; campaign approval; safe imports; mobile layout; deterministic tests;
deletion behaviour; agency-only access; marketing staff without patient access; no
`tracking_events` from marketing actions; migrations additive and re-runnable.

### 2. Required practical functionality

| Area | State |
|---|---|
| Usable without credentials | **Yes.** The whole QA ran that way |
| Client onboarding, configuration, known clients | Browser |
| Master playbooks loaded; inheritance; overrides; updates with selective "keep our wording" | Browser and tested. Selective keeping applies to changed wording of existing concepts; added or removed concepts simply arrive or leave |
| Creative coverage matrix, three derived statuses, quick views, drill-down | Tested through every transition in order; browser against real records. A concept tested only as a comparison variant counts as tested and reads "inconclusive", not the experiment's verdict |
| Creative studio, held concepts, brief versions and export | Browser |
| File uploads to private storage, previews, signed access, validation, duplicates, versions, approval history, archive | Browser, against the real storage service, images and video |
| Offers: create, version, approve, retire | Browser |
| Campaign planning, approval, ad linking, status confirmation | Browser |
| CSV and XLSX imports: performance, campaigns, ads, creative metadata, research; templates | Browser. XLSX written by the application, by openpyxl and by LibreOffice all read |
| Historical reconciliation | Browser: stages with live counts, rule-based suggestions, bulk classification, status confirmation, historical experiments with a source. Nothing unknown is defaulted |
| Experiments, evidence assessment, learnings, promotion to master | Browser |
| Performance with CRM counts, attribution, charts | Browser: totals matched the database to the cent; six server-rendered charts with text alternatives |
| Economics calculator | Browser; arithmetic tested against hand-computed fixtures |
| Reports: draft, commentary, approval, CSV, **application-generated PDF** | Browser: valid PDF, readable Bulgarian, watermark on anything not approved, internal notes absent |
| CSV exports: coverage, campaign performance, client performance, experiments, research, creative inventory | Browser |
| Tasks, calendar, Command Centre, My work, review queue, the eight rules and five scheduled jobs | Browser; rules and jobs tested |
| AI strategist: ten operational questions, seven draft types, safety | Tested with a database behind each question; browser with a test adapter; the no-AI fallback on the production build |
| Integration Centre: status, configuration, per-client settings, test connection, sync, failure messages | Browser, in fixture mode and with fixtures off |
| Existing application | Browser: clinic dashboard, lead status change (history and tracking event still written), admin console |

### 3. Depends on something outside this repository

| Item | What is needed |
|---|---|
| Meta read integration, live | A system-user token, the API version, each client's ad account id. First action: Test connection. Field names come from Meta's official SDK v27.0; whether `ads_read` alone suffices, the meaning of specific error codes, rate-limit headers and how long Meta restates recent days are **not verified** and will show on first contact |
| Budgets from Meta | **Not imported.** Meta's per-currency minor-unit rule could not be verified; a wrong budget is worse than none |
| Meta Ad Library, live | Its own token; identity confirmation and app access on Meta's side. Its coverage of commercial ads by country is not verified |
| Higgsfield image generation, live | `HIGGSFIELD_CREDENTIALS` and a model endpoint. Built to the contract in Higgsfield's official client library; the model catalogue could not be read, so the endpoint has no default |
| AI strategist with a model | `MARKETING_AI_ENABLED=true` and a key. Never run with a real model |
| Native-speaker review of Bulgarian copy; clinical review of playbooks | People. Recorded per playbook in the review queue |
| The agency's real "Meta Ad Research" spreadsheet | The file. A template and a forgiving header matcher exist; columns can be re-mapped in the preview |
| Historical campaigns, creatives and test outcomes | Only ClearAdvance has them. The reconciliation workflow is where they go |
| Client configurations, including Dr Anton Petev's terms | Confirmation by a person; loaded as unconfirmed |

### 4. Explicitly deferred (agreed; not blockers)

Dark mode. Drag and drop. Semantic search. A custom automation builder. Creative
collections. Public shareable report links. Publishing to Meta, budget changes and any
autonomous external action. Further playbook expansion. Statistical modelling beyond the
evidence assessment. UI customisation. Provider webhooks.

Also not built, and not needed for this release: Higgsfield video; cost figures from
Higgsfield; token expiry introspection for Meta; first/last-touch attribution models;
contact-attempt and treatment-start figures (the CRM does not record them separately);
collected revenue (not tracked anywhere in the platform).

## Security and privacy, final

| Check | Result |
|---|---|
| Clinic users, users with no access, anonymous visitors | 72 URLs (every page type, every export and download route): 404 or the login page |
| Direct API with a clinic owner's token | 12 `mkt_` tables and five functions return nothing; rollback refused |
| Marketing director who is not a platform admin | Zero rows from `leads`, `appointments`, `sales`, `organizations` |
| Stored files | Private bucket. Refused to anonymous requests, to the public URL and to a clinic owner's token; shown to staff through signed links |
| Uploads | Type and size checked in the browser and again on the server against the stored object; refused objects are removed |
| Approvals, publication, rollback, settings, review marks | Decided by database triggers and policies, each tested by direct request |
| Credentials | Environment only. Never in the database, a log, a response or a model's context (tested) |
| AI context | No lead name, phone, e-mail or id can enter it (tested). Imported and research text is wrapped as untrusted; an injected instruction cannot produce a draft |
| External data sharing | None. Nothing is sent to an ad platform. No marketing action produced a `tracking_events` row (counted before and after) |
| Worker route | 401 without its secret; returns counts only |
| Cross-client views | Aggregates only; rates with small denominators withheld |

## Known limits

1. **Knowledge items, prompts and reports** have their approver stamped by the database,
   but editing an approved one in place does not drop its approval at database level
   (the screens do). Briefs, offers and assets are enforced in the database.
2. **The import concurrency lock** cannot be demonstrated in the single-connection test
   database. Its effect (two imports of one client never interleave) is by construction.
3. **An ad or campaign an import created** survives that import's rollback if anything
   came to depend on it, and can then remain with no figures. Intended; visible in
   reconciliation.
4. **Days are UTC days**, for delivery and for the enquiry cohort.
5. **Client totals count every enquiry**; campaign and ad rows count exact identifier
   matches. The screen says which is which and shows the unattributed separately.
6. **Fixture data** is marked by a name prefix and by its sync run, not by a column on
   each figure. Fixture mode is refused in production.
7. **The effective-configuration preview** shows the master headline as the core message
   even when the client has its own headline. The brief itself uses the client's.
8. **A file matching only an archived asset** uploads, is recognised as a duplicate, and
   is removed again: nothing is orphaned, but the message could be clearer.
9. **Submitting the uploader before the page finishes loading** does nothing useful.
10. **"ортодонт" and the Invisalign name** are now held, not merely flagged: a concept or
    brief whose wording uses the specialist title needs the client's verified fact
    "the treating clinician holds the orthodontist specialty", and one that uses the brand
    name needs "Invisalign provider status" (`lib/marketing/terminology.ts`). The rule
    matches wording; it cannot judge a claim made in other words, which is what the human
    Bulgarian and clinical reviews are for. Neither review has happened.
11. **No administrator guide** as a separate document: `MARKETING-OS.md` sections 5, 9
    and 11 and `RELEASE.md` cover it.

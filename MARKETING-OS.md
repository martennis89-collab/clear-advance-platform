# ClearAdvance Marketing OS

**Status, 25 November 2026:** built on the branch `claude/clearadvance-marketing-os-4np6mb`.
Not merged, not deployed. Migration `0038` is applied to **no hosted database**. No
credential for Meta, Higgsfield or an AI provider was supplied, so no live call to any of
them has ever been made from this code. Nothing here can spend money, publish an
advertisement or send anything to a patient or an ad platform.

Specification: "Master Build Instruction - ClearAdvance Marketing OS", supplied by Martin
on 25 November 2026.

Read section 2 first. It is the part that needs a decision.

Companion documents: [`docs/marketing/REQUIREMENTS-AUDIT.md`](docs/marketing/REQUIREMENTS-AUDIT.md)
(the specification, requirement by requirement, with what is built and what is not),
[`docs/marketing/INTEGRATIONS.md`](docs/marketing/INTEGRATIONS.md) (credentials and setup),
[`docs/marketing/DIRECTOR-GUIDE.md`](docs/marketing/DIRECTOR-GUIDE.md) (how to work in it
day to day) and [`docs/marketing/FOUNDER-OVERVIEW.md`](docs/marketing/FOUNDER-OVERVIEW.md).

## 1. What it is

The agency's own workspace at `/marketing`: the place where Clear Advance keeps its
marketing method, gives it to each client, makes creatives from it, records which ads
carry them, tests them, and reads what came of it in the CRM.

It answers, for any client and treatment, without anyone maintaining a spreadsheet:
which angles and concepts exist, which apply to this client, which have a brief, a
creative, an ad, delivery, an experiment, and what the evidence is.

It is an agency tool. No clinic user can open it or read any of its tables.

## 2. This build collides with `CLAUDE.md`, and `CLAUDE.md` has not been changed

`CLAUDE.md` forbids, "until explicitly unlocked": cost and ad-spend figures, attribution
reporting with filters and exports, campaign and ad-spend ingestion, AI features,
automations, and a client onboarding wizard. It says that a task which seems to need one
should stop and ask.

The specification asks for all of them by name and says not to stop for approval. It was
supplied by Martin, who also wrote those rules, so the work went ahead on that
instruction. But an instruction in a conversation is not the same thing as the rule in
the repository, and **the rule has deliberately not been edited by the session that
benefited from editing it.** Until Martin adds an unlock to `CLAUDE.md` himself, the next
person or session to read that file will correctly conclude this module should not exist.

Proposed wording, for Martin to adopt, change or reject:

> **Unlocked 2026-11-25 by Martin: the Marketing OS, Clear Advance's own agency
> workspace** (`/marketing`, `lib/marketing/`, `MARKETING-OS.md`, migration 0038). For this
> module only it is an exception to: ad-spend and cost figures, attribution reporting with
> filters and exports, campaign and ad-spend ingestion, AI features, the fixed automations,
> and an onboarding wizard for marketing clients. Keep it that narrow:
>
> - Agency only. Every `mkt_` table is readable only by marketing staff
>   (`app.is_mkt_staff()`). No policy on a `mkt_` table may be widened to organisation
>   members. Clinic-facing screens are a separate unlock.
> - Marketing staff get no patients. The only bridge to the CRM is `mkt_funnel`, which
>   returns counts. No `mkt_` column or function may carry a lead's id, name, phone,
>   e-mail, note or answers.
> - A marketing client links to its organisation and never duplicates it. Creating an
>   organisation, a login or an API key stays in the console.
> - Marketing code never writes `leads`, `appointments`, `sales` or
>   `lead_status_history`, and produces no `tracking_events` row.
> - Nothing about a patient or an outcome goes to an ad platform from this module.
> - Meta is read-only. No call that creates, edits, pauses or budgets anything at Meta.
>   Direct Google Ads API calls stay locked. Ad-platform tokens live in the environment.
> - AI is off unless `MARKETING_AI_ENABLED` is exactly `true`. A model drafts and
>   recommends; it never approves, publishes, spends or sends.
> - The automations are a fixed list with switches, not a builder. They create tasks and
>   notifications and nothing else.
> - The service-role client is used by `/api/v1/marketing/run` and nowhere else here.
> - Still locked: writes to Meta, Google Ads, SMS/Viber, billing, a workflow builder,
>   clinic-facing marketing screens, e-mailing reports.

The limits in that proposal are the limits the code was built to. They hold today whether
or not the wording is adopted.

## 3. Architecture

A module of the existing application. Same Next.js deployable, same Supabase database,
same login. No second authentication system, no second CRM, no new service.

```mermaid
flowchart LR
  subgraph Existing["Existing platform (unchanged)"]
    LP[Landing pages] -->|POST /api/v1/leads| ING[Ingestion]
    ING --> LEADS[(leads, appointments, sales)]
    LEADS --> TE[(tracking_events)]
    TE --> DEL[Delivery to Meta CAPI / Stape]
  end
  subgraph MOS["Marketing OS (/marketing)"]
    INT[Master intelligence<br/>knowledge, playbooks, angles, concepts, hooks]
    CL[Clients<br/>pinned playbook version + overrides]
    CR[Creative<br/>briefs, assets]
    CA[Campaigns, ads, delivery figures]
    EX[Experiments, learnings]
    OPS[Tasks, calendar, opportunities, reports]
    INT --> CL --> CR --> CA --> EX --> INT
    CA --> OPS
    EX --> OPS
  end
  LEADS -. "mkt_funnel(): counts only" .-> CA
  META[Meta Marketing API] -. "read-only, token in env" .-> CA
  CSV[CSV exports] -. import .-> CA
```

### Domain boundaries

| Domain | Code | Tables |
|---|---|---|
| Identity and access | `lib/marketing/access.ts`, `app.mkt_role()`, `app.mkt_can()` | `mkt_staff` |
| Master intelligence | `service.ts` (seed, publish, diff), `content/` | `mkt_knowledge`, `mkt_treatments`, `mkt_playbooks`, `mkt_playbook_items`, `mkt_angles`, `mkt_concepts`, `mkt_concept_angles`, `mkt_hooks`, `mkt_versions` |
| Clients and inheritance | `service.ts` (assign, accept update), `status.ts` (applicability) | `mkt_clients`, `mkt_client_treatments`, `mkt_client_overrides`, `mkt_offers` |
| Creative | `brief.ts`, `naming.ts`, `service.ts` (briefs, assets) | `mkt_briefs`, `mkt_assets` |
| Campaigns and delivery | `csv.ts`, `service.ts` (import, delivery), `integrations/meta*.ts` | `mkt_campaigns`, `mkt_ads`, `mkt_performance`, `mkt_imports`, `mkt_sync_runs` |
| Experiments and evidence | `evidence.ts`, `service.ts` (evaluate, promote) | `mkt_experiments`, `mkt_experiment_variants`, `mkt_learnings` |
| Analytics | `metrics.ts`, `funnel.ts`, `economics.ts`, `matrix.ts` | reads only; `mkt_commercial_models`, `mkt_reports` |
| Research | research screens, `integrations/adlibrary.ts` | `mkt_research` |
| Operations | `opportunities.ts`, `automations.ts` | `mkt_tasks`, `mkt_comments`, `mkt_opportunities`, `mkt_notifications`, `mkt_saved_views`, `mkt_automations` |
| AI | `ai/` | `mkt_prompts`, `mkt_ai_messages`, `mkt_ai_usage` |
| Audit | `service.ts` (`log`) | `mkt_activity` (append-only) |

The rules live in pure functions (`status`, `metrics`, `economics`, `evidence`, `brief`,
`naming`, `csv`) that take data and return data: no database, no clock they are not
handed. That is what makes them testable to the last branch, and it is why a screen and a
report cannot disagree about what "qualification rate" means.

### Data model

```mermaid
erDiagram
  mkt_treatments ||--|| mkt_playbooks : has
  mkt_playbooks ||--o{ mkt_angles : contains
  mkt_playbooks ||--o{ mkt_concepts : contains
  mkt_playbooks ||--o{ mkt_playbook_items : "personas, motivations, objections, offer templates"
  mkt_angles ||--o{ mkt_concept_angles : ""
  mkt_concepts ||--o{ mkt_concept_angles : "one primary, any number secondary"
  mkt_concepts ||--o{ mkt_hooks : opens_with
  mkt_playbooks ||--o{ mkt_versions : "published snapshots"

  organizations |o--o| mkt_clients : "linked, never copied"
  mkt_clients ||--o{ mkt_client_treatments : "pins playbook version"
  mkt_treatments ||--o{ mkt_client_treatments : ""
  mkt_client_treatments ||--o{ mkt_client_overrides : "the whole difference from master"
  mkt_clients ||--o{ mkt_offers : ""

  mkt_clients ||--o{ mkt_briefs : ""
  mkt_concepts ||--o{ mkt_briefs : "execution of"
  mkt_briefs ||--o{ mkt_assets : produces
  mkt_assets ||--o{ mkt_assets : "versions"
  mkt_clients ||--o{ mkt_campaigns : ""
  mkt_campaigns ||--o{ mkt_ads : ""
  mkt_assets ||--o{ mkt_ads : "carried by"
  mkt_ads ||--o{ mkt_performance : "one row per day"
  mkt_clients ||--o{ mkt_experiments : ""
  mkt_experiments ||--o{ mkt_experiment_variants : ""
  mkt_ads ||--o{ mkt_experiment_variants : ""
  mkt_experiments ||--o{ mkt_learnings : yields
  mkt_learnings |o--o| mkt_knowledge : "promoted into"
```

Where the specification's entity list and this model differ, on purpose:

- **One history table** (`mkt_versions`) for knowledge, playbooks, offers, briefs and
  prompts, instead of a `...Version` table per entity. They are all "what it looked like
  at version n".
- **Personas, motivations, objections, offer templates, visual directions** are one table
  (`mkt_playbook_items`) with a `kind`. Same shape, same lifecycle.
- **Awareness levels and creative formats** are fixed vocabularies in code, not tables.
- **Ad sets** are two columns on the ad (name and external id). The default structure is
  one consolidated ad set; a table for it would be a table of one row per campaign.
- **Brand profile, clinician profile, business profile** are jsonb on the client. They
  are read as a whole and never queried by field.
- **Approvals** are a status on the thing approved plus who approved it, enforced by a
  database trigger, and a review task. A separate `ApprovalRequest` table would hold the
  same fact a second time.
- **Evidence records, benchmarks, aggregated performance** are computed, not stored.
  Stored derivations drift from what they were derived from.

## 4. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Lives at `/marketing`, not under `/admin` | `/admin` requires a platform admin, who can read every clinic's patients. A marketing director needs the creative matrix, not the patients. `mkt_staff` gives one without the other |
| D2 | Agency-scoped tables keyed on `mkt_clients`, not `organization_id` | These rows are Clear Advance's data about a client, not the client's data. The agency's own brand is a client with no organisation. `CLAUDE.md` rule 1 is about tenant tables; no tenant reads these. A clinic-facing view later would scope through `mkt_clients.organization_id` |
| D3 | RLS and triggers decide permissions; the screens only mirror them | Same principle as the rest of the application. Approving is a trigger, not a hidden button |
| D4 | Inheritance by reference: pin a published version, store only overrides | No uncontrolled copies of the method per client. A playbook update is a diff to accept, and history keeps the version it was written against |
| D5 | Three statuses, all derived | The confusion this system exists to end is one word doing three jobs. Derived values cannot go stale |
| D6 | Outcomes are counted from the CRM by one function; delivery comes from the platform | A platform's "lead" is not a patient. The two are divided only over the same window, and the lead-cohort basis is stated on every screen |
| D7 | Unattributed enquiries stay unattributed | A lead with no campaign or ad identifier is shown in its own row. Nothing is assigned by guesswork |
| D8 | No credentials in the database | A Meta token that can read an ad account is worth more than the CAPI token the database already encrypts. Environment variables; the screens show only whether each is set |
| D9 | Meta is read-only; no write is implemented | The specification asks for writes "behind approval". An approval screen in front of a call that can spend a client's money is still a call that can spend a client's money, and none of it could be tested without a live account. A dry-run payload preview is provided instead |
| D10 | Higgsfield is a manual workflow | No verified public API contract was available to build against. The interface exists; the adapter does not |
| D11 | Briefs are assembled, not generated | The brief is the client's configuration plus the concept, laid out the same way every time. It works with no AI key, is reproducible, and cannot invent a claim |
| D12 | The opportunity engine is rules, not a model | Each opportunity names the records it was raised from. A person can check it |
| D13 | Automations are a fixed list with switches | `CLAUDE.md` rules out a workflow builder, and seven rules do not need one |
| D14 | Imports read CSV and XLSX; client reports are drawn as PDF on the server | XLSX is read by a small reader of our own (`lib/marketing/xlsx.ts`: the ZIP directory, `node:zlib`, four XML parts), with size, row, column and zip-bomb limits, and no dependency. Every import (performance, campaigns, ads, creative metadata, research; `/marketing/import`) is previewed before it writes, matches columns by English or Bulgarian header and lets a person re-map any column in the preview, skips what is already on file with the line and reason, and is undone by rollback. Templates in CSV and XLSX, with fictional example rows. The report PDF (`lib/marketing/pdf/report.ts`) is drawn with `pdf-lib` from the frozen snapshot and client-facing commentary only, in DejaVu Sans for Cyrillic; anything not approved is watermarked "DRAFT - not approved" on every page |
| D15 | One dependency, for the PDF only: `pdf-lib` 1.17.1 and `@pdf-lib/fontkit` 1.1.1 (MIT), with the DejaVu Sans font files (Bitstream Vera licence, beside them in `lib/marketing/pdf/fonts/`) | Drawing a PDF with embedded Unicode fonts by hand is not a reasonable amount of code to own. No zod, no table or chart library, no query library otherwise |
| D16 | The worker route exists and is not scheduled | Scheduling it is a deployment decision. As with `/api/v1/followups/run` |
| D17 | Starter content is loaded as "needs review"; only what the specification itself states as the agency's method is loaded as reviewed | The twelve Invisalign angles and fifteen B2B angles are Martin's. The concepts, hooks and the seven other playbooks were drafted for this build and say so on every screen |
| D18 | The master library is loaded by a button, not by the migration | Content in a migration cannot be re-run without overwriting edits. `seedLibrary` adds what is missing by stable code and touches nothing that exists |

## 5. Permissions

| Role | Read | Write | Approve creative, offers, campaigns, reports | Publish master, approve knowledge and learnings | Settings, automations |
|---|---|---|---|---|---|
| Agency owner (and every platform admin) | yes | yes | yes | yes | yes |
| Marketing director | yes | yes | yes | yes | yes |
| Marketing strategist | yes | yes | yes | no | no |
| Creative producer | yes | yes | no | no | no |
| Analyst | yes | yes | no | no | no |
| Agency assistant | yes | yes | no | no | no |
| Read-only reviewer | yes | no | no | no | no |

Only a platform admin can add, change or remove marketing staff. Clinic roles (owner,
admin, member, viewer) have no access at all. The matrix is `app.mkt_can()` in the
migration and is mirrored, for hiding buttons only, in `lib/marketing/access.ts`.

## 6. How the three statuses are derived

`lib/marketing/status.ts`, for one concept and one client:

- **Operational** is the furthest-along live thing: an ad that is published *and* has
  delivered is "active delivery"; published without observed delivery is "published";
  then an asset that is ready, approved, in review, in production; then a brief; then
  "planned" if the client's plan includes it; otherwise "not planned".
- **Evidence** is the latest evaluated experiment. A running experiment with no
  evaluation is "insufficient data". Promising or validated evidence older than the
  configured number of days, with nothing running, is "needs retesting".
- **Applicability** is a person's decision if there is one. Otherwise a concept that
  needs a fact the clinic has not verified (financing, children treated, a scanner,
  clinician credentials) is "requires review" and says which fact.

An angle is summarised from its concepts: furthest-along operational status, strongest
evidence. A person may overrule a derived status with a reason; the screen marks it.

## 7. Metrics

Defined once in `lib/marketing/metrics.ts`; the screens show each rate's denominator.

Delivery figures (spend, impressions, clicks) are by **event date**. Outcome figures
(enquiries, qualified, booked, attended, accepted) are by **enquiry cohort**: enquiries
created in the window, whatever happened to them since. A recent window therefore
under-counts late stages, and the screens say so.

Contracted treatment value is the sum of sales recorded in the CRM. **Collected revenue is
not tracked anywhere in the platform** and is not shown. Total marketing cost is ad spend
plus the agency's fees and appears only when those fees are recorded.

## 8. Privacy

- No patient is in any `mkt_` table. `mkt_funnel` returns eleven counts and a currency.
- Marketing staff who are not platform admins cannot read `leads`, `appointments`,
  `sales` or `organizations`. A test pins it.
- Nothing is sent to an ad platform by this module.
- Assets: a file flagged as containing an identifiable patient cannot be approved without
  a consent reference, and no asset can be approved without confirmed usage rights. The
  database refuses, not the screen.
- Cross-client comparison shows aggregates and suppresses any rate with a small
  denominator.

This is a description of technical safeguards. It is not a statement of legal compliance.
For legal review: the lawful basis for joining ad identifiers to treatment outcomes for
agency analytics; retention of marketing records about a clinic after the engagement
ends; and the content of the agency's processing agreement with each clinic.

## 9. Development

```bash
npm ci
npx supabase start          # local Postgres + Auth (Docker)
npm run db:reset            # applies every migration, 0038 included
npm run user:create         # create a login; make it a platform admin by SQL
npm run dev                 # http://localhost:3100/marketing
```

Then, signed in as a platform admin: **Treatment playbooks → Load / update master
library**, then **Clients → Start onboarding**.

To give someone the Marketing OS without the platform console: **Settings → Team**.

## 10. Testing

```bash
npm test                    # every test, on the real migrations in an in-memory Postgres
npm run typecheck
npm run build
```

The marketing tests are `tests/marketing-*.test.mts`. What they cover and what they do
not is in section 12.

## 11. Deployment

Nothing here has been deployed. In order:

1. Review and merge the branch. Merging deploys the code to Vercel; without the
   migration every `/marketing` URL sends a platform admin back to `/admin` with a notice
   and gives everyone else a 404. Existing screens are unaffected.
2. Apply `supabase/migrations/0038_marketing_os.sql`. It only adds: tables with the
   `mkt_` prefix, four functions, one storage bucket. It alters no existing table. It is
   re-runnable. To undo it, drop the `mkt_` tables, the `app.mkt_*` and `public.mkt_*`
   functions and the `marketing-assets` bucket; nothing else depends on them.
3. Sign in as a platform admin, open `/marketing/playbooks` and load the master library.
4. Add marketing staff in Settings → Team.
5. Optional, each a separate decision: set the Meta variables
   (`docs/marketing/INTEGRATIONS.md`), set `MARKETING_AI_ENABLED`, schedule
   `/api/v1/marketing/run`.

Environment variables are listed in `.env.example`. Every one defaults to off.

Backups: the `mkt_` tables are in the same database and are covered by whatever covers
the rest. Creative files are in Supabase Storage, which is backed up separately from the
database; a restore of one without the other leaves asset rows pointing at missing files.

## 12. What is verified, what is not, and known limitations

See [`docs/marketing/REQUIREMENTS-AUDIT.md`](docs/marketing/REQUIREMENTS-AUDIT.md). It is
the honest version of this section and is kept in one place so the two cannot disagree.

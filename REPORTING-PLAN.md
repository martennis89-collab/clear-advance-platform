# Outcome reporting — unlock brief

Status: **APPROVED 12 November 2026 by Martin; unlocked in `CLAUDE.md`. Built on
branch `reporting-unlock`; awaiting the acceptance run in section 10.** Written against
commit `19f6bdf`.

Confirmed decisions: leads are counted by the calendar month they were created (cut-off
the last day of the previous month); spend is read with one agency system-user token;
return on spend appears on the total row only; the email goes out on the 9th, before
the invoice around the 10th.

## 1. Why this, and why now

Every generic reporting tool can show a clinic spend, clicks and cost per lead. None of
them can see what happens after the form. This platform already records `qualified`,
`booked`, `attended` and `won`, plus revenue, and each lead already carries
`campaign_id`, `ad_id` and UTMs. The one missing input is **spend**.

Join them and a clinic gets the sentence nobody else can give it:

> October: €1,200 spent → 64 leads → 22 qualified → 11 booked → 8 attended →
> 3 started treatment, €9,400 recorded revenue. Cost per attended patient: €150.

This is a retention tool for existing clients and the sales argument for new ones. It
also keeps the platform honest about its own thesis: if the outcome stream is
trustworthy, the report shows it; if the stages are not being updated, the report
exposes that too.

Prerequisites confirmed by Martin on 12 November: live campaigns pass campaign/ad ids in
their URLs, and Resend is delivering email to clients.

## 2. Scope — exactly this

1. **Daily Meta spend sync**, campaign level, per client ad account.
2. **One monthly report per client**: a single table, broken down by campaign.
3. **One page** in the client app: `/o/[org]/report`.
4. **One monthly email** per client, linking to that page.
5. **Console controls** in `/admin/clients/[slug]`: ad account id, report recipient,
   last sync status, "Sync now".

## 3. Out of scope — do not build, stub or prepare

Charts, filters, date-range pickers, exports (CSV/PDF), ad set or ad-level breakdowns,
Google Ads or any other ad platform, currency conversion, AI commentary, per-client
report wording or templates, more than one report recipient, weekly/daily reports,
budget recommendations, writing anything back to Meta. If a client asks for one of
these, **stop and ask**.

## 4. Data model (one migration: `0032_ad_spend.sql`)

### `organizations` — two new nullable columns

| Column | Type | Note |
|---|---|---|
| `meta_ad_account_id` | `text` | `act_` + digits, check constraint. Null = no reporting. |
| `report_email` | `text` | Single recipient. Null = page only, no email. |

### `ad_spend_daily`

| Column | Type | Note |
|---|---|---|
| `organization_id` | `uuid` not null | FK, cascade |
| `provider` | `text` not null default `'meta'` | check `in ('meta')` |
| `ad_account_id` | `text` not null | as synced, so a changed account never rewrites history |
| `spend_date` | `date` not null | in the **ad account's** timezone, as Meta reports it |
| `campaign_id` | `text` not null | |
| `campaign_name` | `text` not null | latest seen name |
| `spend_minor` | `bigint` not null `>= 0` | minor units, same rule as `sales` |
| `currency` | `text` not null | ad account currency, `^[A-Z]{3}$` |
| `impressions` | `bigint` | |
| `clicks` | `bigint` | link clicks |
| `fetched_at` | `timestamptz` not null | |

Unique `(organization_id, provider, ad_account_id, spend_date, campaign_id)`.

### `ad_spend_syncs`

One row per sync attempt: `organization_id`, `started_at`, `finished_at`, `status`
(`ok`/`failed`), `rows_upserted`, `error_code` (Meta code only, no message text that
could contain tokens). Feeds the console's "last synced" line.

### `report_sends`

`organization_id`, `report_month` (`date`, first of month), `sent_at`, `recipient`.
Unique `(organization_id, report_month)` — the email goes once per month, same claim
pattern as `leads.clinic_alerted_at` (a failed send releases the claim).

### RLS (same migration)

- All three tables: members of the organisation may **select**; platform admins may
  select all. No insert/update/delete policies — writes go through the service role in
  the sync job only.
- `verify:isolation` gains cases proving tenant B cannot read tenant A's spend, syncs
  or sends.

Spend is a mutable fact from Meta (Meta restates recent days), so upserts are correct
here. This is deliberately **not** `tracking_events`, which stays append-only and
trigger-written.

## 5. Spend sync

- **Credential:** one agency-level Meta **system user token with `ads_read` only**,
  in the environment as `META_ADS_READ_TOKEN`, read through `lib/env.ts`. Client ad
  accounts are already shared with the agency Business Manager. One read-only token in
  the environment keeps ad credentials out of the database entirely, as Google is kept
  out today. The existing per-client CAPI tokens are not reused: they are dataset
  tokens and should stay single-purpose.
- **Call:** Insights API, `level=campaign`, `time_increment=1`, fields
  `campaign_id,campaign_name,spend,impressions,inline_link_clicks,account_currency`,
  pinned to the same API version as `lib/delivery/meta.ts`.
- **Window:** every run re-pulls the **trailing 7 days** and upserts, because Meta
  revises recent spend. "Sync now" re-pulls the current and previous month.
- **Schedule:** Vercel Cron daily at `37 3 * * *` UTC →
  `GET /api/v1/maintenance/sync-spend`, authenticated with `CRON_SECRET` like the
  existing purge route.
- **Failure:** record `failed` with the Meta error code, continue to the next
  organisation, never throw away previously synced rows. Expired token or lost account
  access shows in the console, not as silence.
- **Logging:** org slug and ad account id only.

## 6. Report definition

**Period:** a calendar month in the organisation's `timezone`.

**Cohort rule (the important decision):** leads are counted in the month they were
**created**, and their outcomes are counted to date. So October's row answers "what did
October's spend produce", and it keeps improving as October's leads book and attend in
November. The page and the email say so: *"резултати към [date]"*.

**Rows:** one per `campaign_id` with spend or leads in the month, plus:

- **"Без кампания"** — leads with no `campaign_id` (organic, direct, broken links).
  Shown, never hidden, because a large number here is itself a finding.
- **"Общо"** — totals.

**Columns (Bulgarian client UI):**

| Column | Definition |
|---|---|
| Разход | sum of `spend_minor` for dates in the month |
| Запитвания | leads created in the month |
| Квалифицирани | of those, leads that ever reached `qualified` or beyond |
| Записани | … ever reached `booked` or beyond |
| Дошли | … ever reached `attended` or beyond |
| Започнали | … reached `won` |
| Приход | sum of `sales.amount_minor` for those leads |
| Цена / запитване, / записан, / дошъл | spend ÷ count; `—` when count is 0 |

"Ever reached" is read from `lead_status_history`, not current status, so a lead that
was booked and later lost still counts as booked.

**Excluded:** `leads.is_test` rows, always.

**Currency:** if the ad account currency differs from `organizations.currency`, spend
and revenue are shown in their own currencies, the cost-per columns show `—`, and a
notice explains why. No FX conversion.

**Timezone:** if the ad account timezone differs from the organisation's, show a
one-line notice in the console. Do not shift Meta's dates.

**Return on spend:** shown on the "Общо" row only, as `Приход ÷ Разход`, labelled as
based on revenue the clinic recorded. Not per campaign at this stage (too few sales per
campaign to mean anything).

## 7. Surfaces

### `/o/[org]/report?month=YYYY-MM`

Server component, RLS client (`lib/supabase/server.ts`). Defaults to the previous
complete month. Month switcher = previous/next links only. One table. No patient names,
no lead-level rows. Shown in navigation only when `meta_ad_account_id` is set.

### Monthly email

- Sent on the **9th of each month at 09:00** organisation time, the day before Clear
  Advance invoices (around the 10th), so the client sees what the month produced before
  the bill arrives. It also gives Meta's restated spend and the clinic's stage updates
  nine days to settle. Sent via the existing Resend setup in `lib/notify.ts`'s pattern, as a separate
  fixed module `lib/monthly-report.ts`. It does not extend or generalise `notify.ts`.
- Content: the "Общо" figures, the top campaign by attended patients, and a link to the
  page. Nothing else. No patient data.
- Once per org-month via `report_sends`.

### Console (`/admin/clients/[slug]`)

Fields for `meta_ad_account_id` and `report_email`; last sync time, status and error
code; "Sync now"; a link to the client's report page.

## 8. Acceptance criteria

- [ ] Migration applies cleanly on a fresh database and on a copy of production;
      `migration-rerun` test passes.
- [ ] **Migration applied to production by hand and verified** before deploying the
      code (Vercel does not run migrations — see SYSTEM-OVERVIEW §19).
- [ ] Isolation: tenant B cannot select tenant A's `ad_spend_daily`, `ad_spend_syncs`
      or `report_sends`; no non-service role can write them.
- [ ] Sync is idempotent: running twice yields the same rows; a restated spend value
      overwrites the old one.
- [ ] A failed Meta call records `failed` with a code and leaves existing rows intact.
- [ ] Cohort math test (pglite, like the existing database tests): a lead created in
      October, booked in November, counts in October's Записани; test leads are
      excluded; a booked-then-lost lead still counts as booked.
- [ ] Currency mismatch shows `—` cost columns and the notice.
- [ ] Email sends once per org-month; a failed send can retry; no patient data in the
      email body (test asserts).
- [ ] Cron route rejects requests without `CRON_SECRET` (`cron-auth` test extended).
- [ ] Kamborlieva's October report reconciled by hand against Meta Ads Manager spend
      (to the cent) and against the lead list before the first email goes out.
- [ ] `npm run typecheck`, `npm test`, `verify:isolation` all green.

Rough size: 3–5 working days including tests and the production reconciliation.

## 9. Text to add to `CLAUDE.md` to unlock

> **Unlocked [date] by Martin: monthly outcome reporting.** Clear Advance reads each
> client's Meta campaign spend once a day with one read-only agency token
> (`META_ADS_READ_TOKEN`) and shows one monthly table per client: spend, leads, and how
> many of those leads reached qualified, booked, attended and won, with recorded
> revenue and cost per stage, by campaign (`REPORTING-PLAN.md`). One page
> (`/o/[org]/report`) and one fixed monthly email to one recipient
> (`organizations.report_email`). This is a narrow exception to "ad-spend ingestion",
> "ROAS" and "attribution reporting", not a repeal of them. No charts, filters,
> exports, other ad platforms, ad-level breakdowns, FX conversion or per-client
> wording. If a client asks for more, stop and ask.

## 10. Handoff — what is built, what is left

Built and green in the cloud workspace (typecheck, `next build`, `npm test` 190/190,
including `tests/reporting.test.mts` and `tests/reporting-database.test.mts`):

- `supabase/migrations/0032_ad_spend.sql` — columns, three tables, RLS, the two
  security-invoker report functions.
- `lib/reporting/meta-spend.ts` — Insights fetch and sync; `lib/reporting/report.ts` —
  months and the report; `lib/reporting/labels.ts` — shared wording.
- `lib/monthly-report.ts` — the email and its once-per-month claim.
- Cron routes `/api/v1/maintenance/sync-spend` (03:37 UTC) and
  `/api/v1/maintenance/monthly-report` (07:47 UTC, sends only on the 9th–15th).
- `/o/[org]/report`, a link to it on the client dashboard, settings fields and a
  "Monthly report" panel with "Sync now" in `/admin/clients/[slug]`.
- `scripts/verify-isolation.mjs` extended with the reporting checks.

Decision taken while building: a lead with no `campaign_id` but a purely numeric
`utm_campaign` (Meta's `{{campaign.id}}`) is attributed to that id. A readable
`utm_campaign` is never guessed into one.

Left for Claude Code on Martin's machine, in this order:

1. `git pull && git checkout reporting-unlock`, `npm ci`, `npm run db:reset`.
2. `npm run typecheck && npm test && npm run verify:isolation` against local Supabase.
3. Look at `/o/<slug>/report` and the admin panel in the browser, both locales.
4. Apply `0032_ad_spend.sql` to production **by hand** and confirm it is recorded.
5. Set `META_ADS_READ_TOKEN` in Vercel; set Kamborlieva's ad account
   (`act_1427308582653753`) and report recipient in the console; press "Sync now".
6. Reconcile October against Ads Manager to the cent, and against the lead list.
7. Run `verify:isolation` against production, then merge and deploy.

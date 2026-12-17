# Release plan: verification release candidate (2026-12-01)

Status: **plan only.** Nothing here has been merged, deployed or applied to production.
Every step marked OWNER needs Martin's explicit OK for that step.

Release candidate: branch `verify/rc-2026-12-01`, built on `main` at `78eed18`.
It contains #13-#17 (conversion identity, sales integrity, dashboard aggregates, CI and
health, delivery monitoring) plus D1 (user deletion vs sales guard), D6 (void sale is
admin-only), D2 (Meta source URL), D5 (function duration), the Meta event allowlist and
the agent guidance (`CLAUDE.md` / `AGENTS.md`).

## 1. Migrations: renumbered, and why

Production already has `0032`-`0039` applied under *other* names (assistant, follow-ups,
newsletter, marketing). Supabase tracks migrations by version prefix, so reusing those
numbers would collide. The candidate's migrations are therefore:

| New file | Was | Content | Depends on |
|---|---|---|---|
| `0041_stable_conversion_identity.sql` | 0032 | one conversion per lead per stage | main |
| `0042_sales_integrity.sql` | 0033 | sales immutable, void-only, DELETE revoked | 0041 |
| `0043_dashboard_aggregates.sql` | 0034 | `funnel_summary()` etc. | 0042 |
| `0044_health_check.sql` | 0035 | `public.health_check()` | 0041 |
| `0045_delivery_health.sql` | 0036 | `delivery_health_summary()` | 0041 |
| `0046_sales_guard_user_deletion.sql` | 0037 | D1 | 0042 |
| `0047_sale_void_roles.sql` | 0038 | D6 | 0042 |
| `0048_meta_event_allowlist.sql` | 0039 | `integrations.approved_events` etc. | 0045 |

`0040` is held by the open PR #32. **Whichever of the two is released second must not be
applied out of order silently**: if #32 (0040) lands after 0041-0048, `supabase db push`
refuses it without `--include-all`. Decide the order first (recommended: #32 first, or
renumber #32 to 0049).

All eight are additive (new columns, functions, policies, one enum value). None drops
data. None approves any Meta event or enables or disables any integration.

## 2. Owner decisions before anything is applied

1. **D2 vs PR #24.** Both sanitise the outbound page URL and edit `lib/delivery/meta.ts` and
   `lib/delivery/payload.ts`, so they conflict. #24 keeps the URL path; D2 sends scheme and
   host only. Recommendation: host only (a path can name a treatment). Close or rebase
   whichever is not chosen.
2. **Legacy integrations.** Five production integrations are live and unreviewed
   (see `META_EVENT_ALLOWLIST.md`). After 0048 they behave exactly as today. Decide, per
   client, which events are approved. Dental clients currently send `Qualified`,
   `Booked`, `AppointmentAttended`; `iliana` sends `Purchase` with the amount.
3. **Merge individual PRs or only the candidate.** Rebasing each of #13-#22 onto the new
   numbering is avoidable: merge the candidate PR once and close the individual PRs.
4. **Bulgarian dental advertising rules** remain unconfirmed (blocks ad publication, not
   this release).

## 3. Order

Vercel deploys `main` automatically, and the new code reads the new columns. So:
**database first, merge second.**

1. CI on the candidate PR is green, including `verify:delivery` against a real local
   Supabase. (Evidence below in the PR.)
2. OWNER: take a restore point. Supabase dashboard > Database > Backups; note the
   latest backup time, or PITR timestamp if the plan has it (not verified).
3. OWNER: apply `0041`-`0048` to production in order, after #32 / 0040 if that is first.
   Method: `supabase db push` from the candidate branch, or the SQL editor one file at a
   time. Never `--include-all` without reading the list it would apply.
4. Read-only checks (SQL in `supabase/ops/`):
   - `select count(*) from integrations where approved_events is null` = number of
     integrations (5). Nothing disabled: `enabled` unchanged on every row.
   - `select version from supabase_migrations.schema_migrations order by 1 desc limit 10`
     shows 0041-0048.
   - `select * from public.health_check()` returns healthy.
5. OWNER: merge the candidate PR. Vercel deploys `main`.
6. Smoke test on the deployed app with a synthetic organisation only: create a lead,
   move it through the stages, record and void a sale (as an owner), open the dashboard
   and the Tracking health panel.
7. OWNER, per client and on their own schedule: record approved events in the console.
   Until then each integration is "Not reviewed" and unchanged.

## 4. Rollback and recovery

- **Code:** Vercel > Deployments > promote the previous production deployment
  (`dpl_2qGU2Dmv2Qzf6M1C1bMRt9prwGGD`, `78eed18`) or revert the merge commit. The schema
  is additive, so the old code runs against the new schema: new columns are ignored; the
  void policy is admin-only, which affects old code only for members who are neither
  owner nor admin (production has none).
- **Database:** no down-migrations. Do not drop the new objects to roll back; roll the
  code back. If a migration fails part-way, it is one transaction per file: fix and
  re-run that file. For data loss or corruption, restore from the backup in step 2.
- **Events:** nothing is replayed. Events skipped while unapproved stay skipped (by
  design). An integration can be set to disabled in the console at any time, which stops
  sends without losing the stored events.

## 5. What is and is not verified

Verified (see the PR for the run): typecheck, unit and database tests on PGlite, and the
CI job `verify:delivery` on a real local Supabase.

**Not verified here:** browser tests (the repo has no browser test suite and there is no
staging environment), the old application code against the new schema on a production
copy, whether the Vercel project has Fluid compute on (the explicit `maxDuration = 60`
is valid either way), and PITR availability.

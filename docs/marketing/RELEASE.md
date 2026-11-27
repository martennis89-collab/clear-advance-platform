# Marketing OS: production release procedure

One procedure, in order. Nothing in it has been done: no migration has been applied to a
hosted database and nothing has been deployed. Each numbered step that changes
production needs Martin's go-ahead at the time (`CLAUDE.md`, Marketing OS unlock).

There is no staging environment for this application. Production runs PostgreSQL 17.6,
so the final checks were made on PostgreSQL 17.12 on the build machine (section
"PostgreSQL 17" below): all 39 migration files in order, 0038-0039 applied a second time
on top of themselves, and a fingerprint of every existing (non-`mkt_`) column,
constraint, policy, trigger, index, grant and function body identical before and after.
That is the "representative non-production database" this release was tested against.
It was not a copy of production.

**Two things stand between this branch and `db push`, and both are a person's:** the
migration history must be repaired first (step 3a), and a valid backup must be confirmed
(step 0). Neither has been done.

## What this release changes

| | |
|---|---|
| Code | New routes under `/marketing`, one worker route `/api/v1/marketing/run`, `lib/marketing/`, `components/marketing/`. Three existing files touched: `lib/auth.ts` (marketing staff land on `/marketing` after login), `app/admin/page.tsx` (a link and a notice), `next.config.ts` (server-action body limit 6 MB; font files traced for the PDF route) |
| Dependencies | `pdf-lib` 1.17.1 and `@pdf-lib/fontkit` 1.1.1 (both MIT), for client-report PDFs. DejaVu Sans font files in `lib/marketing/pdf/fonts/` with their licence |
| Database | Migration `0038_marketing_os.sql` and `0039_marketing_integrity.sql`. Both only ADD: tables prefixed `mkt_`, functions `app.mkt_*` and `public.mkt_*`, triggers on `mkt_` tables, one private storage bucket `marketing-assets` with three policies. **No existing table, column, policy, function or trigger is altered or dropped.** Both are re-runnable |
| Existing tests changed | `tests/delete-client.test.mts` (ignores `ON DELETE SET NULL` keys, with new tests proving deletion still behaves), `tests/newsletter-analytics.test.mts` (made independent of the calendar date; production newsletter code unchanged) |
| Data | None. No existing row is modified. The master library is loaded afterwards by a button, by a person |

## 0. Before you start

- [ ] `CLAUDE.md` contains the "Unlocked 2026-11-26 by Martin: the Marketing OS" entry (it does, on this branch).
- [ ] You have read `docs/marketing/REQUIREMENTS-AUDIT.md`, section "Known limits".
- [ ] **A current database backup exists. This is a human prerequisite: it has not been
      verified.** The tools this release was prepared with expose no backup status (the
      database reports `archive_mode = on`, which shows that write-ahead logs are being
      archived and does not show that a restorable backup exists). In the Supabase
      dashboard, project `clear-advance-platform`: Database → Backups. Confirm the latest
      daily backup is from today and completed, or, if the plan has point-in-time
      recovery, that it is enabled, and note the time you intend to migrate. If neither
      is there, take a backup before step 3 (`pg_dump` with the connection string from
      Settings → Database, or the dashboard's own backup) and confirm the file is not
      empty. Storage objects are not in database backups; that does not matter for this
      release because the new bucket starts empty.

## 1. Merge

The branch `claude/clearadvance-marketing-os-4np6mb` is based on the current `main`
(no divergence at the time of writing: check with `git fetch origin && git log
--oneline HEAD..origin/main`, which must print nothing; if it prints commits, merge
`origin/main` into the branch and re-run step 2 before going on).

Open a pull request into `main`, review it, merge it. Merging deploys the code to Vercel.

**Order does not matter for safety.** Code without the migrations: every `/marketing`
URL sends a platform admin back to `/admin` with a notice and gives everyone else a 404;
no existing screen changes. Migrations without the code: unused tables.

## 2. Verify the build that will ship

On the merged commit (or on the branch before merging):

```bash
npm ci
npm run typecheck      # no output
npm test               # every test passes, on any date
npm run build          # succeeds
```

## 3. Apply the migrations

The commands are for Supabase CLI 3.4.0, the version in this repository
(`npx supabase --version`). In this version every command acts on the LOCAL database
unless `--remote` is given; without it nothing below touches production.

### 3a. Repair the migration history first

Production's history records 0001-0030, but 0031-0037 are already applied there. Until
that is corrected a push would try to run those seven again. They are recorded as
applied, without executing any SQL, with `migration repair`. The evidence that each one
is fully present, the one cosmetic difference, and a rehearsal of these exact commands
are in `docs/marketing/MIGRATION-RECONCILIATION.md`. Needs Martin's confirmation.

```bash
npx supabase link --project-ref rckcghryltzccyzotbto
npx supabase migration list --remote       # 0001-0030 on both sides; 0031-0039 local only
npx supabase migration repair --status applied 0031 0032 0033 0034 0035 0036 0037 --remote
npx supabase migration list --remote       # 0001-0037 on both sides; 0038, 0039 local only
```

### 3b. Apply 0038 and 0039

```bash
npx supabase db push --dry-run --remote
```

It must print exactly this list, and nothing else:

```
Would push these migrations:
 • 0038_marketing_os.sql
 • 0039_marketing_integrity.sql
```

If it lists anything other than those two files, stop. Otherwise:

```bash
npx supabase db push --remote              # asks for confirmation ("Apply 2 migrations")
npx supabase db push --dry-run --remote    # "Remote database is up to date."
```

Never use `--include-all`: it would re-execute 0031-0037.

Check, in the SQL editor:

```sql
select count(*) from pg_tables where schemaname = 'public' and tablename like 'mkt\_%';   -- 41
select bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'mkt\_%';             -- true
select id, public from storage.buckets where id = 'marketing-assets';                     -- one row, public = false
select count(*) from public.mkt_automations;                                              -- 13 (8 rules, 5 jobs)
select jobname from cron.job order by 1;                                                  -- clear-advance-delivery only: this release schedules nothing
```

## 4. Environment variables

None is required. With none set the Marketing OS works on imports, uploads and manual
entry. Each of these is a separate decision, set in Vercel → Project → Settings →
Environment Variables and followed by a redeploy; `docs/marketing/INTEGRATIONS.md` has
what each is and where it comes from.

Never set in production: `MARKETING_INTEGRATION_FIXTURES`, `MARKETING_FIXTURES_ACK`,
`MARKETING_AI_PROVIDER=fixture`. They are for local testing and the code refuses them
when `VERCEL_ENV` is `production`.

## 5. First run, signed in as a platform admin

1. Open `/marketing`. It shows the first-run steps.
2. **Treatment playbooks → Load / update master library.** Expect: 17 treatments,
   9 playbooks, 63 angles, 138 concepts, 277 hooks, 45 knowledge items, 14 prompts.
   Pressing it again adds nothing.
3. **Settings → Team:** add each member of marketing staff with a role. A person added
   here who is not a platform admin gets the Marketing OS and no access to any clinic's
   patients.
4. **Clients → Known clients to set up:** start onboarding for SNAP Dental, Diamond
   Clinic, Dr Anton Petev Dental Center and ClearAdvance. Each is linked to its existing
   organisation where exactly one matches by name; none is created.

## 6. Smoke test (ten minutes)

| # | Do | Expect |
|---|---|---|
| 1 | Sign in as a clinic user, open `/marketing` | 404 |
| 2 | Sign in as marketing staff who is not a platform admin, open `/admin` | 404; `/marketing` opens |
| 3 | Coverage matrix, choose Invisalign | 12 angles; cells "Not planned / Untested" for a new client |
| 4 | Creative studio: build a brief for a client | A brief with the naming-convention code; brand section filled from the client |
| 5 | On the brief, upload a small image | It appears with a preview; reload: still there |
| 6 | Creative library → that asset → tick the checklist, confirm rights, send for review, approve | Status "Approved"; approval history has one row |
| 7 | Imports → download the performance template, import it back for a test client | Preview first, then figures; "Roll back" removes them |
| 8 | Performance → that client | Figures match the file; enquiries come from the CRM if the client is linked |
| 9 | Reports → generate a draft → Download PDF | A PDF with a DRAFT watermark and readable Bulgarian |
| 10 | Existing: open a clinic dashboard and a lead, change its status | Works exactly as before |

Then delete or archive the test client's records, or keep them marked as a test.

## 7. Optional, each its own decision

- **Meta (read-only):** set `MARKETING_META_ACCESS_TOKEN` and `MARKETING_META_API_VERSION`,
  put each client's ad account id in Integration Centre → client configuration, press
  **Test connection** first. It only reads. Check the first sync's campaigns against Ads
  Manager before relying on it.
- **AI strategist:** set `MARKETING_AI_ENABLED=true` and `ANTHROPIC_API_KEY`.
- **Higgsfield image generation:** set `HIGGSFIELD_CREDENTIALS` and `HIGGSFIELD_IMAGE_ENDPOINT`.
- **Scheduling the worker** (the automations, the read-only Meta sync, reminders and
  integration checks). Nothing runs by itself until this is done; "Run now" on
  Settings → Automations works without it. It uses pg_cron, which production already
  runs for delivery (migration 0017); no Vercel cron entry and no paid scheduler.
  Migration 0039 creates only the function `app.marketing_run_from_cron()`. It creates
  no schedule and stores no secret, so applying it starts nothing. **Do this only after
  the release is deployed and the connections you intend to use have been verified with
  "Test connection".**
  1. Generate a secret locally, for example `openssl rand -hex 32`. Do not paste it
     into chat, a ticket or source control.
  2. Vercel → Project → Settings → Environment Variables: set `MARKETING_RUN_SECRET`
     to it for Production, and redeploy.
  3. Supabase → SQL editor (never in a migration file):
     ```sql
     select vault.create_secret('https://<production host>/api/v1/marketing/run', 'clear_advance_marketing_run_url');
     select vault.create_secret('<the same secret>', 'clear_advance_marketing_run_secret');
     ```
     The URL must be `https://`; anything else is refused.
  4. Create the schedule, once, in the SQL editor:
     ```sql
     select cron.schedule('clear-advance-marketing', '*/15 * * * *', 'select app.marketing_run_from_cron()');
     select jobname, schedule, active from cron.job where jobname = 'clear-advance-marketing';
     ```
     After 15 minutes, `select status, return_message from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'clear-advance-marketing') order by start_time desc limit 3;`
     and Settings → Automations shows "last run" filled in.
  5. To stop it: `select cron.unschedule('clear-advance-marketing');`, or delete either
     Vault secret (`delete from vault.secrets where name = 'clear_advance_marketing_run_url';`),
     after which each ping does nothing. Without touching the database, **Pause all
     scheduled jobs** on Settings → Automations (admin) stops every job, scheduled or
     "Run now", until **Resume**; a single job is stopped by switching it off there.
     A failed run is retried on the next ping (15 minutes); jobs are idempotent, so a
     retry repeats nothing.

  A manual check without waiting: `curl -X POST -H "Authorization: Bearer $SECRET" "https://<host>/api/v1/marketing/run?dry=1"`
  reports what is due and writes nothing; `?job=<code>` runs one job now.

### Schedules

The defaults; each is changed on Settings → Automations (an interval is at least 30
minutes). Times are Europe/Sofia wall-clock time, the same across both daylight-saving
changes. A missed slot runs once on the next ping, not once per missed day. Jobs that
need a connection stay idle ("Waiting") until a **person** has verified it live: an ok
"Test connection" or sync that someone started. A fixture run never counts, and neither
does the scheduled health check, which reports on a connection and cannot switch the
syncs on.

What holds for every one of them:

| | |
|---|---|
| Time zone | Europe/Sofia, per job (`mkt_automations.timezone`) |
| Configurable | Schedule and switch per job, on Settings → Automations (admin) |
| Idempotent | Running one twice repeats nothing: syncs upsert, rules skip what they already made, reminders are once per person per day |
| No overlap | A run claims its job in one conditional update (`mkt_claim_job`); a second caller gets "busy". A crashed run's claim expires after 15 minutes |
| Failures | Recorded on the job (status, a code, duration) and in the activity log (`automation.job_failed`); codes only, never a message body or a credential |
| Retries | A failed job is tried again on the next ping. Nothing is half-written to retry over |
| Missing credentials | A job that needs a connection which is not configured, or not verified by a person, does not run and says what it waits for |
| Pause | "Pause all scheduled jobs" stops every job, scheduled or "Run now"; the database refuses a claim while paused |
| Never | Publishes, pauses or budgets an ad, spends money, sends an e-mail, or sends anything to a patient, a clinic or an ad platform |

| Code | Kind | Default | Needs | What it does |
|---|---|---|---|---|
| `meta_sync` | job | every 180 min | Meta verified live | Reads campaigns, ads and the look-back window of figures for each client with an ad account and sync on |
| `meta_refresh_14d` | job | daily 05:30 | Meta verified live | Reads the previous 14 days again, because Meta revises recent days |
| `integration_health` | job | every 360 min | - | Runs the read-only verify of each integration whose credentials are set; skips the rest |
| `credential_expiry` | job | daily 07:00 | - | Expiry is not reported by the provider APIs; notifies admins once a day after a failed live authentication |
| `weekly_rhythm` | rule | daily 07:30 | - | On Mondays, the week's rhythm tasks |
| `experiment_review_due`, `campaign_review_due`, `asset_awaiting_review`, `playbook_update_available`, `sync_failed`, `refresh_opportunities` | rule | daily 08:00 | - | Tasks and notifications from records; the opportunity list |
| `reminders` | job | daily 08:15 | - | One in-app notification per person per day: overdue and due-today tasks, items awaiting approval (for approvers). No e-mail |
| `report_period_ended` | rule | monthly, day 1, 08:30 | - | One "draft the report" task per active client |

Meta's per-account rate limits could not be read from the environment this was built
in. Every 3 hours per client is expected to be far below them, but that is NOT
verified; the interval is a setting, and each run records the usage Meta reports.

## Recovery

The release adds and does not alter, so recovery is removal, and removal loses only what
was created in the Marketing OS since release.

- **Something is wrong in the screens:** revert the merge commit on `main` (Vercel
  redeploys the previous build). The tables stay, unused. Nothing else is affected.
- **Something is wrong in the database objects and they must go:** export first if
  anything in them matters (`pg_dump --schema=public --table='mkt_*'`). Then, **in the
  Supabase dashboard, Storage: empty the `marketing-assets` bucket and delete it.**
  That step cannot be done in SQL: production refuses a direct `delete` from
  `storage.objects` and `storage.buckets` ("Use the Storage API instead"), and inside a
  transaction the refusal would undo everything else in it. Then run:

  ```sql
  -- Removes ONLY Marketing OS objects. Run in one transaction.
  begin;
  do $$ declare r record; begin
    -- The worker's schedule, if someone switched it on, and the function it calls.
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
      perform cron.unschedule(jobid) from cron.job where jobname = 'clear-advance-marketing';
    end if;
    drop function if exists app.marketing_run_from_cron();
    for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'mkt\_%' loop
      execute format('drop table if exists public.%I cascade', r.tablename);
    end loop;
    for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'public' and p.proname like 'mkt\_%') or (n.nspname = 'app' and p.proname like 'mkt\_%')
              or (n.nspname = 'app' and p.proname = 'is_mkt_staff') loop
      execute format('drop function if exists %s cascade', r.f);
    end loop;
  end $$;
  drop policy if exists "marketing assets read by staff" on storage.objects;
  drop policy if exists "marketing assets added by writers" on storage.objects;
  drop policy if exists "marketing assets removed by writers" on storage.objects;
  commit;
  ```

  Then remove the two rows for 0038 and 0039 from the migration history
  (`npx supabase migration repair --status reverted 0038 0039 --remote`) so a later
  `db push` applies them again, and delete the two Vault secrets if they were stored.
  This script was run on a scratch PostgreSQL 17.12 database built from migrations
  0001-0039 with the schedule switched on. A listing of every object in the database
  (tables, columns, constraints, indexes, policies, functions with their grants,
  triggers, types, schemas, extensions, default privileges, cron jobs: 1,935 items
  before the release, 3,317 with it) was identical before the release and after the
  script, as were the row counts of every existing table; 0038-0039 applied again
  cleanly afterwards. The bucket and its three policies could not be part of that run
  (no Supabase Storage on a plain PostgreSQL); the three `drop policy` lines are the
  mirror of the three `create policy` lines in 0038. It has not been run against
  production.

  **What it cannot recover:** anything created in the Marketing OS after release. The
  rows in the `mkt_` tables and the files in the bucket are deleted, not restored, and
  there is no backup on the current plan, so the `pg_dump` above is the only copy.
  It does not touch, and so does not need to recover, any existing table, row or
  setting: 0038 and 0039 write to nothing that existed before them. It does not revert
  the code (revert the merge commit), the history repair for 0031-0037 (leave it: it is
  correct), or Vault secrets (delete them by hand if they were stored).
- **A restore from backup** is not needed for anything this release does, because it
  changes no existing data. There is no backup to restore from on the current plan.

## PostgreSQL 17

Production is PostgreSQL 17.6. Nothing below was run against production.

| Check, on PostgreSQL 17.12 | Result |
|---|---|
| All 39 migration files applied in order to an empty database | No error |
| 0038 and 0039 applied again on top of themselves, twice | No error; 13 automations, schedules an admin changed are kept |
| Fingerprint of every non-`mkt_` object (2,290 items: columns, constraints, indexes, policies, RLS flags, functions with grants, triggers, table grants, cron jobs) before and after 0038-0039 | Identical |
| The final 0039 applied over a database that had the earlier 0039 (the local QA database, moved from PostgreSQL 16 by dump and restore) | No error; its data intact |
| The whole test suite, `npm test`, with every test database created on the PostgreSQL 17 server instead of in memory | 574 of 574 pass |
| The production build against the PostgreSQL 17 database: 57 routes signed in, PDF, CSV, XLSX, calendar, stored image, a clinic owner refused | 0 problems |
| The worker on the running build: no secret, dry run, real run, immediate repeat, two at once, paused, unknown job | 401; nothing written; due jobs ran; nothing ran twice; one "ok" and one "busy"; all "paused"; 404 |
| History repair and push with the Supabase CLI (see MIGRATION-RECONCILIATION.md) | Dry run lists exactly 0038 and 0039 |
| Recovery script, then 0038-0039 again | Everything removed, nothing else changed, re-applies |

The ordinary `npm test` run uses an in-memory engine that reports PostgreSQL 18.3. To
repeat the run against a real server, set `TEST_DB_FACTORY` to a module whose `create()`
returns a database with `query`, `exec`, `transaction` and `close`
(`tests/commerce-test-db.mts`); unset, nothing changes.

**Version-dependent behaviour looked for.** The migrations use nothing whose behaviour
changed between 16 and 17: no `MERGE`, no `pg_stat`/`pg_stat_bgwriter` columns, no
`search_path`-dependent maintenance, no removed configuration. Triggers, security-definer
functions, RLS policies, `make_interval`, advisory locks and `on conflict` behaved
identically under the full suite on 17. The service-role check in `mkt_claim_job` reads
the `role` setting, which the suite exercises on 17.

**Not verifiable here, and why.** The real pg_cron, pg_net and Vault could not be
installed on the build machine (no access to their package source). The block of 0039
that creates `app.marketing_run_from_cron()` was therefore run on PostgreSQL 17 against
stand-ins with the same function names: it creates the function, grants it to nobody,
returns null and sends nothing without both secrets, refuses a URL that is not https,
and makes one request with the bearer header and a 300-second timeout when both are
present. Production already runs the same pattern on 17.6 with pg_cron 1.6.4, pg_net
0.20.4 and Vault 0.3.1 (`clear-advance-delivery`, migration 0017), which is the evidence
that the real extensions accept it. The first real ping is observed in section 7, "Scheduling the worker", step 4.
Supabase Storage on 17 was not exercised by a migration run here; the bucket and its
three policies are plain `insert … on conflict` and `create policy` statements.

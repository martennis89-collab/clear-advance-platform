# Marketing OS: production release procedure

One procedure, in order. Nothing in it has been done: no migration has been applied to a
hosted database and nothing has been deployed. Each numbered step that changes
production needs Martin's go-ahead at the time (`CLAUDE.md`, Marketing OS unlock).

There is no staging environment for this application. The migrations were applied to a
fresh PostgreSQL 16 database with all 39 migration files in order, and re-applied on top
of themselves, on the build machine. A fingerprint of every existing (non-`mkt_`) column,
policy, trigger and function body was identical before and after 0038-0039. That is the "representative non-production
database" this release was tested against. It was not a copy of production.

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
- [ ] A current database backup exists. In the Supabase dashboard: Database → Backups;
      confirm the latest daily backup is from today, or, if the plan has point-in-time
      recovery, note the time. Storage objects are not in database backups; that does not
      matter for this release because the new bucket starts empty.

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

From a machine with the Supabase CLI linked to the production project:

```bash
npx supabase migration list          # 0038 and 0039 show as not applied remotely
npx supabase db push --dry-run       # lists exactly 0038_marketing_os and 0039_marketing_integrity
npx supabase db push
npx supabase migration list          # both now applied
```

If the dry run lists anything other than those two files, stop.

Check, in the SQL editor:

```sql
select count(*) from pg_tables where schemaname = 'public' and tablename like 'mkt\_%';   -- 41
select bool_and(relrowsecurity) from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'mkt\_%';             -- true
select id, public from storage.buckets where id = 'marketing-assets';                     -- one row, public = false
select count(*) from public.mkt_automations;                                              -- 8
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
- **Scheduling the worker** (automations and daily Meta sync): add to `vercel.json`
  `{ "path": "/api/v1/marketing/run", "schedule": "37 5 * * *" }` and redeploy. Until
  then nothing runs by itself.

## Recovery

The release adds and does not alter, so recovery is removal, and removal loses only what
was created in the Marketing OS since release.

- **Something is wrong in the screens:** revert the merge commit on `main` (Vercel
  redeploys the previous build). The tables stay, unused. Nothing else is affected.
- **Something is wrong in the database objects and they must go:** export first if
  anything in them matters (`pg_dump --schema=public --table='mkt_*'`), then:

  ```sql
  -- Removes ONLY Marketing OS objects. Run in one transaction.
  begin;
  do $$ declare r record; begin
    for r in select tablename from pg_tables where schemaname = 'public' and tablename like 'mkt\_%' loop
      execute format('drop table if exists public.%I cascade', r.tablename);
    end loop;
    for r in select p.oid::regprocedure as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where (n.nspname = 'public' and p.proname like 'mkt\_%') or (n.nspname = 'app' and p.proname like 'mkt\_%')
              or (n.nspname = 'app' and p.proname = 'is_mkt_staff') loop
      execute format('drop function if exists %s cascade', r.f);
    end loop;
  end $$;
  delete from storage.objects where bucket_id = 'marketing-assets';
  delete from storage.buckets where id = 'marketing-assets';
  drop policy if exists "marketing assets read by staff" on storage.objects;
  drop policy if exists "marketing assets added by writers" on storage.objects;
  drop policy if exists "marketing assets removed by writers" on storage.objects;
  commit;
  ```

  Then remove the two rows for 0038 and 0039 from `supabase_migrations.schema_migrations`
  so a later `db push` applies them again. This script was run on a scratch PostgreSQL 16
  database built from migrations 0001-0039 (without the three storage lines, which need
  Supabase Storage): it removed all 41 tables and 23 functions, left every existing table,
  policy, trigger and function byte-for-byte unchanged, and 0038-0039 applied again
  cleanly afterwards. It has not been run against production.
- **A restore from backup** is not needed for anything this release does, because it
  changes no existing data.

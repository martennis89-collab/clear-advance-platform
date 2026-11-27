# Marketing OS production release: handover to a local session

Written 27 November 2026 for a Claude Code session running on Martin's own computer.
You are picking up a release that is built, tested and reviewed, and stopped one step
before the production database. Your job is to finish it in one sitting: export, history
repair, migration, merge, deployment check, smoke test, clean-up.

The work so far was done in a cloud session that had no network route to Supabase and
so could not run `pg_dump` or the Supabase CLI against production. That is the only
reason this was handed over. Nothing about the release itself is unfinished.

**Do not redo the development, the audits or the PostgreSQL 17 verification.** They are
done and written down. Read the documents listed in section 3, then execute section 6.

## 1. Who is asking, and what is authorised

Martin (owner of ClearAdvance, GitHub `martennis89-collab`) starts this session and
gives you this file. On 26 November 2026 he authorised, for this release only:

- taking a logical export of the production database;
- restoring the one missing table comment on `public.lead_notes`;
- repairing the migration history for 0031-0037 (history rows only, no SQL re-run);
- applying exactly `0038_marketing_os.sql` and `0039_marketing_integrity.sql`;
- merging pull request #31 into `main` and letting Vercel deploy it;
- production smoke tests by non-destructive means;
- deleting old Preview deployments of this one Vercel project.

The Supabase CLI refuses hosted changes from an agent without `--yes`. Martin's
authorisation covers `--yes` for those two CLI mutations and no others: the repair of
exactly the seven versions 0031-0037, and the push when the dry run lists exactly 0038
and 0039.

Not authorised, whatever seems convenient at the time:

- any new feature, refactor or fix that is not a genuine release blocker (scope is frozen);
- `--include-all`, a forced push, or applying any migration other than those two;
- merging any other pull request. **PR #22 must not be merged**: it carries files
  numbered `0036_delivery_health.sql` and `0039_meta_event_allowlist.sql`, numbers that
  are already taken;
- rotating, regenerating, printing or re-typing any credential; resetting the database
  password; changing any Vercel environment variable;
- removing the Supabase-Vercel integration or its 16 variables; touching any Vercel
  project other than `clear-advance-platform` (Zubite.bg and the rest are out of bounds);
- upgrading the Supabase plan; creating a staging project;
- switching anything on: Meta sync, Ad Library, Higgsfield, the AI provider, the
  marketing scheduler, follow-up sending, newsletter sending, any patient communication;
- creating artificial leads, patients, sales or campaign performance figures in production.

`CLAUDE.md` in the repository governs everything else, in particular the section
"Unlocked 2026-11-26 by Martin: the Marketing OS".

### Stop and ask Martin when

- a tool, login or permission you need is missing and no other authorised route exists;
- the export cannot be made, or fails any check in step B;
- the drift check in step C differs from the expected file in any way;
- the dry run in step F lists anything other than exactly the two files;
- the schema fingerprint differs before and after the push (step G);
- a destructive action outside the list above would be needed;
- the production deployment fails, or the existing application regresses;
- the CLI or a tool itself demands a human decision.

Do not work around a refusal. Report it.

## 2. Where things are

| | |
|---|---|
| Repository | `https://github.com/martennis89-collab/clear-advance-platform` |
| Branch | `claude/clearadvance-marketing-os-4np6mb` |
| Pull request | #31 into `main`, open, not merged |
| `main` and production code | commit `db995a1` (merge of PR #30); the branch is based on it, no divergence when last checked |
| Supabase project | ref `rckcghryltzccyzotbto`, name `clear-advance-platform`, region eu-central-1, PostgreSQL 17.6, free plan, **no managed backups** |
| Vercel | team `martennis89-collabs-projects` (`team_YPvLtq5tr4ypINMMRjGitVQy`), project `clear-advance-platform` (`prj_3A6nvfBxZruZgHk6AozA7ATAeVkS`) |
| Production domains | `app.clearadvance.eu`, `api.clearadvance.eu`, `clear-advance-platform.vercel.app` |
| Deployment | Merging to `main` deploys to production automatically (Vercel Git integration; verified from the last two production deployments) |
| Current production deployment | `dpl_AqEvwjYRoh96nioAJXCidZxyp4WK`: the rollback target |

### State of production, last checked 26 November 2026, 21:28 UTC

- Migration history records 0001-0030, 30 rows. The objects of 0031-0037 are present but
  unrecorded. No `mkt_` table exists. One cron job: `clear-advance-delivery`.
- No storage bucket exists. Vault holds two secrets, both for delivery.
- The application was healthy: 30 of 30 delivery calls returned 200 in the half hour before.
- Nothing in the production database has been changed by this release work. Every
  query run against it so far was a read.

### Already done: do not repeat

- **Vercel environment scopes.** These six are now Production-only (were Production and
  Preview): `SUPABASE_SERVICE_ROLE_KEY`, `CREDENTIAL_ENCRYPTION_KEY`, `CRON_SECRET`,
  `DISPATCH_SECRET`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Each
  edit sent only the new scope and no value. The two non-secret ones kept identical
  stored ciphertext. The four secret ones cannot be read back by anyone, so that their
  values survived is an inference; **the first production deployment (step H) is what
  proves it**, which is why step H checks delivery and ingestion straight away.
- `NEXT_PUBLIC_SUPABASE_URL` points at `rckcghryltzccyzotbto`; `APP_BASE_URL` is
  `https://app.clearadvance.eu`. No fixture, test-override, sending or AI switch is set.
- Tests: 574 of 574, in memory and on PostgreSQL 17.12. Typecheck clean. Build succeeds.
  57-route smoke test on a local production build against PostgreSQL 17: no problems.
- The history repair, the dry run and the push were rehearsed with the Supabase CLI
  against a local PostgreSQL 17 database in production's state.

## 3. Read these first, in this order

1. `CLAUDE.md`: the rules of the repository and the Marketing OS unlock.
2. `docs/marketing/RELEASE.md`: the release procedure, the schedules, the recovery
   procedure, the PostgreSQL 17 results. Sections 3a, 3b, "Recovery" and "PostgreSQL 17".
3. `docs/marketing/MIGRATION-RECONCILIATION.md`: why 0031-0037 can be marked applied,
   the exact repair commands, the expected dry run, the rehearsal.
4. `docs/marketing/release-checks/README.md`: the two read-only check queries.
5. `docs/marketing/OPERATIONS.md`: integration activation and the first working session.

Do not re-derive what they say, and do not rewrite migration SQL from memory: the files
in `supabase/migrations/` are the only source.

## 4. Starting the session (for Martin)

```bash
# Once: get the code and the branch.
git clone https://github.com/martennis89-collab/clear-advance-platform.git
cd clear-advance-platform
git checkout claude/clearadvance-marketing-os-4np6mb
git pull

# Start Claude Code in this folder.
claude
```

Then give it this as the first message:

> Read `docs/marketing/RELEASE-HANDOVER.md` in full, then the five documents it lists.
> You are finishing the Marketing OS production release from where it stopped. Check the
> prerequisites in section 5, tell me what you need from me, then execute section 6 in
> order, stopping only at the gates it names. Report as section 8 describes.

If the repository is already cloned: `git fetch origin && git checkout
claude/clearadvance-marketing-os-4np6mb && git pull` in that folder, then `claude`.

## 5. Prerequisites: check these before anything else

| Need | Check | If missing |
|---|---|---|
| Node 22 or newer, npm | `node -v` | Martin installs it |
| Dependencies | `npm ci` | - |
| Supabase CLI **3.4.0** | `npx supabase@3.4.0 --version`. It is not in `package.json`, so always call it as `npx supabase@3.4.0`: the commands below were read from that version's help and rehearsed with it | - |
| PostgreSQL client tools, version 17 | `pg_dump --version`, `psql --version`. `pg_dump` must be major version 17 or newer, or it refuses a 17 server | Martin installs them (macOS: `brew install postgresql@17`) |
| Supabase login | `npx supabase@3.4.0 login` opens a browser; Martin signs in | Martin |
| Database password | Needed by `pg_dump`, `psql` and the CLI. Martin puts it in the shell himself, for example by running `read -s SUPABASE_DB_PASSWORD && export SUPABASE_DB_PASSWORD` in the terminal before starting `claude`, and builds the connection string the same way. **Never ask for it in the conversation, never echo it, never write it to a file in the repository.** If Martin does not know it, stop: resetting it is a production change he has not authorised |
| Connection string | Supabase dashboard → Connect → **Session pooler** (the direct host is IPv6-only on this plan). Martin exports it as `DB_URL` in the shell, with the password in it or `PGPASSWORD` set beside it |
| GitHub | `gh auth status`, to merge #31; or Martin merges in the browser when you say so | Martin |
| Vercel | `vercel whoami` and `vercel link` to the project, or the Vercel connector if this session has one. Needed for the deployment check and the Preview clean-up | Martin; the dashboard is an acceptable fallback |
| Disk | The database is about 35 MB | - |

If this session has Supabase or Vercel connectors, use them for read-only checks. The
export and the migration steps go through `pg_dump` and the CLI as written, not through
a connector.

## 6. The release, in order

Run commands from the repository root, on the branch. Confirm before step A that the
CLI is linked to the right project: `npx supabase@3.4.0 link --project-ref
rckcghryltzccyzotbto`, and that `psql "$DB_URL" -Atc "select current_setting('server_version')"`
answers `17.6` or later 17.x. In CLI 3.4.0 every command acts on the LOCAL database
unless `--remote` is given.

### A. Take the logical export

There is no managed backup, so this file is the only way back to today's data.

```bash
BK="$HOME/clear-advance-backups/$(date -u +%Y-%m-%dT%H%MZ)"
mkdir -p "$BK" && chmod 700 "$BK"
pg_dump "$DB_URL" --format=custom --no-owner --file "$BK/production.dump"
chmod 600 "$BK/production.dump"
shasum -a 256 "$BK/production.dump" > "$BK/production.dump.sha256"
```

Warnings about Supabase-managed schemas are expected; errors are not. The folder is
outside the repository on purpose. It holds patient data: do not open it, print from
it, upload it, copy it into a synced folder or commit it. Tell Martin where it is.

### B. Verify the export is usable

All three, reporting counts only and never a row:

1. `pg_restore --list "$BK/production.dump"` succeeds and lists `TABLE DATA` entries for
   `public.leads`, `public.organizations`, `public.lead_status_history`, `public.sales`,
   `public.tracking_events`, `public.event_deliveries`, `auth.users` and
   `supabase_migrations.schema_migrations`.
2. Restore the `public` and `app` schemas into a throwaway local PostgreSQL 17 database
   (Docker `postgres:17`, or a local server) with `pg_restore --no-owner --no-privileges
   --schema=public --schema=app`. Missing-role and missing-extension errors on a plain
   server are expected and may be ignored; a missing or empty table is not.
3. Compare `select count(*)` for every table in `public` between production and the
   restored copy. They must match, allowing only for rows written to production in the
   minutes since the dump (leads, deliveries, events). Drop the throwaway database after.

If any of this fails, stop. Do not go on to step C without a verified export.

Recovery from it, for the record in your report: `pg_restore --clean --if-exists
--no-owner --schema=public --schema=app` into the project restores the application's
own tables and functions as of the dump; `auth` and other Supabase-managed schemas need
Supabase's guidance. It has never been exercised against production.

### C. Confirm nothing has drifted

```bash
psql "$DB_URL" -At -f docs/marketing/release-checks/reconcile-0031-0037.sql > /tmp/reconcile.now.txt
diff /tmp/reconcile.now.txt docs/marketing/release-checks/reconcile-0031-0037.expected.txt && echo IDENTICAL
psql "$DB_URL" -Atc "select count(*), min(version), max(version) from supabase_migrations.schema_migrations"   # 30|0001|0030
psql "$DB_URL" -Atc "select count(*) from pg_tables where schemaname='public' and tablename like 'mkt\_%'"      # 0
npx supabase@3.4.0 migration list --remote    # 0001-0030 both sides; 0031-0039 local only
psql "$DB_URL" -At -f docs/marketing/release-checks/existing-schema-fingerprint.sql > /tmp/fingerprint.before.txt
```

Any difference from the expected file, a history other than 0001-0030, or an existing
`mkt_` table: stop. Keep `/tmp/fingerprint.before.txt` for step G.

### D. Restore the missing comment

The one difference found in the reconciliation: production has no comment on
`public.lead_notes`. It is documentation only. Run the `comment on table
public.lead_notes` statement exactly as it stands at the end of
`supabase/migrations/0031_lead_notes.sql` (the last two lines), with `psql`, and nothing
else from that file. Then confirm `select obj_description('public.lead_notes'::regclass)
is not null`.

Comments are not part of the fingerprint, so `/tmp/fingerprint.before.txt` stays valid.
(The fingerprint does include the number of organisations: if a clinic is created
between the two runs it will differ for that reason alone. Check before concluding.)

### E. Repair the migration history

```bash
npx supabase@3.4.0 migration repair --status applied 0031 0032 0033 0034 0035 0036 0037 --remote --yes
npx supabase@3.4.0 migration list --remote    # 0001-0037 both sides; 0038, 0039 local only
```

This writes seven rows to the history table and executes no migration SQL. To undo it:
the same command with `--status reverted`.

### F. Dry run: the gate

```bash
npx supabase@3.4.0 db push --dry-run --remote
```

It must list exactly this, and nothing else:

```
Would push these migrations:
 • 0038_marketing_os.sql
 • 0039_marketing_integrity.sql
```

Anything additional, missing or different: stop. Never `--include-all`.

### G. Apply 0038 and 0039

Order chosen: **database first, then the merge.** Both orders are safe (code without
the tables sends an admin from `/marketing` back to `/admin` with a notice; tables
without the code are unused). Database first means a failed push leaves the running
application exactly as it is, and the code is useful the moment it deploys.

```bash
npx supabase@3.4.0 db push --remote --yes
npx supabase@3.4.0 db push --dry-run --remote     # "Remote database is up to date."
psql "$DB_URL" -At -f docs/marketing/release-checks/existing-schema-fingerprint.sql > /tmp/fingerprint.after.txt
diff /tmp/fingerprint.before.txt /tmp/fingerprint.after.txt && echo EXISTING_SCHEMA_UNCHANGED
```

Then the four checks in `RELEASE.md` section 3 (41 `mkt_` tables, all with row level
security; the private bucket `marketing-assets`; 13 automations; the only cron job is
still `clear-advance-delivery`). The release schedules nothing: if a job named
`clear-advance-marketing` exists, something is wrong.

If the fingerprint differs or a check fails, stop and tell Martin before merging. The
way back is "Recovery" in `RELEASE.md`. It removes what this release added. It is not a
substitute for a database backup: it restores no data, and anything created in the
Marketing OS after release is deleted by it, not recovered.

### H. Merge and watch the deployment

1. `git fetch origin && git log --oneline HEAD..origin/main` must print nothing. If
   `main` has moved, stop and tell Martin.
2. Merge PR #31 (`gh pr merge 31 --merge`, a merge commit, as the previous releases
   used). Merge nothing else.
3. Vercel builds `main` and promotes it. Confirm the production deployment reaches
   Ready and that its commit is the merge commit you just made.
4. Straight away, confirm the existing application still works, because this is the
   first deployment since the environment scopes were changed:
   - `psql "$DB_URL" -Atc "select count(*) filter (where status_code = 200), count(*) from net._http_response where created > now() - interval '10 minutes'"`:
     every delivery call since the deployment returns 200;
   - `https://app.clearadvance.eu/login` loads;
   - Vercel runtime errors for the project show nothing new.

   If delivery calls fail or pages report a missing environment variable, roll back at
   once to `dpl_AqEvwjYRoh96nioAJXCidZxyp4WK` (Vercel → Deployments → that deployment →
   Promote / Instant Rollback, or `vercel rollback`), then stop and tell Martin. Do not
   try to repair an environment variable yourself.

### I. Smoke test on https://app.clearadvance.eu

Non-destructive only. Martin signs in; you do not have, and must not ask for, a
password in the conversation. If you can drive a browser, have Martin sign in to it;
otherwise walk him through the list and record what he reports.

Read-only checks, as a platform admin:

- sign-in; the admin console; one clinic's dashboard and one lead open as before;
- `/marketing` opens and shows the first-run steps; every item in its navigation opens
  without an error: dashboard, treatment playbooks, coverage matrix, creative studio,
  creative library, campaigns, experiments, competitor intelligence, performance,
  economics, reconciliation, reports, AI strategist, tasks, calendar, integrations,
  imports, settings;
- Integration Centre shows every integration as "Not configured" and offers no fixture
  controls;
- AI strategist says AI is off and answers from records;
- Settings → Automations lists 13 items, scheduled jobs "Waiting" on Meta, and nothing
  has run by itself;
- at phone width, no page scrolls sideways.

Access checks: a clinic user gets a 404 on `/marketing`; a person who is marketing
staff and not a platform admin gets `/marketing` and a 404 on `/admin` (only if such
logins already exist; do not create users to test this).

Do NOT perform the write steps of `RELEASE.md` section 6 that would put artificial
figures or records into production (steps 4 to 9: the test brief, the upload, the
approval, the performance import, the test report). They were verified on the local
build. Loading the master library and starting the four real clients, below, are real
work and exercise the same paths.

Finish by reading the Vercel runtime logs and errors since the deployment.

### J. Clean up old Preview deployments

About 55 Preview deployments of this project, across 22 branches, were built before the
scopes were restricted and still carry the old credentials. They sit behind Vercel
Authentication and there is no sign they were exposed, so no credential needs rotating.

Remove the Preview deployments of `clear-advance-platform` only. List them
(`vercel ls clear-advance-platform --environment preview`) and remove each by URL
(`vercel remove <url> --yes`). **Never use `vercel remove clear-advance-platform --safe`
or any project-wide removal:** it would also delete older Production deployments, which
are the rollback history. Do not touch Production deployments or any other project.
The dashboard equivalent: Deployments → filter Environment: Preview → select → Delete.

### K. First administrator session

Follow `docs/marketing/OPERATIONS.md` section 2 with Martin. The shortest sequence:

1. Treatment playbooks → **Load / update master library**. Expect 9 playbooks, 63
   angles, 138 concepts, 277 hooks, 45 knowledge items, 14 prompts. A second press adds
   nothing.
2. Clients → Known clients to set up → Start onboarding for **ClearAdvance Marketing,
   SNAP Dental Care, Diamond Clinic, Dr Anton Petev Dental Center**. Each links to its
   existing organisation where exactly one matches by name; none is created or
   overwritten. If one does not match, stop and ask rather than create a second.
3. Per client, tick only the verified facts Martin confirms with the clinic. Invent
   nothing: no qualification, offer, price, claim or figure. Concepts that depend on an
   unverified fact stay held, which is correct.
4. Leave every starter playbook and all Bulgarian copy in review status. No native
   speaker or clinician has reviewed them, and nothing may mark them reviewed on anyone's
   behalf.
5. Integrations, the scheduler and sending stay off. Each is its own later decision,
   set up from `OPERATIONS.md` section 1, with credentials entered in Vercel by Martin
   and never in the conversation or the repository.

## 7. Recovery, in one place

| What went wrong | Way back |
|---|---|
| Deployment fails or the application regresses | Instant rollback to `dpl_AqEvwjYRoh96nioAJXCidZxyp4WK`, then revert the merge commit on `main` |
| The Marketing OS database objects must go | `RELEASE.md`, "Recovery": first empty and delete the `marketing-assets` bucket in the Supabase dashboard (production refuses a direct delete from the storage tables, and inside the script's transaction that refusal would undo all of it), then the script, which also removes the scheduler function and schedule and the three storage policies; then `migration repair --status reverted 0038 0039 --remote`. Verified on PostgreSQL 17: every pre-existing object and row count identical afterwards. It deletes Marketing OS data; it restores none |
| The history repair must be undone | `migration repair --status reverted 0031 … 0037 --remote` |
| Existing data was damaged | Only the export from step A. This is why step B is a gate |

## 8. What to report at the end

One report, each line marked verified, assumed or not tested:

1. Export: where it is, its size and checksum, the result of each check in step B.
2. Drift check and history before the repair.
3. The `lead_notes` comment.
4. History repair and the migration list after it.
5. Dry-run output, verbatim.
6. Push result; fingerprint before and after; the four checks.
7. PR #31: merge commit.
8. Production deployment: id, commit, status; delivery and login after it.
9. Smoke test, item by item, with who performed each.
10. Preview deployments removed, and how many remain.
11. Library and client onboarding: what was loaded, which organisations matched.
12. Anything left for Martin, as exact steps.
13. Remaining risks: no managed backup; integrations unverified against live services;
    the real pg_cron, pg_net and Vault path for the marketing scheduler has never been
    run; the Bulgarian and clinical reviews have not happened; previews now have no
    credentials and no staging project exists.

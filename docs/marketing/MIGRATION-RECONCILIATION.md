# Migration history reconciliation: 0031-0037

Checked 26 November 2026, read-only. Nothing in production was changed to produce
this report, and the repair in section 3 has not been run.

## 1. The situation

Production's migration history (`supabase_migrations.schema_migrations`) records
0001-0030. The objects that 0031-0037 create are nevertheless in the production
database: they were applied without being recorded. As things stand,
`supabase db push` would try to run 0031-0037 again before 0038 and 0039.

The intended state before this release: 0001-0037 recorded as applied, 0038 and 0039
pending, and a dry run that lists exactly those two.

## 2. Migration by migration

**How each was checked.** A reference database was built on PostgreSQL 17 from the
migration files 0001-0037 alone. One query was then run, unchanged, on the reference
and on production. For each migration's own tables, functions, triggers and views it
returns a count and a hash of the definitions: every column (type, nullability,
default), every constraint, every policy (command, roles, both expressions), every
index, every function body, every trigger definition, every view definition, and the
select/insert/update/delete grants. Function bodies are compared with whitespace
normalised, because 16 functions in production carry Windows line endings and are
otherwise identical.

"Identical" below means the count and the hash were the same on both.

| Migration | What the SQL does | Schema objects in production | Data statements | Verdict |
|---|---|---|---|---|
| `0031_lead_notes` | 1 table (`lead_notes`), RLS on, 3 policies, 1 index, grants, 1 table comment. No function, no trigger. Alters nothing that existed | 1/1 table, 6 columns, 5 constraints, 3 policies, 2 indexes, 11 grants: identical. **The table comment is missing** (see 2.1) | None | Applied. One cosmetic difference |
| `0032_assistant` | 4 tables (`assistants`, `assistant_knowledge`, `assistant_sessions`, `assistant_usage_daily`), 7 functions, 4 policies, 4 indexes, 2 column comments (one on `leads.source`) | 4/4 tables, 55 columns, 32 constraints, 4 policies, 11 indexes, 7/7 functions, 36 grants: identical. Both comments present and identical | None at the top level (the inserts and updates in the file are inside function bodies) | Applied in full |
| `0033_assistant_transcripts` | 1 table (`assistant_events`), 2 functions, 1 policy, 2 indexes, 1 comment | 1/1 table, 8 columns, 8 constraints, 1 policy, 3 indexes, 2/2 functions, 9 grants: identical. Comment present | None at the top level | Applied in full |
| `0034_followup_state` | 7 tables, 2 functions (`app.is_org_admin`, `app.guard_followup_switches`), 1 trigger, 17 policies, 4 indexes, 1 view (`followup_lead_state`), 3 comments | 7/7 tables, 82 columns, 52 constraints, 17 policies, 17 indexes, 2/2 functions, 1/1 trigger, 1/1 view, 73 grants: identical. Comments present | `insert into followup_global (id) values (true) on conflict do nothing`: production has exactly 1 row | Applied in full |
| `0035_followup_messaging` | 9 tables, 2 functions (`app.guard_followup_publication`, `public.claim_followup_actions`), 4 triggers, policies (several created in a loop), 6 indexes, 2 comments | 9/9 tables, 114 columns, 85 constraints, 24 policies, 31 indexes, 2/2 functions, 4/4 triggers, 96 grants: identical. Comments present | None at the top level | Applied in full |
| `0036_newsletter` | 12 tables, 12 functions, 5 triggers, 27 policies, 8 indexes, 1 view (`newsletter_subscriber_state`) | 12/12 tables, 159 columns, 110 constraints, 27 policies, 29 indexes, 12/12 functions, 5/5 triggers, 1/1 view, 123 grants: identical | `insert into newsletter_global (id) values (true) on conflict do nothing`: production has exactly 1 row | Applied in full |
| `0037_newsletter_default_on` | 1 function (`app.newsletter_default_settings`), 1 trigger on `organizations`, and a backfill of one `newsletter_settings` row for each clinic that is not an e-commerce client | 1/1 function, 1/1 trigger: identical | Backfill: 0 lead-generation clinics in production lack a `newsletter_settings` row, which is its complete effect | Applied in full |

Across the whole `public` and `app` schemas, not only these migrations' objects, the
earlier category-level comparison also matched: 652 columns, 393 constraints, 5 enums,
148 indexes, 99 policies, row level security on 50 tables, 27 triggers, 2 views, 311
table grants.

### 2.1 The one difference

`0031` ends with `comment on table public.lead_notes is '…'`. Production has no comment
on that table. A comment is documentation: it changes no behaviour, no permission and no
data, and `lead_notes` is otherwise identical and in use (9 rows).

It does not prevent 0031 being marked applied. To make production match the file
exactly, run this once (it is the statement from the file, and a schema-level change to
production, so it needs the same confirmation as the repair):

```sql
comment on table public.lead_notes is
  'Agency working notes on a lead ("tried to call, waiting for a call back"). Platform admins only; never sent to a clinic or an ad platform.';
```

### 2.2 What production has that the files do not create, and why it is not a concern

- `app.dispatch_from_cron` and `public.commerce_retry_health`: from `0017`, which is
  recorded as applied; the reference build leaves that file out because it needs pg_cron.
- `public.rls_auto_enable`: a Supabase platform function.
- `REFERENCES`, `TRIGGER` and `TRUNCATE` grants to `anon`, `authenticated` and
  `service_role` on tables: Supabase's platform default privileges. They were there
  before 0031 and are not something these migrations set or remove.

### 2.3 What could not be verified

- **How and when 0031-0037 were applied**, and by whom. The database does not record it.
- **Objects outside the `public` and `app` schemas.** None of these seven files touches
  one (no storage bucket, no cron job, no Vault entry), so nothing was expected there,
  and nothing was compared there.
- **Statements whose effect leaves no trace**: `drop policy if exists`, `drop trigger
  if exists` and `revoke` lines that precede a create. Their end state is what was
  compared, and it matches.
- **Function grants** were compared by name for every function these files create
  (all as intended); production carries additional default grants on older functions.

## 3. The repair

All seven can be safely marked applied: every effect is present and identical, except
the comment in 2.1.

The installed CLI is Supabase CLI **3.4.0**. Its syntax, read from `--help` and not from
memory: commands act on the local database unless `--remote` is given;
`supabase migration repair --status applied|reverted [--remote] <version...>`.
`migration repair` writes rows to the history table only. It executes none of the
migration's SQL.

**Not to be run until Martin confirms.**

```bash
# From the repository root, on the branch or on main after the merge.
npx supabase link --project-ref rckcghryltzccyzotbto     # once; asks for the database password

# 1. See the current state. Read-only.
npx supabase migration list --remote
#    0001-0030: local and remote. 0031-0039: local only.

# 2. Record 0031-0037 as applied. Changes the history table and nothing else.
npx supabase migration repair --status applied 0031 0032 0033 0034 0035 0036 0037 --remote
#    The CLI asks for confirmation ("Mark 7 migrations as applied"). Answer yes.

# 3. Confirm. Read-only.
npx supabase migration list --remote
#    0001-0037: local and remote. 0038, 0039: local only.
npx supabase db push --dry-run --remote
```

Expected output of the dry run, and the only acceptable one:

```
DRY RUN: migrations will *not* be pushed to the database.
Would push these migrations:
 • 0038_marketing_os.sql
 • 0039_marketing_integrity.sql
```

If it lists anything else, stop: do not push.

To undo the repair: `npx supabase migration repair --status reverted 0031 0032 0033 0034
0035 0036 0037 --remote` removes the seven rows again.

### 3.1 Rehearsal

The procedure was rehearsed with this CLI against a local PostgreSQL 17.12 database put
into production's state: 0001-0037 applied, 0001-0030 recorded.

| Step | Observed |
|---|---|
| Dry run before the repair | Listed 0031-0039: all nine |
| `migration repair --status applied 0031 … 0037` | "Repaired migration history: [0031 0032 0033 0034 0035 0036 0037] => applied". History 37 rows. A fingerprint of every existing object was identical before and after |
| Dry run after the repair | Listed exactly `0038_marketing_os.sql` and `0039_marketing_integrity.sql` |
| `db push` | Applied both. History 39 rows; 41 `mkt_` tables, all with row level security; the fingerprint of everything that is not `mkt_` unchanged; no new cron job |
| Dry run again | "Remote database is up to date." |

The rehearsal used stand-ins for pg_cron, pg_net and Vault (see RELEASE.md, "PostgreSQL
17"), and a database URL in place of a linked project. Against production the CLI
connects through the linked project, which could not be exercised here.

If the repair cannot be run for any reason, the forward-only alternative is not needed:
no migration requires reconciling by SQL. Do not "fix" the history by pushing with
`--include-all`; that re-executes 0031-0037.

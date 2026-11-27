# Release checks

Read-only queries used to prepare the Marketing OS release. Neither writes anything.

| File | What it is for |
|---|---|
| `reconcile-0031-0037.sql` | One row per migration 0031-0037: counts and definition hashes of every table, column, constraint, policy, index, function, trigger, view and grant that migration creates. Run it with `psql -At -f` |
| `reconcile-0031-0037.expected.txt` | Its output on a PostgreSQL 17 database built from the migration files, and on production on 26 November 2026 (identical). Any difference today is schema drift: stop |
| `existing-schema-fingerprint.sql` | One hash over everything that is NOT part of the Marketing OS (columns, constraints, indexes, policies, RLS flags, functions with grants, triggers, table grants, the other cron jobs, the number of organisations). Run it before and after applying 0038-0039: the two results must be the same. It has no fixed expected value |

Columns of the reconciliation output: migration, tables expected/found, tables with RLS,
columns, constraints, policies, indexes, functions, triggers, views, grants.

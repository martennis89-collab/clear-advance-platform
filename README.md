# Clear Advance Platform

Multi-tenant lead and measurement infrastructure for Clear Advance's clients.
Kamborlieva is client #1, not the product — see `CLAUDE.md`.

- `ARCHITECTURE.md` — where this is going
- `PRODUCT.md` — the product contract and drift test
- `ROADMAP.md` — what is built now and what remains locked
- `FOLLOWUPS.md` — patient e-mail follow-up: what is built, what is switched off, what needs a decision

## Local setup

```bash
npm install
npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor
cp .env.example .env.local
npm run db:reset
```

`npx supabase start` prints the API URL, anon key and service-role key for the local
stack; copy them into `.env.local`.

Create the first users and an ingestion key:

```bash
npm run user:create -- martennis89@gmail.com CHANGE_ME --platform-admin
npm run user:create -- clinic@example.bg CHANGE_ME --org kamborlieva --role owner
npm run key:create -- kamborlieva "Kamborlieva landing page"
```

`key:create` prints the key once; only its SHA-256 hash is stored. Paste it into
`kamborlieva-lp` as `CLEAR_ADVANCE_API_KEY`.

```bash
npm run dev
npm run verify:isolation
npm run verify:ingestion
npm run verify:delivery
```

Advertising identifiers are accepted only with marketing consent and retained for 90
days. Production schedules the purge daily through `vercel.json`; `npm run
attribution:purge` remains available for a manual run. The same configuration drains
the delivery queue every five minutes, while a newly captured Lead is also attempted
immediately. Set a distinct `CRON_SECRET` in Vercel so scheduled GET requests are
authenticated. Raw client IP and user agent are not stored.

## Sending a lead

```bash
curl -X POST http://localhost:3100/api/v1/leads \
  -H "Authorization: Bearer ca_sk_..." \
  -H "Content-Type: application/json" \
  -d '{"name":"Maria","phone":"0888123456","consent_privacy":true,"event_id":"ld-1"}'
```

The organisation is resolved from the API key. An `organization_id` in the body is
ignored.

The same bearer key authorises `GET /api/v1/config`, which returns only public
browser configuration such as the enabled Meta pixel id. Ad-platform tokens remain
encrypted in Clear Advance and are never returned to a landing page.

## Order delivery retries (per environment)

Until this is configured no commerce connection can be switched to real
payments, and `/admin` says so. Migration 0017 creates the `clear-advance-delivery`
cron job, so only two Vault secrets are missing. They are deliberately not in a
migration: they are per-environment secrets, and a migration is replayable
history that everyone can read.

| Vault secret | Value |
|---|---|
| `clear_advance_dispatch_url` | `https://<deployment>/api/v1/dispatch` |
| `clear_advance_dispatch_secret` | the same value as **`DISPATCH_SECRET`** |

**Use `DISPATCH_SECRET`, not `CRON_SECRET`.** The route has two handlers: `GET`
is for Vercel Cron and checks `CRON_SECRET`, `POST` is what the database calls
through `net.http_post` and checks `DISPATCH_SECRET`. Using the wrong one fails
silently on every retry, which is why `.env.example` asks for them to be
distinct.

Add them in the Supabase dashboard under Vault, or in SQL — note the value comes
first:

```sql
select vault.create_secret('https://<deployment>/api/v1/dispatch', 'clear_advance_dispatch_url');
select vault.create_secret('<DISPATCH_SECRET>', 'clear_advance_dispatch_secret');
```

Locally the URL must be reachable from inside the database container, so use
`http://host.docker.internal:3100/api/v1/dispatch` — `app.dispatch_from_cron()`
allows that host specifically and otherwise insists on HTTPS.

Check it took:

```sql
select exists(select 1 from cron.job where jobname='clear-advance-delivery' and active),
       exists(select 1 from vault.secrets where name='clear_advance_dispatch_url'),
       exists(select 1 from vault.secrets where name='clear_advance_dispatch_secret');
```

# Clear Advance Platform

Multi-tenant lead and measurement infrastructure for Clear Advance's clients.
Kamborlieva is client #1, not the product — see `CLAUDE.md`.

- `ARCHITECTURE.md` — where this is going
- `PRODUCT.md` — the product contract and drift test
- `ROADMAP.md` — what is built now and what remains locked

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
curl -X POST http://localhost:3000/api/v1/leads \
  -H "Authorization: Bearer ca_sk_..." \
  -H "Content-Type: application/json" \
  -d '{"name":"Maria","phone":"0888123456","consent_privacy":true,"event_id":"ld-1"}'
```

The organisation is resolved from the API key. An `organization_id` in the body is
ignored.

The same bearer key authorises `GET /api/v1/config`, which returns only public
browser configuration such as the enabled Meta pixel id. Ad-platform tokens remain
encrypted in Clear Advance and are never returned to a landing page.

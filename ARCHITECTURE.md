# Clear Advance Platform — Architecture

The long-term picture. Written down so the direction is unambiguous and the code can
stay boring. **Most of this does not exist yet** — every section is tagged with the
version that builds it, and `CLAUDE.md` forbids building ahead.

## The shape of the thing

```
                         CLEAR ADVANCE PLATFORM
                                  │
                    ┌─────────────┴─────────────┐
                    │     MASTER DASHBOARD      │  (Clear Advance staff)
                    │                           │
                    │ Clients          V0.1     │
                    │ Leads            V0.2     │
                    │ Appointments     V0.3     │
                    │ Sales / Revenue  V0.4     │
                    │ Spend / ROAS     V0.6+    │
                    │ Tracking health  V0.6+    │
                    └─────────────┬─────────────┘
                                  │
                 ┌────────────────┼────────────────┐
                 ▼                ▼                ▼
            Kamborlieva       Client #2        Client #3
            Dashboard         Dashboard        Dashboard
            Leads    V0.2
            Pipeline V0.3
            Revenue  V0.4
```

Every client sees the same application at `app.clearadvance.bg`, scoped to their own
organisation. We do not maintain twenty dashboards.

## Lead and event flow

```
        CLIENT LANDING PAGES / WEBSITES        (separate repos, dumb on purpose)
                 │
                 │  POST /api/v1/leads   +  Authorization: Bearer ca_sk_...
                 ▼
        CLEAR ADVANCE INGESTION API            V0.2
                 │
          validate -> rate-limit -> dedupe -> resolve tenant from key
                 │
          ┌──────┴──────┐
          ▼             ▼
     PostgreSQL     Event Engine                V0.5
     (Supabase)          │
                         ▼
                       Stape                    V0.6
                         │
                  ┌──────┴──────┐
                  ▼             ▼
                Meta          Google            V0.6+
```

The important inversion: **landing pages do not talk to Stape, Meta or Google.** They
talk to us; we own the event engine. Adding a fourth ad platform then means changing one
codebase, not seven websites.

> Transitional exception: `kamborlieva-lp` still fires its own Meta Pixel + Stape CAPI
> `Lead` event, because the central event engine is V0.5. That call moves here when the
> engine exists — not before.

## Data model

One Supabase project, one Postgres database. **Not** one database per client.

```
organizations                                   V0.1
    │
    ├── organization_members  (user + org, role) V0.1
    ├── api_keys              (ingestion creds)  V0.2
    │
    ├── leads                                    V0.2
    │      ├── lead_status_history               V0.3
    │      ├── appointments                      V0.3
    │      └── sales                             V0.4
    │
    ├── campaigns             (spend by day)     V0.6
    ├── tracking_events                          V0.5
    └── integrations          (Stape, Meta, ...) V0.6

profiles  (mirrors auth.users, holds is_platform_admin)   V0.1
```

Every tenant-scoped row carries `organization_id`, and Postgres Row Level Security
enforces that a member of one organisation can never read another's rows — including
through a compromised or buggy application layer. Clear Advance staff
(`profiles.is_platform_admin`) can read across organisations.

## Access model

| Who | Sees |
|---|---|
| Clear Advance admin (Martin) | `/admin` — every client, plus any single client's view |
| Clinic owner / staff | `/o/<slug>` — their organisation only |
| Landing page (machine) | Nothing. Write-only, through one API key, into one org. |

Users are created by invitation. There is no public signup, and there will not be one
until the product is sold self-serve.

## Onboarding a future client (the point of all this)

```
+ Add Client -> name, domain, industry, currency, timezone
             -> generate organization + API key
             -> paste the key into their landing page
             -> their leads appear in their dashboard
```

No new CRM. No new dashboard. No new database. In V0.2 this is two scripts
(`create-user`, `create-api-key`) plus a seed row; the wizard is a later convenience,
not a missing capability.

## Version map

| Version | Adds | Status |
|---|---|---|
| V0.1 | Supabase, auth, organizations, members, roles, RLS, admin + client shells | done |
| V0.2 | `api_keys`, `leads`, ingestion API, lead list, Kamborlieva connected | done |
| V0.3 | CRM pipeline, status history, appointments, lead notifications | done |
| V0.4 | Sales and revenue | done |
| V0.5 | Event engine (`tracking_events`) | done |
| V0.6 | Stape delivery, tracking health | done |
| V0.7 | Client onboarding console, Meta CAPI as a destination | done |
| Later | Meta/Google tags in the container, ad spend, ROAS | not started |

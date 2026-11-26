# Marketing OS: integrations and credentials

**No integration here has ever been run against a live service.** Every adapter was
written without credentials and tested against fixtures. "Implemented" below means the
code exists and its fixture tests pass. It does not mean it works against the real API.

Every credential is an environment variable set in the deployment (Vercel → Project →
Settings → Environment Variables). None is stored in the database, and no screen ever
shows a value: the Integration Centre (`/marketing/integrations`) shows only whether each
is set.

The platform is fully usable with none of these set. See "Manual workflows" at the end.

## Summary

| Integration | State | To use it |
|---|---|---|
| Meta Marketing API (read-only) | Implemented, fixture-tested, **never run live** | Token, API version, an ad account id per client |
| Meta: creating or changing anything | **Not built** | A separate decision |
| Meta Ad Library | Implemented, import logic fixture-tested, HTTP adapter untested, **never run live** | Its own token; subject to Meta's access rules |
| Higgsfield | **No API adapter.** Manual workflow only | Nothing |
| AI provider | Implemented, fixture-tested, **never run live**. Off by default | Flag and key |
| ClearAdvance CRM | Built in (count-only database function) | Link the marketing client to its organisation |
| Landing pages | Built in (existing lead ingestion) | The page must pass the ad and campaign ids |
| Object storage | Supabase Storage bucket `marketing-assets`, created by migration 0038. **Not exercised**: the local test stack had no storage service | Apply the migration |
| Worker (`/api/v1/marketing/run`) | Implemented, **not scheduled** | Schedule it |
| Resend, webhooks, Google Ads | Not used by this module | — |

## Meta Marketing API (read-only)

What it does when configured: reads campaigns, ads and daily insights for a client's ad
account, records them as "synced", and derives delivery from impressions. It never
writes to Meta.

**Everything about Meta's API in the code - field names, permission names, error codes,
rate-limit headers - was written from the engineer's knowledge, not checked against
Meta's current documentation.** Check each against the Marketing API reference before
the first live run. The first run should be "Test connection", which only reads.

| Variable | Meaning |
|---|---|
| `MARKETING_META_ACCESS_TOKEN` | A system-user access token from the agency's Meta Business, with read access to each client's ad account |
| `MARKETING_META_API_VERSION` | The Graph API version to call, for example the current one from Meta's changelog. There is deliberately no default: an unset version makes the adapter refuse to call rather than quietly age |

Steps (verify each in Meta's documentation; the names of screens change):

1. In Meta Business Settings, create a system user for the agency and assign it each
   client ad account with a read-level role.
2. Generate a token for that system user with the `ads_read` permission.
3. Set the two variables above and redeploy.
4. In the Marketing OS, put each client's ad account id on the client (Profile →
   Channels). Format `act_<number>`.
5. Integration Centre → Meta Marketing API → **Test connection**. It reports the account
   and which permissions are missing.
6. **Sync now** for one client, 7 days. Check the campaign and ad list against Ads
   Manager before trusting anything.

Known limits and behaviour:

- A token that can read an ad account can read its spend. Treat it accordingly.
- Budgets returned by Meta are divided by 100, which is wrong for zero-decimal
  currencies. Only campaigns the sync itself creates take a budget from Meta.
- An ad is linked to its concept only when its name follows the naming convention.
  Others arrive "unclassified" for a person to assign.
- When a person confirms an ad's status by hand, the next sync after that overrides it.
  This is a judgement call that was made without you; say if a manual confirmation
  should always win.
- "Disconnect" means removing the variable in Vercel. Per client, "Stop syncing" clears
  the ad account id.

Not available, and not to be added without a separate decision: creating campaigns, ad
sets or ads; uploading creatives; pausing or resuming; changing budgets. The campaign
page shows a dry-run payload for information only.

## Meta Ad Library

Imports public advertisements into Competitor intelligence as research records.

| Variable | Meaning |
|---|---|
| `MARKETING_META_ADLIBRARY_TOKEN` | A token permitted to call the Ad Library API. The ads token is not reused for this |

What is known and not verified here: the API's coverage of ordinary commercial ads is
limited by region, access requires identity confirmation and app review on Meta's side,
and it returns no spend or performance for commercial ads. Whether it returns anything
useful for Bulgaria, the UK, Spain, Germany, the US or Australia has to be found out
with a real token.

It does not fetch or scrape the advertisement's page. Without a token, save
advertisements by hand or import a CSV (Competitor intelligence → Save a record /
Import).

## Higgsfield

There is no API adapter. No public HTTP contract was available to build against, and
none was guessed. `HIGGSFIELD_API_KEY` is reserved for a future adapter; setting it
changes nothing today.

The supported workflow, all inside the application:

1. Creative studio → build the brief.
2. Brief page → copy or download the production prompt; "Open the client's Higgsfield
   project" if the project URL is on the client.
3. Generate in Higgsfield.
4. Brief page → upload the result, with the Higgsfield job id. It inherits the brief's
   concept, angle, hook and name.

The interface an adapter would implement (`CreativeGenerationProvider`) exists in
`lib/marketing/integrations/higgsfield.ts`.

## AI provider

Off unless both are true: `MARKETING_AI_ENABLED` is exactly `true`, and a key is set.
With it off, the AI strategist answers from records only and says so. Briefs, the
matrix, opportunities and recommendations never use a model.

| Variable | Meaning |
|---|---|
| `MARKETING_AI_ENABLED` | `true` to allow calls |
| `MARKETING_AI_PROVIDER` | `anthropic` (default) or `openai` |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | The key for the chosen provider |
| `MARKETING_AI_MODEL` | Optional for Anthropic; required for OpenAI |
| `MARKETING_AI_PRICE_IN_PER_MTOK`, `MARKETING_AI_PRICE_OUT_PER_MTOK` | Optional. Without them the usage panel shows tokens and no cost |

What is sent to the provider when it is on: the question, and compact records the asker
may already read (knowledge items, a client's marketing profile, coverage statuses,
experiment summaries, aggregated delivery and count-only funnel figures, research
notes). No patient-level data exists in the Marketing OS to send. No credential is sent.
Research and other imported text is wrapped as untrusted data.

What a model can do: answer, and propose drafts. A person creates each draft by pressing
its button. It cannot approve, publish, spend or send.

Before switching it on: decide whether client marketing profiles and performance
aggregates may be sent to that provider under your agreements with clinics.

## ClearAdvance CRM and landing pages

Outcomes come from the existing CRM through one database function, `mkt_funnel`, which
returns counts per campaign and ad for enquiries created in a period. Nothing to
configure except linking each marketing client to its organisation.

For an enquiry to be attributed to an ad, the landing page must send the **Meta ad id**
as `ad_id` and the **Meta campaign id** as `campaign_id` to `POST /api/v1/leads` (both
fields already exist), typically from URL parameters set in the ad's URL template.
Enquiries without them are counted in the client's totals and shown as "unattributed".
They are never assigned to a campaign.

## The worker

`GET` or `POST /api/v1/marketing/run` with `Authorization: Bearer <secret>`, where the
secret is `MARKETING_RUN_SECRET` or, if unset, `CRON_SECRET`. It runs the fixed
automations (review-due tasks, playbook-update notices, the weekly rhythm, opportunity
refresh) and, when Meta is configured, a 7-day sync per client.

It is **not in `vercel.json`**. Until it is scheduled, automations run only when someone
presses "Refresh" or "Create this week's rhythm tasks", and Meta syncs only when someone
presses "Sync now". To schedule it daily, add to `vercel.json`:

```json
{ "path": "/api/v1/marketing/run", "schedule": "37 5 * * *" }
```

## Manual workflows (no credentials needed)

| Instead of | Do |
|---|---|
| Meta sync | Campaigns → Import: an Ads Manager CSV export with Day, Campaign name, Campaign ID, Ad name, Ad ID, Amount spent, Impressions, Link clicks. Previewed before anything is written; re-importing the same days replaces them; an import can be rolled back |
| Automatic ad status | Campaign page → each ad: set publication and delivery, "Confirm status" |
| Ad Library | Competitor intelligence → Save a record, or import a CSV |
| Higgsfield API | Export the prompt, generate, upload |
| AI strategist | Ask anyway: it answers from records |
| PDF report | Report page → Print → Save as PDF in the browser |
| XLSX | Export the sheet as CSV first. XLSX is not read |

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Every `/marketing` page sends an admin to `/admin` with a notice | Migration 0038 is not applied |
| "API version not configured" | `MARKETING_META_API_VERSION` is unset |
| "Token expired" or an authentication error | Regenerate the system-user token |
| A permission error on Test connection | The system user lacks `ads_read` or is not assigned the ad account |
| Rate limited | The adapter backs off and the run is recorded as failed; run it again later |
| Asset upload fails | The `marketing-assets` bucket is missing, or the project's storage size limit is below the file's size. Register the asset by link instead |
| Enquiries all "unattributed" | The landing page is not passing `ad_id` and `campaign_id` |

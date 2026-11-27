# Marketing OS: integrations and credentials

**No integration here has ever been run against a live service.** No credentials were
available. Every statement below carries one of five labels, and only these five:

| Label | Means |
|---|---|
| **Verified (docs)** | Read in the provider's official documentation or official source code, in this session; the source and date are in the Sources table |
| **Fixtures only** | The code does it, and tests with fixtures prove it; nothing is known about the live service's behaviour |
| **Awaiting credentials** | Cannot be known until a live call is made with a real credential (often because the official page could not be read) |
| **Awaiting permission** | Depends on an access grant, review, identity check or account plan on the provider's side |
| **Unsupported** | Not built, by design or because it could not be verified |

The official reference sites (developers.facebook.com, facebook.com/ads/library/api,
docs.higgsfield.ai, cloud.higgsfield.ai, higgsfield.ai, github.com) **could not be
reached** from the environment this was written in (DNS refused or proxy 403, 26
November 2026). What is "Verified (docs)" was read in the providers' **official SDKs
and example code**, fetched from the npm registry, PyPI and raw.githubusercontent.com.
Those are generated from or maintained by the providers themselves; they are not the
reference pages, and where the reference pages would be needed the statement is marked
"NOT VERIFIED - could not reach <url>".

## Credentials checklist

All credentials are environment variables of the deployment (Vercel > Project >
Settings > Environment Variables), read on the server only. None is stored in the
database, logged, sent to a browser or shown on a screen; the Integration Centre
(`/marketing/integrations`) shows only "Set" or "Not set". This is the more secure
option for this application, and the owner agreed to keep it. Setting any of them in
production needs Martin's approval at the time (`CLAUDE.md`).

| Variable | What it is | Where to get it | Required for | Verified against docs |
|---|---|---|---|---|
| `MARKETING_META_ACCESS_TOKEN` | Meta system-user access token with `ads_read` | Meta Business Settings > Users > System users > Generate token (URL not verified) | Meta sync and Test connection | No - permission and setup pages unreachable |
| `MARKETING_META_API_VERSION` | Graph/Marketing API version, `v<major>.<minor>`; no default | [Graph API versions](https://developers.facebook.com/docs/graph-api/changelog/versions); Meta's SDK 27.0.0 uses `v27.0` | Meta sync, Ad Library | Partly - `v27.0` read in Meta's SDK `src/api.js`; the versions page unreachable |
| `MARKETING_META_LEAD_ACTION_TYPES` | Optional. Comma-separated Insights `action_type` names counted as platform leads | The client's Ads Manager setup (instant form or pixel event); [AdsActionStats](https://developers.facebook.com/docs/marketing-api/reference/ads-action-stats/) | Platform lead count only | No - action type names not verified |
| `MARKETING_META_LOOKBACK_DAYS` | Optional. Days the incremental sync re-reads, 1-37, default 7 | Our setting | Incremental sync | No - Meta's restatement window not verified |
| `MARKETING_META_ADLIBRARY_TOKEN` | User access token of an app with Ad Library API access | [Ad Library API](https://www.facebook.com/ads/library/api) after identity confirmation | Ad Library import | No - page unreachable |
| `HIGGSFIELD_CREDENTIALS` | `KEY_ID:KEY_SECRET` | [Higgsfield cloud console](https://cloud.higgsfield.ai) | Generate with Higgsfield | Yes for the format (official SDK README); console page unreachable |
| `HIGGSFIELD_IMAGE_ENDPOINT` | Model endpoint for images, e.g. `flux-pro/kontext/max/text-to-image` (the SDK's example) | [Higgsfield API docs](https://docs.higgsfield.ai) | Generate with Higgsfield | Partly - the example endpoint is in the official SDK; the model catalogue unreachable |
| `MARKETING_AI_ENABLED`, `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`, `MARKETING_AI_*` | AI strategist (unchanged; see "AI provider") | The provider's console | AI answers | Not part of this review |
| `MARKETING_RUN_SECRET` (or `CRON_SECRET`) | Bearer secret for the worker | Generate locally | `/api/v1/marketing/run` | Not a provider credential |
| `MARKETING_INTEGRATION_FIXTURES=true` **and** `MARKETING_FIXTURES_ACK=not-live` | Browser QA against fixtures | - | QA only | **Never set in production.** Refused when `VERCEL_ENV=production` whatever their value |
| `META_GRAPH_BASE`, `HIGGSFIELD_API_BASE` | Stand-in API hosts for local testing | - | Tests only | Ignored when `NODE_ENV=production` |

## Summary per provider

| Provider | Verified (docs) | Fixtures only | Awaiting credentials | Awaiting permission | Unsupported |
|---|---|---|---|---|---|
| Meta Marketing API | Base URL and version in the path; field names for campaigns, ad sets, ads, ad account and insights; `status`/`effective_status` enumerations per level; insights `level`, `time_range`, `time_increment`, `date_preset`; `actions` as `{action_type, value}`; cursor paging; error object keys incl. `is_transient`; `me/permissions` shape | Paging, retries, error naming, token redaction, idempotent incremental and history sync, ad-set mapping, delivery reconciliation, manual-confirmation rule, fixture mode | `ads_read` sufficiency; Bearer header auth; error-code meanings; usage headers; one row per day; action type names; restatement window | System-user token and ad-account assignment in each client's Business Manager | Writes of any kind; budgets (not imported); token-expiry date; ad creative details beyond the creative id |
| Meta Ad Library | Endpoint `ads_archive`; parameters `search_terms`, `ad_reached_countries`, `search_page_ids`, `ad_active_status` (default `ALL`), `limit`, `fields`; every field requested; dates as `YYYY-MM-DD`; paging by `paging.next` | HTTP adapter (parameters, paging without the token, field mapping), import into `mkt_research` with de-duplication | Which fields are populated for commercial ads; `ad_type` values | Identity and location confirmation; app access; country coverage of commercial ads (EU and UK only, per search excerpts) | Spend/impressions for commercial ads; downloading creatives; scraping or fetching snapshot pages |
| Higgsfield | Public HTTP API at `api.higgsfield.ai`; `Authorization: Key KEY_ID:KEY_SECRET`; submit by POST to a model endpoint; answer `{status, request_id, status_url, cancel_url, images[], video}`; status `GET /requests/{id}/status`; statuses `queued`, `in_progress`, `completed`, `failed`, `nsfw` (failed and nsfw refunded); errors 401, 403 (credits), 400, 422 | Submit, check status, download into storage, record as a draft generated asset linked to the brief, no double storage | Model catalogue and per-model input schema; whether `aspect_ratio` is accepted by the configured model | API balance or plan; pricing (search excerpts: own USD balance) | Video generation; cost figures; brand/project features; webhooks (documented, not used); background polling |

## Meta Marketing API (read-only)

Reads campaigns, ad sets, ads and daily insights for a client's ad account into the
Marketing OS. It never writes to Meta: the only HTTP verb in the adapter is GET.

### What is requested

| Object | Edge | Fields | Label |
|---|---|---|---|
| Campaign | `act_<id>/campaigns` | `id,name,objective,status,effective_status,start_time,stop_time` | Verified (docs) - `Campaign.Fields` |
| Ad set | `act_<id>/adsets` | `id,name,campaign_id,status,effective_status` | Verified (docs) - `AdSet.Fields` |
| Ad | `act_<id>/ads` | `id,name,status,effective_status,adset_id,campaign_id,creative` (only the creative's `id` is kept) | Verified (docs) - `Ad.Fields` |
| Ad account | `act_<id>` | `id,name,account_status,currency` | Verified (docs) - `AdAccount.Fields` |
| Insights | `act_<id>/insights`, `level=ad`, `time_increment=1`, `time_range={since,until}` | `ad_id,adset_id,campaign_id,date_start,date_stop,account_currency,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions` | Fields and parameters Verified (docs); "one row per day" Awaiting credentials (rows whose `date_start` and `date_stop` differ are refused) |
| Permissions | `me/permissions` | `{permission, status}` with `granted`, `declined`, `expired` | Verified (docs) |

The ad account id is `act_` plus digits (Verified (docs): the SDK addresses AdAccount
nodes this way). Anything else is refused before it becomes part of a URL.

### Statuses

`status` is `ACTIVE | PAUSED | ARCHIVED | DELETED` at every level. `effective_status`
(Verified (docs)):

- campaign: `ACTIVE, ARCHIVED, DELETED, IN_PROCESS, PAUSED, WITH_ISSUES`
- ad set: the campaign list plus `CAMPAIGN_PAUSED`
- ad: `ACTIVE, ADSET_PAUSED, ARCHIVED, CAMPAIGN_PAUSED, DELETED, DISAPPROVED, IN_PROCESS, PAUSED, PENDING_BILLING_INFO, PENDING_REVIEW, PREAPPROVED, WITH_ISSUES`

Mapping to `publication_status` (our convention): ACTIVE -> published; PAUSED,
ADSET_PAUSED, CAMPAIGN_PAUSED -> paused; ARCHIVED, DELETED -> archived; PENDING_REVIEW,
DISAPPROVED -> not published; IN_PROCESS, WITH_ISSUES, PREAPPROVED, PENDING_BILLING_INFO
-> unknown. Meta's exact word is stored beside it in `external_status` (ads and
campaigns), so a person reads Meta's term rather than our translation. None of these
values means "delivering".

### Figures and conversion metrics

Stored per ad per day in `mkt_performance`: spend, impressions, reach, clicks (link
clicks from `inline_link_clicks`; all `clicks` only when Meta does not report link
clicks), landing page views (the `landing_page_view` action) and platform leads.
Frequency and account currency are read but not stored (frequency is derivable; currency
is recorded on the run). Field names: Verified (docs). Action type names
(`landing_page_view`, lead types): Awaiting credentials - seen only in a search excerpt
of Meta's AdsActionStats reference.

**Platform leads are Meta's own count** of the configured action types
(`MARKETING_META_LEAD_ACTION_TYPES`). Unset, they are not imported. They are kept
separate from CRM outcomes, which come only from `mkt_funnel` (counts of real
enquiries); a platform lead is not an enquiry. `action_values` is not imported.

### Budgets

**Unsupported (not imported).** Meta reports budgets in the account currency's smallest
unit; the factor per currency is on Meta's "Currencies" page, which could not be read
(search excerpts show an "offset" of 100 for USD and 1 for some currencies). Dividing
by 100, as the earlier adapter did, is wrong for currencies without minor units. A wrong
budget on a screen is worse than none, so budgets are entered by a person on the
campaign.

### Sync

- Incremental: the last `MARKETING_META_LOOKBACK_DAYS` days (default 7), re-read every
  time because recent days are revised. Meta's actual restatement window: Awaiting
  credentials. Fixtures only.
- History: 30 or 90 days, fetched 30 days at a time, recorded with `kind: 'history'`.
  Fixtures only.
- Both are idempotent: campaigns and ads matched by Meta's id, one figure per ad per
  day. Fixtures only.
- Campaigns Meta has and we do not are created with `origin: 'external'`,
  `data_source: 'sync'`, status published, paused or archived (IN_PROCESS and
  WITH_ISSUES become "paused", with Meta's word in `external_status`) and **never an
  approver**. A campaign planned here and matched by id or exact name keeps its
  workflow status and every field; only `external_id` and `external_status` are
  written. An external campaign moves only as migration 0039 allows without a person
  (to paused, to archived, paused to published). Fixtures only.
- Ad sets: each ad gets `adset_name` and `adset_external_id`; no new table. Fixtures only.
- Delivery reconciliation, for the ads Meta listed: `delivery_status` comes **only from
  impressions** on file (delivering if any in the last 3 days, stopped if earlier, no
  delivery if never), with `first_delivery_on` and `last_delivery_on`. Internal
  approval, experiment participation and evidence are not touched. Fixtures only.
- Manual confirmation: a person's confirmation (`status_confirmed_by`, `status_confirmed_at`)
  is kept and never cleared by a sync. Meta's report is stored as `external_status` with
  `external_status_at`. `publication_status` follows whichever is newer, and
  `status_source` says which (`manual` or `sync`); the Integration Centre lists ads with
  both and says which was used (`adStatusBasis`). Fixtures only.

### Errors, rate limits and tokens

- Error object keys `message, type, code, error_subcode, is_transient, fbtrace_id`:
  Verified (docs). `is_transient: true` makes a failure retryable.
- Code meanings (Awaiting credentials; NOT VERIFIED - could not reach
  developers.facebook.com): 190 auth (463 expired, 460/467 invalidated); 4, 17, 32, 613,
  80000-80014 rate limits; 10, 200-299 permission; 100/33 not found; 1, 2 temporary.
  Search excerpts of Meta's Insights error-code page list 80000, 80003, 80004, 80014 as
  ad-account limits, 17/2446079 as a user limit, and 613 as shared between limits.
- Shown to a person as one of: authentication failed, permission denied, rate limited,
  not found, timed out, network error, unexpected answer, not configured, or "API
  version not configured". Never a stack trace, never a token (redacted from every
  message, including Meta's own text).
- Usage headers `x-business-use-case-usage`, `x-app-usage`, `x-ad-account-usage`: read
  for the "rate-limit status" line only. Awaiting credentials (search excerpt names
  X-Business-Use-Case with `call_count`, `total_cputime`, `total_time`,
  `estimated_time_to_regain_access`).
- Token sent in an `Authorization: Bearer` header so it is in no URL. Awaiting
  credentials: Meta's SDKs send `access_token` as a parameter instead. If Meta refuses
  the header, the first Test connection fails as an authentication error.
- Token expiry date: Unsupported (the `debug_token` fields were not verified). An
  expired token appears as an authentication error.
- Paging: the ready-made `paging.next` link is never requested, because it can carry the
  token; the cursor `paging.cursors.after` is used, and paging stops when `next` is
  absent (Verified (docs)).

### Setup

1. In Meta Business Settings, open Users > System users and create a system user for
   ClearAdvance.
2. Assign each client ad account to that system user with the lowest role that can view
   performance.
3. Generate a token with `ads_read`. Do not grant `ads_management`.
4. Set `MARKETING_META_ACCESS_TOKEN` and `MARKETING_META_API_VERSION` in the deployment
   environment; optionally `MARKETING_META_LEAD_ACTION_TYPES` and
   `MARKETING_META_LOOKBACK_DAYS`. Redeploy.
5. On `/marketing/integrations`, "Client configuration": enter each client's ad account
   id (`act_<digits>`), optionally its page id, and switch sync on.
6. "Test connection" (token only, then with a client). Only a successful live test makes
   the integration read "Connected".
7. "Sync now" with "Recent days", then a 90-day history if wanted.

Steps 1-3: Awaiting permission (each client's Business Manager) and NOT VERIFIED against
Meta's system-user pages.

## Meta Ad Library

Imports competitors' advertisements into Competitor intelligence as unreviewed research
(`mkt_research`, `source: 'sync'`, de-duplicated by platform and library id). It calls
the API only: it does not open snapshot pages, read their HTML or scrape the website.
Its own token; the ads token is never used in its place.

| Statement | Label |
|---|---|
| `GET <version>/ads_archive` on graph.facebook.com with `search_terms`, `ad_reached_countries` (country code), `search_page_ids`, `ad_active_status` (default `ALL`), `limit`, `fields` | Verified (docs) - Meta's example code |
| Fields requested: `id, page_id, page_name, ad_creative_bodies, ad_creative_link_titles, ad_creative_link_captions, ad_delivery_start_time, ad_delivery_stop_time, ad_snapshot_url, publisher_platforms, languages`, all in the example code's valid list; delivery times are dates | Verified (docs) |
| Paging by `paging.next`; the adapter strips `access_token` from that link and re-sends on its own host with the header | Verified (docs) for `next`; the stripping is ours, Fixtures only |
| Commercial advertisements returned only for delivery in the EU and the UK (UK: ads that ran after 1 July 2025); elsewhere political and issue ads only | Awaiting permission - NOT VERIFIED, search excerpts only. Bulgaria is in the EU: test it |
| Identity and location confirmation and an app are required ("up to a few weeks") | Awaiting permission - NOT VERIFIED, search excerpts only |
| No spend, impressions or reach for commercial advertisements | Awaiting credentials - search excerpts say spend is for political ads and reach/targeting fields are populated for EU/UK |
| `ad_type` values (`ALL` default, `POLITICAL_AND_ISSUE_ADS`, and others) | Awaiting credentials - not sent; the default is used |
| Download of images or video; snapshot pages | Unsupported, by design |
| Import with de-duplication within one answer and across runs | Fixtures only |

The page says what is imported (advertiser, body text, headline, caption, delivery
dates, platforms, languages, snapshot link) and what is not (spend, impressions,
results), and that how long an ad ran says nothing about whether it works.

## Higgsfield

**An official public HTTP API exists**, documented in Higgsfield's official Node SDK
(`@higgsfield/client` 0.2.6, published by Higgsfield's maintainers). The API reference
site could not be reached, so the adapter is built strictly to what the SDK documents,
and only for images.

| Statement | Label |
|---|---|
| Base `https://api.higgsfield.ai`; header `Authorization: Key KEY_ID:KEY_SECRET`; server side only | Verified (docs) - SDK README, `dist/v2/client.js` |
| Submit: `POST /<model endpoint>`, the input as the JSON body. Example endpoint `flux-pro/kontext/max/text-to-image` with `prompt`, `aspect_ratio`, `safety_tolerance`, `seed` | Verified (docs) - README |
| Answer `{status, request_id, status_url, cancel_url, images: [{url}], video: {url}}` | Verified (docs) - README, `dist/v2/types.d.ts` |
| Status `GET /requests/<request_id>/status`; `queued`, `in_progress`, `completed`, `failed`, `nsfw`; failed and nsfw refunded | Verified (docs) - README |
| Errors: 401 invalid credentials, 403 not enough credits, 400 bad input, 422 validation | Verified (docs) - `dist/v2/client.js` |
| Webhooks via an `hf_webhook` query parameter | Verified (docs); Unsupported here - checking is on demand |
| The model catalogue and each model's inputs | Awaiting credentials - NOT VERIFIED, could not reach docs.higgsfield.ai |
| Pricing, credits, whether the API needs its own balance or plan | Awaiting permission - search excerpts only ("own balance in US dollars"); no cost is shown |
| "Brand" and "project" features of the web app | Unsupported - not in the documented API; the project link stays a manual step |
| Video | Unsupported - only image-to-video (needs a reference image at a public URL) is documented |
| Submit, check, download, store and record | Fixtures only |

### Integrated workflow (when both variables are set)

1. On a brief (Creative studio), "Generate with Higgsfield" sends the brief's production
   prompt (and `aspect_ratio` for 1:1 and 9:16 briefs, the ratios the SDK shows) to the
   configured endpoint once. A row is written to `mkt_generation_jobs` (queued). A
   submission is never retried, so a slow answer cannot become two charges.
2. "Check status" asks once. Nothing polls in the background.
3. When Higgsfield reports `completed`, the file is downloaded on the server, without
   our credentials, accepted only as an image or video type the library accepts, stored
   in the private bucket `marketing-assets` at `<client code>/<uuid>-higgsfield.<ext>`,
   and recorded through `recordAsset` with `source: 'generated'`, provider `higgsfield`,
   the model endpoint, the request id and the prompt, linked to the brief, status
   `draft`: the same records a manual upload produces. The job points at the asset, so
   checking again stores nothing twice.
4. The person requests review from the asset page as usual. Nothing in this flow touches
   ads, delivery or experiments; a generated asset is never "testing".

### Manual workflow (always available, no configuration)

1. Open the brief in Creative studio and copy (or download) the production prompt.
2. Open the client's Higgsfield project (the link is in "Client configuration" and on
   the brief).
3. Generate in Higgsfield. Note the model and the job or generation id.
4. On the brief page, "Register the generated asset": upload the file with provider
   `higgsfield` and the job id. It is recorded as generated, linked to the brief, draft.
5. Send it for review from its page.

### Bringing existing Higgsfield creatives in

- Many at once: `/marketing/import/creatives` (creative metadata import). Columns
  include title, client, kind, format, link, concept, hook, provider (`higgsfield`) and
  external job id; de-duplicated by link or by provider and job id.
- One at a time: Creative library > Upload, provider `higgsfield`, the Higgsfield job id,
  and the brief if there is one.

## AI provider

Unchanged by this review. Off unless `MARKETING_AI_ENABLED` is exactly `true` and a key
is set. What is sent: the question and the agency's own records retrieved for it; no
patient-level data exists in these tables. A model drafts; a person creates. It does not
generate images: that is the Higgsfield integration.

## ClearAdvance CRM and landing pages

Outcomes come from the CRM through one database function, `mkt_funnel`, which returns
counts per campaign and ad. For an enquiry to be attributed to an ad, the landing page
must send the Meta ad id as `ad_id` and the Meta campaign id as `campaign_id` to
`POST /api/v1/leads`. Enquiries without them are counted for the client and shown as
unattributed. Platform leads from Meta are never mixed with these counts.

## Integration Centre

`/marketing/integrations` shows, per integration: status (Not configured / Configured,
not verified / Connected / Error), each required and optional variable as Set or Not
set, missing configuration called out, capabilities available and unavailable with the
reason, last successful and last attempted live call, error details, rate-limit status,
credential expiry (not reported), setup steps with links, "What is known, and how" (the
labels above), and the run history. Admins can test, sync, import and edit the
per-client configuration (ad account id validated as `act_<digits>`, page id as digits,
Higgsfield link as https, Meta sync on or off; audit-logged as
`integration.client_configured`). "Connected" is only ever the record of a successful
live call.

### Fixture mode (browser QA without credentials)

Needs `MARKETING_INTEGRATION_FIXTURES=true` **and** `MARKETING_FIXTURES_ACK=not-live`,
and is refused when `VERCEL_ENV=production`. `NODE_ENV` is deliberately not the guard,
because local QA runs `next start`. When on, the page shows a red banner and "Test
connection" and "Sync now" offer a "FIXTURE - not live" box and a scenario (works,
expired token, missing permission, rate limited, network error). Fixture runs are
recorded with `mode: 'fixture'`, tagged in the history, never count as connected, and
everything a fixture sync writes is named `[FIXTURE] ...` (the one ad that follows the
naming convention keeps its conventional name so it can link to a concept). Neither
variable is ever set in production.

## The worker

`GET` or `POST /api/v1/marketing/run` with `Authorization: Bearer <secret>`
(`MARKETING_RUN_SECRET`, else `CRON_SECRET`). It runs the fixed automations and, when
Meta is configured, the incremental sync for every non-archived client with an ad
account and sync switched on. It is not in `vercel.json`; scheduling it is a deployment
decision.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "API version not configured" | `MARKETING_META_API_VERSION` is unset or not `v<major>.<minor>` |
| "Authentication failed" or "Token expired" | Regenerate the system-user token; or Meta refuses the Bearer header (see above) |
| "Permission denied" on Test connection | The token lacks `ads_read`, or the system user is not assigned the ad account |
| "Rate limited" | Retried with backoff, then recorded as failed; try later |
| Platform leads empty | `MARKETING_META_LEAD_ACTION_TYPES` unset or naming a type Meta does not report |
| "Not enough credits" from Higgsfield | Top up the Higgsfield API account |
| Higgsfield 400/422 | The configured model's inputs differ from `prompt`/`aspect_ratio`; check the model in Higgsfield's docs |
| The Higgsfield file could not be saved | The `marketing-assets` bucket is missing (migration 0038) |
| Enquiries all "unattributed" | The landing page does not pass `ad_id` and `campaign_id` |

## Sources

Read on 26 November 2026, in this session.

| Source | URL | Read | Used for |
|---|---|---|---|
| Meta, facebook-nodejs-business-sdk 27.0.0 (published 2026-11-19): `src/api.js`, `src/objects/{campaign,ad-set,ad,ad-account,ad-creative,ads-insights,ads-action-stats,permission,user}.js`, `CHANGELOG.md` | https://registry.npmjs.org/facebook-nodejs-business-sdk (tarball 27.0.0); repository https://github.com/facebook/facebook-nodejs-business-sdk (README via raw.githubusercontent.com) | Yes | Version v27.0, Graph base URL, field names, status enumerations, insights levels and date presets, AdsActionStats, permissions edge |
| Meta, facebook-business 27.0.1 (Python SDK): `facebook_business/api.py`, `exceptions.py`, `adobjects/adaccount.py`, `adobjects/adsinsights.py`, `adobjects/campaign.py` | https://pypi.org/pypi/facebook-business/json (wheel 27.0.1) | Yes | Cursor paging, error object keys, insights parameters (`time_range`, `time_increment`, `level`, `date_preset`), numeric insight fields typed as strings |
| Meta (facebookresearch), Ad-Library-API-Script-Repository: `README.md`, `python/fb_ads_library_api.py`, `fb_ads_library_api_cli.py`, `fb_ads_library_api_utils.py` | https://raw.githubusercontent.com/facebookresearch/Ad-Library-API-Script-Repository/main/ | Yes | `ads_archive` endpoint, parameters, valid fields, date format, paging |
| Higgsfield, @higgsfield/client 0.2.6 (published 2026-09-17; maintainers @higgsfield.ai): `README.md`, `dist/v2/client.js`, `dist/v2/types.d.ts`, `package.json` | https://registry.npmjs.org/@higgsfield/client (tarball 0.2.6); repository git+https://github.com/higgsfield-ai/higgsfield-js | Yes | Auth header, base URL, submit, status, answer shape, statuses, error codes, webhooks |
| Higgsfield, higgsfield-client 0.2.0 (PyPI metadata only) | https://pypi.org/pypi/higgsfield-client/json | Metadata only | Confirms the official homepage cloud.higgsfield.ai and repository github.com/higgsfield-ai/higgsfield-client |
| Meta developer documentation (versions, Marketing API, Insights, rate limiting, error codes, currencies, ads_archive, archived-ad, AdsActionStats) | https://developers.facebook.com/docs/... | **No - could not reach** (DNS refused) | Search-engine excerpts only; every fact from them is marked NOT VERIFIED above |
| Meta Ad Library API page | https://www.facebook.com/ads/library/api | **No - could not reach** (proxy 403) | - |
| Higgsfield documentation and console | https://docs.higgsfield.ai, https://cloud.higgsfield.ai, https://higgsfield.ai | **No - could not reach** (proxy 403) | Search-engine excerpts only (billing, concurrency); marked NOT VERIFIED |
| GitHub web and API | https://github.com, https://api.github.com | **No - could not reach** (403) | raw.githubusercontent.com used instead |

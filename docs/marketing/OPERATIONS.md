# Marketing OS: activation and first use

Three things: connecting the four integrations, the first working session, and the
30-day feature freeze. Everything here works with no integration connected; the
integrations add automation, they are not a precondition.

## 1. Integration activation checklist

**Secrets go in one place only:** Vercel → the project → Settings → Environment
Variables (Production), followed by a redeploy. Never in a chat message, an e-mail, a
document or source control. The application never shows a secret back; the Integration
Centre (`/marketing/integrations`) shows only "Set" or "Not set".

An integration counts as **verified** only after a real "Test connection" has succeeded
against the live service. Until then every scheduled job that needs it stays idle and
says what it is waiting for. None has been verified: no credentials have ever been
supplied.

### 1.1 Meta Marketing API (read-only)

| | |
|---|---|
| Credentials | `MARKETING_META_ACCESS_TOKEN`: a **system-user** access token. `MARKETING_META_API_VERSION`: the Graph API version to call, for example `v27.0` (there is deliberately no default) |
| Where to get them | Meta Business Settings → Users → System users → add a system user for ClearAdvance → assign each client's ad account to it with a read-level role → Generate new token. The version: Meta's Graph API changelog |
| Permissions | `ads_read`. Whether that alone suffices for every call was **not verified** against Meta's documentation; Test connection reports exactly which permission is missing if not |
| Where to configure | The two variables in Vercel. Then, per client: Integration Centre → Client configuration → ad account id in the form `act_<digits>`, and "sync" on |
| How to test | Integration Centre → Meta Marketing API → **Test connection**. It only reads |
| Success looks like | Status "Connected", the account name and currency shown, no missing permission listed. Then **Sync now** for one client, 7 days, and the campaigns and ads on the Campaigns page match Ads Manager. Check that before trusting any figure |
| Optional | `MARKETING_META_LEAD_ACTION_TYPES`: which Meta action types count as the platform's own leads. Unset, platform leads read "not reported" and nothing else is affected: outcomes always come from the CRM |
| Unsupported | Anything that writes to Meta: creating, editing, publishing, pausing, budgets. Importing budgets (Meta's per-currency rule could not be verified). Token-expiry dates |

### 1.2 Meta Ad Library

| | |
|---|---|
| Credentials | `MARKETING_META_ADLIBRARY_TOKEN`: a user access token of an app with Ad Library API access. The ads token is never reused for this |
| Where to get it | facebook.com/ads/library/api: confirm identity, create or use an app, generate a token |
| Permissions | Ad Library API access for the app, after Meta's identity confirmation |
| Where to configure | The variable in Vercel |
| How to test | Integration Centre → Meta Ad Library → Test connection, then "Import from Ad Library" with a search term and one country |
| Success looks like | Records appear in Competitor intelligence marked "synced", each with its advertiser, copy and dates |
| Unsupported | Spend or performance of anyone's ads. Downloading their creatives. Scraping. Which countries return ordinary commercial ads is **not verified**: it is reported to be limited to the EU and UK, and the first import will show |
| Without it | Competitor intelligence → Save a record, or Imports → Research (CSV or XLSX) |

### 1.3 AI provider

| | |
|---|---|
| Credentials | `MARKETING_AI_ENABLED=true` and `ANTHROPIC_API_KEY`. Optional: `MARKETING_AI_MODEL` |
| Where to get it | The Anthropic Console → API keys |
| Permissions | None beyond the key. Decide first whether client marketing profiles and aggregated performance may be sent to the provider under your agreements with clinics. No patient-level data exists in the Marketing OS to send |
| Where to configure | The variables in Vercel. The model can also be chosen on the AI strategist page |
| How to test | AI strategist → ask "What should we produce next for <client>?" |
| Success looks like | The status line reads "AI on" with the provider and model; the answer is not labelled "Answered from records, without AI"; it cites record codes that open |
| Unsupported | A model approving, publishing, spending or sending anything. Every draft is created by a person pressing its button |
| Without it | The strategist answers the same questions from records, by rule |

### 1.4 Higgsfield

| | |
|---|---|
| Credentials | `HIGGSFIELD_CREDENTIALS` in the form `KEY_ID:KEY_SECRET`, and `HIGGSFIELD_IMAGE_ENDPOINT`: the model endpoint to generate images with (no default) |
| Where to get them | Higgsfield's cloud console (API keys) and its API documentation (model endpoints). API access may need a plan or balance on Higgsfield's side: not verified |
| Where to configure | The variables in Vercel. Per client: Integration Centre → Client configuration → Higgsfield project link |
| How to test | Open an approved brief → **Generate with Higgsfield** → **Check status** |
| Success looks like | A new draft creative on the brief, stored privately, with the provider, model and job id recorded. It then goes through review like any upload |
| Unsupported | Video. Cost figures. The web app's brand and project features |
| Without it | The brief page: copy or download the prompt → generate in Higgsfield → upload the result on the same page with the job id. Same records |

## 2. The first operational session

Signed in as a platform admin unless stated. Each line is a path through the menus.

| # | Do | Where |
|---|---|---|
| 1 | **Load the library** (once) | Treatment playbooks → Load / update master library. Expect 9 playbooks, 63 angles, 138 concepts, 277 hooks, 45 knowledge items, 14 prompts |
| 2 | **Add the marketing director** | Settings → Team → add by e-mail, role "Marketing director". They need a login first: create it the way clinic logins are created, with no clinic membership. They then land on `/marketing` and cannot open `/admin` or any clinic's patients |
| 3 | **Start the four clients** | Clients → Known clients to set up → Start onboarding, for SNAP Dental, Diamond Clinic, Dr Anton Petev Dental Center, ClearAdvance. Each links to its existing organisation when exactly one matches by name; none is created |
| 4 | **Confirm each client's profile** | Clients → the client → the onboarding steps, or later the Profile tab. In step 3 tick only the **verified facts** you have confirmed with the clinic. Two are new and matter: "the treating clinician holds the orthodontist specialty" and "Invisalign provider status". In step 4 tick "terms confirmed" only when they are. Dr Anton Petev's terms (€100 retainer, €25 per booked consultation, about €450 budget) are loaded as unconfirmed |
| 5 | **Assign treatment playbooks** | Onboarding step 6, or Clients → the client → Treatments → add a treatment |
| 6 | **Review held concepts** | Clients → the client → Matrix. A held concept says which fact it is waiting for. Either verify the fact on the Profile tab, or set the concept "not applicable" with a reason. Do not tick a fact to release a concept |
| 7 | **Import Meta Ads Manager exports** | Imports → Performance. Export from Ads Manager by day and by ad, with Day, Campaign name, Campaign ID, Ad name, Ad ID, Amount spent, Impressions, Link clicks (CSV or XLSX). The file is previewed first; nothing is written until you confirm; an import can be rolled back |
| 8 | **Import existing creative files** | Creative library → Add asset, one at a time, with the concept if known; or Imports → Creative metadata for a list with links. For Higgsfield files, set provider "higgsfield" and the job id |
| 9 | **Import the Meta Ad Research spreadsheet** | Imports → Research. Download the template to see the columns; your own headers are matched where they can be and can be re-mapped in the preview |
| 10 | **Reconcile history** | Reconciliation → the client. Work down the checklist: classify each imported ad (angle, concept, hook; "Suggest from names" fills in what the names imply, and nothing is saved until you tick the row), attach creatives, confirm what is actually published and delivering, and record past tests with where the knowledge comes from. Anything you do not know stays unknown |
| 11 | **Create the first weekly production plan** | My work → "Create this week's rhythm tasks". Then Coverage matrix → the client → "Produce next" for what to make, and Creative studio to brief it |
| 12 | **Review coverage across clients** | Coverage matrix → choose the treatment → the quick links per client: Testing now, Never tested, Awaiting approval, Needs more data, Promising, Produce next |

Before any copy runs for a client: the Review queue lists what no person has reviewed.
The Bulgarian copy has not been read by a native speaker and the playbooks have not had a
clinical review; the two sign-offs per playbook are recorded there, by a person.

## 3. Feature freeze: 30 days from release

During the freeze, changes are made only for:

- security defects;
- data-integrity defects;
- broken functionality;
- integration failures (expected at first live contact with Meta: field names and
  permissions were verified against Meta's SDK, not its live API);
- compliance issues;
- genuine operational blockers.

Everything else that use turns up goes into `BACKLOG.md` under "Marketing OS: found in
use", one line each with the date and who raised it, and is not built during the freeze.

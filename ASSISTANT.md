# Chat assistant (pilot)

A text-only assistant a clinic's landing page can embed. It answers a visitor's
questions about one treatment from that clinic's approved knowledge and, when
the visitor asks, turns the conversation into a consultation request in the
**same lead pipeline** the page's questionnaire uses.

Status: **built for internal testing. Not enabled anywhere. Not approved for
public use.** Unlocked by Martin on 2026-11-19 for SNAP Dental Care / Invisalign
only - see the unlock note in `CLAUDE.md` for what is still off-limits.

## The one-paragraph picture

```
 visitor's browser                      Clear Advance platform
 ────────────────                       ──────────────────────
 widget.js  ── GET  config ───────────▶ is this assistant on, and is this its page?
            ── POST session ──────────▶ open a session (daily ceiling) → signed token
            ── POST message + history ▶ claim a turn → approved knowledge → model
                                        → check the reply in code → reply + signals
            ── POST lead ─────────────▶ signals + summary → lib/leads/create.ts ──▶ leads
                                                              ▲
 questionnaire page ── POST /api/v1/leads ────────────────────┘   (unchanged)
```

Everything downstream of `lib/leads/create.ts` - idempotency, the clinic's
new-lead email, the patient's confirmation, the pipeline stages, the
`lead_created` conversion event and its delivery to Meta - is the existing
code, running once, the same for both.

## What a chat enquiry looks like in the CRM

A normal lead row, with:

| Field | Value |
|---|---|
| `source` | `chatbot` (questionnaires stay `landing_page`). Shown as a "Чат" tag in the list and "Начин на запитване: Чат асистент" on the lead. |
| `utm_*`, `campaign_id`, `ad_id`, touches | The visitor's original acquisition, as the page captured it. Using the chat does not change it. |
| `event_id` | `chat-<session id>`, derived on the server. One conversation = one lead = one conversion event. |
| `qualification` | Only what the visitor actually said, as readable labels: `patient`, `main_concern`, `motivation`, `readiness`, `timeline`, `price_interest`, `financing_interest`, `location`, `can_attend`, `preferred_contact`, plus `city` if the form asks for it. Absent means "not said", never "no". |
| `qualification.chat_summary` | One or two sentences for whoever rings. Shown in its own box on the lead and in the new-lead email. |
| `qualification.quiz_source` | `assistant_<service>_v1` (hidden, like the questionnaires'). |

There is **no score**. The questionnaires compute one in the page; the assistant
does not invent a second scale. It also never records a view on clinical
suitability - there is no field for one.

### Qualification, proposed for SNAP

The questionnaire on the reference pages asks five fixed questions. The
assistant asks none: it notes these ten things when a visitor volunteers them,
and may ask at most one follow-up at a time when it helps the answer.

| Signal | Values | Why the caller wants it |
|---|---|---|
| patient | adult / teen / parent asking for a child | who the consultation is for |
| main_concern | crowding / spacing / bite / relapse / aesthetic / general interest | the visitor's own reason, in one word |
| motivation | confidence / discretion / convenience / event / long-standing / exploring | what to talk about first |
| readiness | researching / comparing / wants consultation / ready to start | set to "wants consultation" when the form is sent |
| timeline | asap / few months / later / undecided | call priority |
| price_interest, financing_interest | yes | prepare the price and instalment conversation |
| location, can_attend | in the clinic's city / outside; yes / no | can they come in person |
| preferred_contact | phone / email | how to reach them |

These are **Martin's to confirm or change** (`lib/assistant/signals.ts`). They
are deliberately not the Kamborlieva question ids or weights.

## Safeguards, and which of them are code

| Rule | Enforced by |
|---|---|
| Public visitors get nothing unless the platform switch **and** the assistant are on | `ASSISTANT_ENABLED`, `assistants.enabled`; checked on every request |
| Only the clinic's own page may embed it | exact-match `allowed_origins`. Stops other sites, **not** scripts |
| A script cannot run up cost or flood the clinic | signed, expiring session token; per-IP limits on sessions, messages and leads; per-session message allowance; per-assistant daily session and token ceilings spent atomically in SQL (`assistant_open_session`, `assistant_claim_turn`) |
| The caller never picks the tenant | organisation is read from the session row the token names |
| Drafts never reach a visitor | public path calls `assistant_knowledge_published`, which has no way to ask for drafts |
| No invented prices | `guardReply`: any money amount not present in the supplied knowledge replaces the whole reply |
| Contact details do not go to the model | `redactContact` on every message and history turn |
| The conversation record cannot identify or outlive the visitor | `assistant_events`: contact details removed before storage (`redactContact`), deleted with the session after 30 days, readable by platform admins only (RLS), written only through `assistant_log_turn` / `assistant_log_action` |
| A page cannot write text into the record, or claim an enquiry | `POST /event` takes a name from a closed list (`lib/assistant/transcript.ts`); `lead_submitted` / `lead_failed` are written by the server |
| Model down ≠ dead end | fixed fallback reply + the enquiry form, which does not need the model |
| Operators cannot leave fake patients | preview leads are forced `is_test`, marketing consent forced off |
| One lead per conversation | server-derived `event_id` + the existing unique index |

Known limits, stated plainly:

- The price guard reads digits. A model that spelled a price out in words would
  pass it; the prompt forbids that, the code does not catch it.
- Rate limits are per server instance (as for lead ingestion). The daily
  ceilings in the database are the real bound.
- There is no bot challenge (Turnstile or similar). Add one before public launch
  if abuse appears; the session endpoint is the place.
- Streaming is not implemented. Replies arrive whole, with a typing indicator.
- Conversation is lost on page reload (nothing is persisted in the browser, by design).

## The conversation record

Since 2026-11-21 (migration `0033`), each conversation is kept for the platform
operator: what the visitor asked, what the assistant answered, and what the
visitor did - clicked a suggestion, clicked "request a consultation", opened or
closed the form, sent an enquiry, closed the chat.

- **Where to read it:** `/admin/clients/<slug>/assistant` lists the last 50
  conversations; each opens to its full record. In the local demo the same rows
  are under `conversations` at `/demo/crm`.
- **What is not in it:** phone numbers and e-mail addresses (removed before
  storage - the lead holds those), and anything typed into the enquiry form.
- **What may be in it:** whatever else the visitor chose to type, including
  something about their health. That is why the clinic's users cannot read it,
  why it is deleted after 30 days, and why the notice says it is kept.
- **Refused turns** (session expired, message allowance spent) leave no row.

## Knowledge

Two layers, one table (`assistant_knowledge`):

- **Shared clinical layer** (`organization_id` null): how the treatment works.
  Can only hold `clinical` entries - a database constraint stops a price or an
  address ever being shared between clinics.
- **Clinic layer**: who, where, how, prices, payment. Belongs to one organisation.

Every entry is `draft`, `approved` or `archived`. Packs live in
`lib/assistant/content/` so changes are reviewed; seeding copies them in as
drafts. Editing an approved entry's text and re-seeding puts it back to draft.

```bash
npm run assistant:seed -- snap-dental-care            # look only
npm run assistant:seed -- snap-dental-care --apply    # create (disabled) + seed drafts
npm run assistant:approve -- --org snap-dental-care --service invisalign \
    --by "Д-р Сашка Хаджиева" clinic-identity doctor
npm run assistant:approve -- --shared --service invisalign \
    --by "Д-р Сашка Хаджиева" what-is-invisalign wear-time
```

There is no "approve all", and approving a shared entry approves it for every
clinic using that service.

Retrieval sends the model every approved entry for the service while they fit
in ~24,000 characters (they do, several times over). Past that it keeps clinic
entries and the best word-overlap matches. No vector store.

## Trying it

**Without anything else running** (no Docker, Supabase, key or network):

```bash
npm run assistant:demo        # http://localhost:3190 and /preview
```

In-memory Postgres with the real migrations, a synthetic clinic seeded from the
real pack, the real widget and handlers. The model is replaced by an offline
stand-in that answers by keyword from the knowledge - good for testing the flow,
not representative of answer quality. The page shows what lands in `leads` and
`tracking_events` as you go.

**On a real landing page**, without changing any of its files:

```bash
npm run assistant:demo -- --page "C:\path\to\landing-page-folder"
```

For a Vercel-style project pass its `public` folder. Add `--bottom-mobile 76`
(any pixel value) if the page fixes a button or bar to the bottom of a phone
screen; on a real embed the same thing is the `data-bottom-mobile` attribute.

The folder's `index.html` is served with the widget's script tag added in the
response only. `/` is the operator preview (drafts readable, test leads),
`/visitor` is what a visitor would get (approved knowledge only), `/demo/crm`
shows what reached the lead tables.

**In the platform**, after `npx supabase start`, `npm run db:reset`, creating an
organisation and running the seed: open `/admin/clients/<slug>/assistant`. The
chat button on that page is the assistant in preview (drafts visible, test
leads only).

**With the real model**: set `OPENAI_API_KEY` and `ASSISTANT_OPENAI_MODEL` in
`.env.local`. From then on a preview sends what you type to OpenAI - invented
people only until the reviews below are done.

## Embedding on a landing page

```html
<script>
  window.ClearAdvanceAssistant = {
    getAttribution: () => ({ first_touch, last_touch, landing_page, referrer, fbp, fbc }),
    getMarketingConsent: () => /* the cookie banner's advertising answer */ false,
    onEvent: (name, detail) => { /* dataLayer push, only after consent */ },
  }
</script>
<script src="https://<platform>/assistant/widget.js" data-assistant="ca_as_…" defer></script>
```

No key is involved. Without the hooks the widget reads UTM parameters from the
URL itself and treats marketing consent as not given.

Events: `assistant_opened`, `first_message`, `suggestion_clicked`, `engaged`
(third message), `cta_shown`, `cta_clicked`, `lead_form_started`,
`lead_submitted {event_id}`, `lead_failed`, `assistant_closed_without_lead`.
They carry no names, no message text and nothing about health.

**Meta:** the platform already sends `Lead` server-side for a consented enquiry.
If the page also fires the pixel, it must pass the same id -
`fbq('track', 'Lead', {}, { eventID: detail.event_id })` - or the enquiry is
counted twice. Do not send any other assistant event to Meta.

## Before this may be switched on for real visitors

Not done, and not Claude's or the code's to decide:

1. **Clinical approval** - Dr Sashka Hadzhieva reads and approves each shared
   and clinic entry she is willing to have said in her clinic's name.
2. **Commercial approval** - Martin verifies price (the €4,000 figure is a
   draft), consultation fee, payment terms, address, and what happens after a
   request. Until then those entries stay drafts and the assistant says it has
   no confirmed information.
3. **GDPR** - a Bulgarian lawyer's view on: the lawful basis for processing
   and now STORING (30 days) chat text that may contain health data, and whether
   the clinic or Clear Advance is the controller of that record; the notice wording and whether
   acknowledging it is sufficient; a data processing agreement with OpenAI and
   the data-residency/retention settings on that account; listing OpenAI as a
   processor in the clinic's privacy notice; the 30-day session retention.
4. **A section on the assistant in the published privacy notice** the widget
   links to (`privacy_url`). The SNAP page's notice exists but does not mention
   the assistant, its 30-day conversation record or OpenAI.
5. **Brand values** - done: the SNAP pack uses the landing page's own tokens.
6. **Answer quality** - a review of real model answers in preview, in
   Bulgarian, by Martin and Dr Hadzhieva. The automated tests prove the rails,
   not the bedside manner.

## Files

```
lib/leads/create.ts               the shared lead service (questionnaire + assistant)
lib/assistant/http.ts             public handlers and their safeguards
lib/assistant/engine.ts           one turn: claim → knowledge → model → guard → record
lib/assistant/lead.ts             conversation → lead payload → shared lead service
lib/assistant/signals.ts          the closed list of things it may note
lib/assistant/knowledge.ts        loading and selecting entries
lib/assistant/prompt.ts           instructions + strict output schema
lib/assistant/provider.ts         OpenAI (server-side); scripted.ts is the offline stand-in
lib/assistant/guard.ts            redaction, price guard, fixed replies
lib/assistant/session.ts          signed session tokens
lib/assistant/seed.ts             packs → drafts; approvals
lib/assistant/content/            knowledge packs (shared Invisalign BG, SNAP)
public/assistant/widget.js        the embeddable widget
app/api/v1/assistant/*            route wrappers
app/admin/clients/[slug]/assistant  operator status + preview
supabase/migrations/0032_assistant.sql
```

# Patient education: the clinic's weekly newsletter

**Status, 22 November 2026:** built on the branch `education/newsletter`. Not merged, not deployed, migration `0036` applied to no hosted database, nothing scheduled. The provider adapter exists and is **off**: nothing is sent unless `NEWSLETTER_SENDING` is exactly `true`, which it is nowhere. Behind a per-clinic feature flag that is off for every clinic.

**Live since 22 November 2026:** migrations 0036 and 0037 are applied to production and the code is deployed. The module is on for every clinic by default (section 13); sending is off everywhere.

**Approval model changed on 31 December 2026 (section 14).** There is no named clinical reviewer, an issue is scheduled when it is handed over, and an issue nobody approved or disapproved by its send time is approved automatically. Section 14 supersedes every statement below about a clinician's review, about approval being needed before scheduling, and about delegation.

Read section 12 first: it records what was decided and added after the first write-up, and it supersedes the "no provider" statements in sections 3 and 8-10.

Specification: "ClearAdvance Weekly Dental Education — Rebuild Plan v2.1" and its master prompt, supplied by Martin on 22 November 2026. The unlock and its limits are in `CLAUDE.md`.

## 1. What it is

A clinic owns a list of subscribers and sends them one educational issue a week under its own name. Clear Advance writes the articles and keeps the library; a clinician reviews each article; the clinic adds its own introduction and sign-off, approves its copy and chooses the time.

It is a broadcast: everyone eligible that week gets that week's issue. It is not a sequence, and a person's place on the list has nothing to do with where they are in the pipeline.

The module is built so that, for any issue, a clinic owner and an assigned Clear Advance manager can answer: what is sent, when (in the clinic's time zone), from which sender, to how many people and why not to the others, in what state it is, and - afterwards - exactly what each person was sent and what became of it.

## 2. What the audit found (Phase 0)

Read on 22 November 2026, from the repository and, read-only and as counts only, from the production database.

| Area | Finding | Consequence |
|---|---|---|
| Existing follow-up module | Merged as PR 27; migrations 0034-0035 applied to production the same day. Module on for SNAP Dental Care only, sending off | Left in place and working. Nothing in it is deleted or altered by this branch |
| Live activity in it | 0 enrolments, 0 outbox actions, 0 messages, 0 consents, 0 suppressions, 0 live sequences, 0 published templates | Nothing to migrate and nothing to protect from a change of behaviour. No one has ever been written to |
| `leads.consent_marketing` | It gates advertising match data (`fbclid`, `gclid`, delivery to Meta) in `lib/leads/create.ts` and `lib/delivery/dispatch.ts`. It was never worded as, or used for, a newsletter | **It is not a newsletter permission.** 61 of 72 production leads have it ticked; none of them is a subscriber because of it. They can be brought in for review only |
| Lead statuses | `new … won, lost`, written only through `lead_status_history`, which feeds `tracking_events` | The newsletter reads no status and writes none. No new status, no tracking event |
| Roles | `owner`, `admin`, `member`, `viewer` per organisation; `profiles.is_platform_admin` reads every organisation through RLS | A platform admin is **not** given clinics' subscribers by that flag. New table `newsletter_agency_assignments`; without a row an agency user sees no subscriber, issue or delivery of that clinic |
| Mail | Resend over `fetch`; one account; `organizations.patient_email_from` for transactional mail | Newsletter sender is its own field (`newsletter_settings.sender_from`) with its own "verified" switch, so a clinic's transactional address is not silently reused for marketing |
| Scheduling | `vercel.json`: daily jobs only. `/api/v1/followups/run` exists and is not scheduled | Same for `/api/v1/newsletter/run`: exists, not scheduled. See decision D2 |
| Time zones | `lib/datetime.ts` resolves a clinic's wall clock to UTC | Reused. "Tuesday 10:00 in Sofia" is tested across both daylight-saving changes |
| Tests | `tsx --test` against the real migrations in pglite | Same harness; it gained `delete`, `lte`, `gte`, `not` |
| SNAP Dental Care's language | Organisation locale is `en`, but its assistant content (`lib/assistant/content/snap-dental-care.ts`) is Bulgarian | The organisation locale is the staff's screen language, not the patients'. An issue carries its own language and a subscriber their own. **This also puts PR 28 in question** (it turned SNAP's follow-up drafts into English because of that locale): see D7 |

## 3. Provider decision gate (Phase 5) - decided: arrangement B (see section 12)

Verified against Resend's documentation on 22 November 2026.

**A single Resend team cannot keep two clinics' lists apart through Broadcasts.**

- A contact's `unsubscribed` flag is account-wide: *"If set to true, the contact will be unsubscribed from all Broadcasts"* (API reference, create contact), and *"they will not receive emails from your account, even if they have opted in to a specific Topic"* (Resend blog, unsubscribe topics).
- Segment membership does not override it: *"Resend will not send any emails to them, even if you have added them to a Segment."*
- The unsubscribe page is one per team: *"Your unsubscribe page is used for every domain on your team."* A patient leaving clinic A would do so on a page carrying one brand for every clinic.

So a person on two clinics' lists who unsubscribes from one would stop receiving both. That breaks the module's first rule, and per the brief sending-related work stopped at this point: `lib/newsletter/provider.ts` returns no provider.

Two arrangements would hold the rule. Neither has been chosen.

| | A. One Resend team per clinic, Broadcasts | B. One team, each message through `/emails`, this application as the list |
|---|---|---|
| Isolation | By construction: separate contacts, keys, unsubscribe page | By this application: per-clinic rows, per-clinic tokens, tested here |
| Is it permitted | Yes | Resend's pricing page: *"A newsletter can be sent through the /emails API"*, provided recipients consented, there is a visible unsubscribe link, and `List-Unsubscribe` and `List-Unsubscribe-Post` are set. Its terms and acceptable-use policy were **not** read |
| Unsubscribe page | Resend's, branded per team | This application's `/n/<token>`, the clinic's own name, with "less often" beside "stop" |
| Per-recipient record | Not found in the API documentation that was read | Already kept: `newsletter_deliveries`, one row per person per issue |
| Cost and operations | A plan, a domain set-up and a key per clinic; contact-based marketing pricing per team | One plan; counts against the transactional quota |
| What changes here | Provider adapter that syncs contacts and segments; reconciliation of Resend's state with ours | Provider adapter of about forty lines; everything else is built |

Recommendation: **B**, with the terms read first and the choice made by Martin - the brief forbids substituting the transactional endpoint silently, and this is that substitution, done openly and within what Resend's own page allows. A is the fallback if the terms or deliverability advice say a newsletter must be a Broadcast.

Not verified, either way: Resend's terms of service and acceptable-use policy; whether webhook payloads for these messages identify everything needed; real deliverability from a clinic's domain.

## 4. Data model (migration `0036_newsletter.sql`)

Every clinic table has `organization_id`, RLS and its policies in the same migration; the file is re-runnable.

| Table | Holds | Who writes |
|---|---|---|
| `newsletter_settings` | Per clinic: the feature flag, sending switch, clinic pause, sender and whether it is verified, day and time, approval policy, branding | Operator: flag, sending, sender, verified. Clinic owner: the rest. A trigger enforces the split |
| `newsletter_global` | One row: the global stop | Operator |
| `newsletter_agency_assignments` | Which agency user works which clinic | Operator |
| `newsletter_subscribers` | One row per address per clinic; language, frequency, unsubscribe token | Staff; erasable by an owner |
| `newsletter_permission_events` | Append-only evidence: opt-in, documented other basis, review required, withdrawn; source, wording version, evidence | Staff insert; nobody updates or deletes |
| `newsletter_suppressions` | What stops mail to an address for this clinic, kept by hash so it survives erasure | Staff, the provider callback, the unsubscribe page. A bounce or complaint cannot be lifted from the application |
| `newsletter_subscriber_state` (view) | Where each subscriber stands and why - the only place that rule is written | - |
| `newsletter_master_issues` | The library. Platform-wide, so no `organization_id` and no clinic can read it | Operator. Editing the text is a new version |
| `newsletter_issues` | A clinic's copy: text, version, status, approval, send time (UTC) and zone, snapshot of what was sent | Made only by `newsletter_adopt_master`. Staff edit intro and sign-off; a trigger holds the state machine |
| `newsletter_recipient_decisions` | For every subscriber at the moment of sending: included or not, and why | Worker only |
| `newsletter_deliveries` | One row per person per issue, with the exact message and what became of it | Worker and provider callback only |
| `newsletter_provider_events` | Each provider callback, once | Provider callback only |
| `newsletter_audit_events` | Who did what, in codes | Everyone, append-only |

Deviations from the specification's suggested model, each on purpose: schedules are columns of the issue (one send per issue makes "unique clinic + issue" true by construction); brand settings are part of `newsletter_settings`; the live recipient estimate is computed, not stored, and only the send-time decision is a row.

## 5. Rules worth knowing before changing anything

- **Eligibility is one function**, `decide` in `lib/newsletter/domain.ts`. It has no argument for a lead's status. Order of reasons: complaint, bounce, unsubscribed, clinic's stop, "do not contact" on the patient record, invalid address, no permission, other language, paused by the subscriber, fortnightly off-week, already sent.
- **"Subscribed" needs evidence.** `addSubscriber` and `recordPermission` refuse an opt-in without it. Bringing enquiries in (`importLeadsForReview`) creates "no permission - review" and nothing else.
- **The article is the library's text.** A clinic's copy records which version it holds. A person edits only the introduction and sign-off; the database refuses a typed-over article. *(No reviewer is named: section 14.)*
- **An approval is of one version.** Any change of wording is a new version and makes the issue unchecked again. It keeps its send time. *(Section 14.)*
- **Who approves or disapproves.** A clinic owner or admin, or the platform admin assigned to that clinic. An issue nobody checked by its send time is approved automatically. *(Section 14.)*
- **Sending** (`dispatchIssue`): blockers are checked, the issue is claimed in one statement, every subscriber is decided on again and the decision written, one delivery row per person is inserted under a unique key, and the stop switches are re-read every twenty messages. Late is not sent: after six hours an unsent issue is paused for a person to reschedule.
- **Accepted is not delivered.** `accepted_at` is the provider taking the message; `delivered_at` is set only by a provider callback. No screen shows the first as the second.
- **Unsubscribe** touches one row of one clinic. The same address on another clinic's list has its own row and its own token.
- **The footer** - who sent it, why you receive it, how to stop - is added by the renderer, not by anyone's text.

## 6. Screens

Clinic, under `/o/<slug>/education`: Overview · Newsletters (and one issue) · Subscribers (and one subscriber) · Email activity (and one message; CSV) · Analytics (CSV) · Settings.
Subscriber: `/n/<token>` and the one-click endpoint `/api/v1/newsletter/unsubscribe/<token>`.
Agency: `/admin/education` (switches, readiness, cross-clinic counts) · `/admin/education/library` (articles, 52-week plan) · one article (text, review, hand to clinics).

The supplied prototype's structure was followed: six clinic sections with the same names, the "next send" card with what / when / from / to / status, recipients with reasons. Its visual style was not copied; the screens use the application's existing panels, type and single accent colour.

## 7. The existing follow-up module

Untouched in behaviour and data. It is now labelled as the earlier module ("Tasks and operational messages") on the clinic dashboard and in the console, with a note on its screens pointing to Patient education. Its sequences are all provisioned off, as before; none is live anywhere.

Not done: removing the conversion and "long-term education" sequences from what a newly enabled clinic is given (D6), and moving any of its template text into the library.

## 8. What is verified, and what is not

**Verified by automated tests** (`npm test`: 290 tests, 38 of them new, on the real migrations):

- RLS on all 12 tables; nothing granted to `anon`; evidence, audit, decisions and deliveries not editable by any signed-in user.
- A clinic cannot read or change another clinic's subscribers, issues, deliveries, audit trail or settings, including through the report and the summary function.
- An unassigned agency user sees no subscriber; assigned, sees that clinic's; cannot approve unless the clinic delegated it; cannot delegate to itself.
- An enquiry is not a subscription, whatever its status or cookie consent; a lost lead with an opt-in is eligible.
- Review before approval; owner-only approval; an edit removes approval and schedule; the article cannot be typed over.
- Send-time re-check after the estimate; decisions recorded; exact message kept; sent issue immutable.
- Two workers at once, a second run, and a retry after provider failure each produce one message per person.
- Each switch alone holds a send; paused and cancelled issues send nothing; a missed issue is not sent late; a stop mid-run takes effect within twenty messages.
- Same address on two clinics: leaving one leaves the other as it was; senders are not mixed.
- Provider callbacks: de-duplicated; delivered distinct from accepted; temporary bounce ignored; bounce and complaint stop that clinic only and survive erasure.
- Time zones across both daylight-saving changes; fortnightly rhythm; rendering, escaping and missing-field handling.
- Report figures, denominators, filters, previous period, minimum cohort, and agreement with the agency summary.

**Verified in a browser, 22 November 2026**, against a local Supabase (real Postgres, PostgREST and Auth) with every migration applied and invented people from `scripts/newsletter-demo.mts`:

- Migration 0036 applies on Supabase Postgres, and the whole flow in the demo script - library, review, hand-over, approval, scheduling, one issue sent through a stand-in provider, provider events, unsubscribe - runs through real user sessions and RLS.
- As a clinic owner: all six sections render with correct figures and no console errors. Approving a draft, scheduling it (including the "another issue holds that time" refusal), editing the introduction (HTML refused, a plain edit makes version 2), stopping a subscriber in two clicks, opening one delivery with the exact message and its provider events.
- The subscriber's page: "every other week", then "unsubscribe"; the same address on the second clinic stayed subscribed. One-click endpoint: POST works, GET is refused. Worker and webhook refuse unauthenticated calls.
- As an assigned agency manager: the console, the library, recording a review, handing an article to both clinics (the clinic's own edited introduction was kept).
- As an unassigned agency user: only the notice. As another clinic's owner: 404 on the first clinic's screens and export; own clinic in English.
- At 375 px: no sideways scrolling on any clinic screen.

Found and fixed during that walk-through: an unscheduled issue was offered a slot another issue already held; an unassigned agency user was shown zeros that looked like facts; two screens scrolled sideways on a phone.

**Not verified:**

- No real provider, so no real send, no real webhook, no real unsubscribe from a mail program.
- Production and any hosted Supabase project: migration 0036 has been applied to neither.
- Keyboard-only and screen-reader use: built with labels, headings, table headers and text beside every colour, and not checked with assistive technology. Phone layout was checked at one width (375 px) in an emulated viewport, not on a device.
- The agency screens at phone width (their tables scroll inside their panels; not looked at).
- The Bulgarian wording of the screens and of the twelve articles: first drafts. No clinician has read an article.
- Performance beyond a few thousand subscribers per clinic: the lists read up to 5,000 rows and sending is one message at a time.

## 9. Open decisions

| # | Decision | Default taken |
|---|---|---|
| D1 | ~~Provider architecture~~ **Decided 22 November 2026: one shared Resend account, each message through the send API, this application as every clinic's list** | Adapter written, off (section 12) |
| D2 | **How often the worker runs, and from where.** An issue is due at a time of day; `vercel.json` has only daily jobs | Not scheduled |
| D3 | **Legal review** of newsletter consent under Bulgarian law, of the consent wording on forms, and of whether any basis other than opt-in may be relied on | Only a recorded opt-in, or a basis a named person documented, makes anyone eligible |
| D4 | ~~Clinical reviewer(s) for the library~~ **Decided 31 December 2026: no named clinical reviewer** | Nothing gates on a review (section 14) |
| D5 | **Where the opt-in sits on the form.** Built both ways on a branch of `snap-invisalign-lp` (section 12); the choice, and the legal check it needs, are Martin's | Platform side done; landing page not merged |
| D6 | Whether newly enabled clinics should still be given the old conversion sequences | Unchanged |
| D7 | **SNAP's patient language**, and therefore whether PR 28 should be merged | The newsletter is Bulgarian for everyone; PR 28 left open |
| D8 | Click tracking: this application has no click redirect of its own; clicks would come from the provider's per-domain tracking | Off per clinic; "clicked" is hidden while off |
| D9 | Erasure: erasing a lead (`app.erase_lead`) does not erase a subscriber with the same address, since the subscription is its own relationship | An owner erases a subscriber separately |
| D10 | Retention period for delivery bodies and provider events | Kept indefinitely |

Asked for in the specification and not built: an image block and a block editor (the article is structured text); a "send test" button (there is no provider to send it); sending-cost figures; downstream appointment or treatment figures beside the newsletter numbers (deliberately absent rather than shown as correlation); bot-click filtering; topic preferences per subscriber; a clinic switching off individual topics.

## 10. SNAP Dental Care pilot checklist

Nothing below has been done. Each line needs Martin's go-ahead where it says so.

- [ ] D1 decided; provider adapter written and tested against a sandbox; Resend terms read.
- [x] Apply `0036_newsletter.sql` to a non-production database and run the screens there with invented people (done locally, 22 November 2026; see section 8).
- [ ] Apply `0036` to production. *(Martin's approval.)*
- [ ] `/admin/education`: switch the module on for SNAP; assign the manager; load the twelve drafts.
- [x] ~~A named clinician reviews the first issues.~~ Removed by Martin's decision of 31 December 2026: the clinic and Martin approve or disapprove each issue, and silence approves it at its send time (section 14).
- [ ] SNAP's sending domain: SPF, DKIM, DMARC; sender address set; marked verified only after checking.
- [ ] SNAP's owner: settings (day, time, reply address, telephone, website, address), approval policy decided in writing.
- [ ] Privacy notice and consent wording reviewed (D3); a newsletter checkbox on SNAP's form (D5).
- [ ] Bring SNAP's enquiries in for review. Record permissions only where there is evidence. Expect the list to start near empty.
- [ ] Hand SNAP its first issue; owner reads, approves, schedules.
- [ ] Worker scheduled (D2); webhook created with `NEWSLETTER_RESEND_WEBHOOK_SECRET`; `APP_BASE_URL` is the public https address.
- [ ] Internal test: staff addresses only as subscribers, one issue end to end, including unsubscribe from a real mail program and a forced bounce.
- [ ] Written go / no-go. **Only then, with explicit approval:** `NEWSLETTER_SENDING=true`, allow sending for SNAP, lift the global stop.

To stop everything at once: the global stop on `/admin/education`, or unset `NEWSLETTER_SENDING`. To remove the module from a clinic: switch it off there; its data stays.

## 12. Decisions and additions, 22 November 2026 (later the same day)

### Provider: shared Resend account, clinic-isolated here

Martin chose arrangement B. `lib/newsletter/provider.ts` now holds the adapter:

- One request per recipient to `POST https://api.resend.com/emails`, from the clinic's own verified sender, with `List-Unsubscribe: <…/api/v1/newsletter/unsubscribe/<token>>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, and an idempotency key per person per issue. Nothing else is handed over: no audience, contact, segment or topic. A test pins the exact request.
- It returns no provider unless `NEWSLETTER_SENDING` is exactly `true` and a key exists (`NEWSLETTER_RESEND_API_KEY`, else `RESEND_API_KEY`). Both conditions are false everywhere. The real call has never run.
- Resend's Acceptable Use Policy and Terms were read (22 November 2026). Neither forbids a newsletter through the send API or requires Broadcasts. They do require: recipients who "explicitly opted in"; an opt-out honoured "within 7 days" (ours is immediate); a bounce rate under 4% and a complaint rate under 0.08%, or the account "may be shut down without warning". Nothing in them addresses sending for several client businesses from one account - **not found either way**, worth one question to Resend before the pilot.
- **Consequence taken in code:** only the person's own opt-in makes a subscriber. A basis someone documented instead (`legal_basis_documented`) is kept on file and is not sent to (`needs_opt_in`).
- **Consequence to watch:** the two limits are counted for the whole account. With small lists one complaint is far over 0.08% (1 in 34 is 2.9%). The clinic's Analytics and the agency page now show both rates against the limits. A separate sending subdomain per clinic protects each clinic's domain reputation but not the account.

### The form: what the existing checkbox is, and what was built

Read from `snap-invisalign-lp` (SNAP's landing page):

- The contact step has **one checkbox, and it is required**: "I agree that my personal data be processed by … in order to be contacted about a consultation. I have read the Privacy Policy." The enquiry cannot be sent without it.
- `consent_marketing` is **not a checkbox**. It is the visitor's choice in the cookie dialog ("Marketing: Meta Pixel and related campaign measurement"). It travels with the enquiry and gates advertising identifiers and delivery to Meta.
- The page's own privacy notice gives the basis for handling an enquiry as steps at the person's request (GDPR art. 6(1)(b)), and says the tick "confirms that you have read this information and want to be contacted" - an acknowledgement, not a consent the processing rests on.

So: the cookie choice is untouched and is never read as a newsletter permission; and the required tick cannot double as the newsletter opt-in, because a newsletter must be optional and that tick is not.

**Platform (this repository), done:**

- `POST /api/v1/leads` accepts `newsletter: { consent: true, wording, wording_version, form, url }`. It is independent of `consent_marketing` in both directions, needs an e-mail address, and is ignored unless `consent` is exactly `true` and the wording, version and form are present.
- A valid request creates or updates **that clinic's** subscriber and writes a permission event with the exact wording, its version, the form, the page address and the time. Nothing is written to `leads`, no `tracking_events` row is produced, and nothing goes to an ad platform.
- It never lifts a stop: someone who unsubscribed and ticks the box again has the new request on file and stays unsubscribed until a person at the clinic lifts it.
- It can never cost an enquiry: any failure is logged without the person and the lead is saved as usual. With the clinic's module off, nothing is recorded.
- A repeat post of the same enquiry carrying the request (the thank-you step) attaches it to the existing lead.
- `GET /api/v1/config` now also returns `newsletter: { enabled, clinic_name }`, so a form shows the opt-in only for a clinic that runs a newsletter.
- Historical leads are untouched. Nothing subscribes anyone retroactively.

**Landing page (`snap-invisalign-lp`, branch `newsletter-optin`, not merged, not deployed):**

- Wording, version `bg-2026-11-22`, as Martin proposed: "А за още по-здрава усмивка? 🦷 Получавайте веднъж седмично полезни дентални съвети и интересни новини от SNAP Dental Care директно по имейл. Можете да се отпишете по всяко време." The server keeps its own copy of the sentence per version and sends that as evidence; the browser sends only "yes" and the version.
- The opt-in appears only while the platform says the clinic's newsletter is on. Until then the form is byte-for-byte as before.
- Two placements, one line of configuration apart:
  - **`form` (the branch's setting):** the contact step shows ONE checkbox - the optional, unticked newsletter box. The former required tick becomes a sentence under the button ("By sending the form you confirm you have read the Privacy Policy and want SNAP Dental Care to contact you…"). This is the single-checkbox form Martin asked for. It removes a tick the visitor used to have to make, which is consistent with the privacy notice's own stated basis - **and is a change to a consent-like control that a lawyer should confirm before it goes live.**
  - **`thanks`:** the contact step is unchanged (required tick stays) and the single optional box is offered on the thank-you screen, after the enquiry is already sent. No legal change to the existing form; a lower opt-in rate is likely because fewer people read that screen.
- A draft paragraph on the newsletter was added to `privacy.html`. It is a draft for legal review, like the rest.

### Analytics additions

- Where new subscribers came from (the clinic's form / recorded by the team) on the clinic's Analytics, in its CSV, and per clinic on the agency page.
- Bounce and complaint rates against the provider's limits, per clinic and account-wide.
- The Overview now opens with the whole answer in one sentence (what, when, to how many, from whom, and whether it will actually go).

### Verified locally, in a browser, with invented people

Local Supabase (Docker) with all 36 migrations; the platform on `localhost:3100`; the landing page on `localhost:3200` talking to it with a locally minted key.

| Journey | Result |
|---|---|
| Phone, placement `form`, box left unticked | Enquiry saved; no subscriber |
| Desktop, placement `form`, box ticked | Enquiry saved; subscriber "subscribed"; evidence = the sentence, version `bg-2026-11-22`, form `snap-invisalign-lp/contact-step`, time |
| Phone, placement `thanks`: required tick enforced, then the box on the thank-you screen | Enquiry saved once; subscriber attached to the same lead; form `snap-invisalign-lp/thank-you-step` |
| All three | `consent_marketing` false (cookies not accepted) and unaffected; 3 leads, 3 `lead_created` events, none extra; the second clinic's list unchanged |
| Platform screens afterwards | Subscriber page shows source, form, wording and version; Analytics shows "from the clinic's form"; complaint rate flagged over the limit |

Not verified: a real phone; the real Resend call; the landing page on Vercel; the form with marketing cookies accepted and a pixel configured (the local clinic has no pixel).

## 13. Live, and on by default (22 November 2026)

On Martin's instruction ("make everything live", then "active by default to all clients"):

- Migration 0036 applied to production; PR 29 merged and deployed; the twelve draft articles loaded into the production library (all "not reviewed"); Martin's own account assigned to SNAP.
- `snap-invisalign-lp` PR 1 merged and deployed: SNAP's live questionnaire shows the one optional newsletter box on the contact step. **This went live without the legal check** of dropping the required tick, of the wording and of the privacy paragraph; that check is still owed.
- Migration 0037: the module is on for every clinic (not e-commerce clients), existing and future. An operator's later "off" for one clinic is kept.

What "on by default" does and does not do:

- Every clinic's users see Patient education, and `/api/v1/config` tells each clinic's form that a newsletter exists. A form shows the box only if its own code has it: today that is SNAP's page only. The other landing pages (Kamborlieva, Anton Petev, …) are separate repositories and are unchanged.
- **Nothing is sent.** `NEWSLETTER_SENDING` is unset, the global switch is paused, every clinic's sending switch is off, no clinic has a newsletter sender address, no article is reviewed, and the worker is not scheduled.
- People who tick the box from now on are recorded as subscribers with their evidence. They will receive nothing until all of the above is done, so the list can grow before the first issue.

## 14. Approval model (Martin, 31 December 2026; migration 0041)

### What was decided

- Clear Advance writes the articles. **No named clinical reviewer** is recorded or required.
- Each clinic gets its copy and can see it. The clinic can **approve** or **disapprove** it. Human approval on Clear Advance's side is Martin himself.
- **An issue still unchecked at its send time is approved automatically** and sends as scheduled.
- The pilot is SNAP only. That is a rollout decision, not a restriction in code.

This supersedes two earlier rules: the named clinician's review as a sending gate (removed), and "nothing in code may approve an issue" (narrowly superseded by automatic approval at send time, and only that).

### How it is read and built

A clinic's approve or disapprove and Martin's are both human decisions; a disapproval by either stops that clinic's issue; silence from everyone approves it at its send time.

- **Three separate facts about an issue.** Where it is (`status`), whether a person approved exactly this version (`approved_version = version`), and whether someone said no (`status = 'disapproved'`). `checkState` in `lib/newsletter/domain.ts` names them: approved, disapproved, unchecked.
- **Scheduling before approval: a copy is given its slot when it is handed over.** `newsletter_adopt_master` gives a new copy the clinic's next free weekly slot (clinic's day and time, same clash rule) and it starts unchecked. This was chosen over "someone schedules each unchecked issue by hand" because only this makes silence mean anything: with nobody acting at all, the issue still has a time. An unchecked issue can also be rescheduled. "Scheduled" is shown with its check state on every screen: *scheduled · unchecked, will be approved automatically at send time* or *scheduled · approved by a person*.
- **Approve.** The clinic's owner or admin (`approval_kind = 'clinic'`) or the platform admin assigned to that clinic (`'martin'`), of exactly the version on screen. Who, when, which version and which kind are written by the database, not by the caller. `'delegated'` is still readable on old rows and no longer written; the `approval_policy` setting is no longer consulted.
- **Disapprove.** The same people, with an optional reason. The issue loses its send time and is never claimed. It returns only by "take up again", which puts it back unchecked on the next free slot. It touches that clinic's row only. The agency console lists disapprovals across clinics (`newsletter_agency_disapprovals`: clinic, article number and title, when, by whom, the reason) and counts check states per clinic (`newsletter_agency_checks`); the issue itself still needs an assignment to open.
- **Automatic approval.** Done by `claim_newsletter_issue`, in the same statement that claims the issue for sending, so it happens at most once under two workers, a retry or a restart. It sets `approval_kind = 'auto'`, `approved_at` = the send moment, `approved_version` = the current version, `approved_by` null, and writes `issue.auto_approved` to the audit trail in the same transaction.
- **Edits.** Any change of wording - the clinic's intro or sign-off, or a new library version handed over - makes the issue unchecked again and keeps its slot. It does not undo a disapproval.

### The held-issue rule

**Silence approves the scheduled moment, not a later one.** If an unchecked issue cannot go when it is due, it is paused and waits for a person; it does not go out by itself when the gate lifts.

| At its send time the issue is | A gate is closed (env flag, global stop, clinic sending, sender, provider) | Everything is open |
|---|---|---|
| Unchecked | Paused at once (`issue.missed`, reason `gate_closed`). Not approved | Approved automatically and sent - unless the worker first saw it more than 30 minutes late (`AUTO_APPROVE_WINDOW_MS`), then paused (`late`) |
| Approved by a person | Held; sent if the gate opens within 6 hours, else paused (unchanged from before) | Sent |
| Disapproved, paused or cancelled | Not sent, not approved | Not sent, not approved |

The 30-minute window exists because the worker runs every few minutes, not at the exact second. It is enforced twice: in `dispatchIssue` and inside the claim function itself.

### What did not change

Opt-in only; clinic-owned lists; one recipient per Resend request; no Broadcasts; accepted is not delivered; RLS (an agency user reads a clinic's issues only when assigned; no policy was widened). Every sending gate other than the review and the prior-approval requirement is enforced exactly as before, and before the claim.

### State at the time of this change

Migration 0041 is a file. **It has not been applied to production.** Sending remains off everywhere: `NEWSLETTER_SENDING` is untouched, the global stop is untouched, no clinic's sending switch was touched, and no sender was marked verified by this change.

One consequence to be aware of before switching anything on: once sending is on for a clinic, every article handed to it will go out on its slot unless someone disapproves it. Handing over is now the act that leads to a send.

Not verified: the changed screens have not been opened in a browser (the previous versions were; see section 8 and 12). Migration 0041 has run in the test database only, not on Supabase Postgres.

## 11. Files

```
supabase/migrations/0036_newsletter.sql
lib/newsletter/domain.ts        rules: eligibility, blockers, time, metrics
lib/newsletter/render.ts        issue -> e-mail, tags, footer
lib/newsletter/content.ts       twelve draft articles, 52-week outline
lib/newsletter/service.ts       subscribers, permissions, library, issues
lib/newsletter/dispatch.ts      estimate, send-time check, provider events, unsubscribe
lib/newsletter/analytics.ts     a clinic's report; CSV
lib/newsletter/provider.ts      the provider interface - and no provider
lib/newsletter/access.ts        who is looking, for the screens
components/newsletter/ui.tsx
app/o/[org]/education/**        clinic screens, actions, two CSV routes
app/admin/education/**          agency screens and actions
app/n/[token]/**                the subscriber's own page
app/api/v1/newsletter/{run,resend,unsubscribe/[token]}/route.ts
tests/newsletter.test.mts, tests/newsletter-analytics.test.mts
scripts/newsletter-demo.mts     invented clinic for a LOCAL database; refuses any other
```

# Dr Kamborlieva: revenue delivery audit and Zubite integration direction

Date: 8 September 2026. Status: local behavior and production database evidence verified; full click-to-Meta proof incomplete. This is not a deployable Zubite API contract.

## Live follow-up — 8 September, approximately 12:02 UTC

Read-only inspection through the authenticated Chrome Supabase dashboard confirmed:

- Kamborlieva is configured for EUR and enabled direct meta_capi delivery, test_mode=false, dataset 4460770330803306, with a stored token and no test-event code.
- Two leads and two sales exist. The EUR 2,000 sale dated 6 September is recorded as delivered on 6 September at 08:19:31.989 UTC, after one attempt. Event ID: 7a8a7406-c24e-43d2-b469-662268ebe6dd.
- The EUR 1,900 sale is failed after five attempts with HTTP 400 / Meta code 100. Its occurrence time is 17 September 11:46 UTC, in the future at inspection. This is a likely validation cause, but the stored generic error does not establish the exact rejected field. Do not guess or rewrite its true sale date.
- Both sale-linked leads have marketing consent, email and phone, but neither has fbp, fbc or fbclid. Therefore these records do not prove click-identifier delivery. Current identifier absence also cannot reconstruct the exact historical transmitted payload.
- The delivery cron job and signing secret exist. The last 30 minutes show 30 HTTP 200 responses; the three latest response summaries report considered=0, delivered=0, failed=0, at one-minute intervals. Scheduled dispatch is responding, but this does not prove an outage/retry recovery scenario.
- Chrome Meta Events Manager could not display the configured dataset in the current account context. The accessible agency portfolio listed other datasets; no independent Meta UI receipt or match-quality evidence for Kamborlieva was obtained. The production database delivery record is the available live receipt evidence.

Conclusion: the live revenue pipeline has a recorded success, but it is not an all-green WeTracked-style click-to-outcome verification. Resolve the invalid future-dated fact through a truthful correction process and verify a consented genuine ad-click enquiry retains fbc/fbp through to an eligible outcome. Do not create a fake live sale to demonstrate this. Earlier access limitations below describe the initial audit, before Chrome became available.

## Verified behavior

### PageView diagnostics follow-up — 8 September 2026

Meta Actions explicitly reports PageView browser/server events are not deduplicated because event_id is missing, detected 8 September. Review solution requests an event_id in the server payload. Local landing-page lib/tracking.ts confirms browser PageView calls fbq('track', 'PageView') without eventID; Lead uses a shared eventID. The inspected Clear Advance lead event engine does not emit PageView, so the separate server PageView sender must be identified before implementing a shared per-view identity or removing redundant delivery. A new independent ID on each sender would not solve this.

The same Actions page also gives a stronger warning than the category dialog: kamborlieva-lp.vercel.app website data will be blocked in 30 days for possible association with medical conditions, health statuses or provider/patient relationships. Region scope and exact effective date were not displayed in this view. This supersedes any implication that the only concern is custom-parameter restriction. No settings changed, no warning dismissed and no review submitted.

### Independent Meta UI verification — 8 September 2026

The user opened the correct Chrome account context. Events Manager now confirms dataset Konstantina Kamborlieva, ID 4460770330803306: one active Purchase received via Conversions API, last received two days ago, with value and currency listed as parameters. It also shows two Lead events and one Schedule event via CAPI. This corroborates the production delivery record, but the UI did not expose the exact Purchase amount/event ID for a one-to-one receipt comparison. Purchase match quality had no score; sampled activities (last 24 hours) contained no event rows. The 6.1/10 shown on the overview belongs to PageView, not Purchase.

The dataset's category details explicitly state that core setup already applies under Health and wellness – other. An upcoming category update adds Health & wellness provider; the dialog says replacement restrictions start “in 30 days” and may block certain standard events in addition to core setup. No exact calendar date or named blocked event list was shown. The overview says core setup restricts custom parameters and URL content after the domain. Receipt alone must not be presented as proof of unrestricted revenue optimization or healthcare-data eligibility. No review was requested and no settings were changed.

Evidence page: https://eventsmanager.facebook.com/events_manager2/list/dataset/4460770330803306/overview?business_id=1871842057094397&global_scope_id=1871842057094397&act=1427308582653753

- The current console uses Won (Спечелен), not a distinct Patient started status.
- Changing status to Won alone emits no sale event.
- Recording a sale inserts a sales row with amount in minor units, organization currency and the entered occurrence time. The database advances the lead to Won and creates an immutable sale tracking event plus delivery record.
- The server action attempts immediate delivery of that sale after responding. Scheduled dispatch handles pending work and retries.
- Direct Meta delivery maps sale to Purchase, sends value in major units and currency, and requires a positive events_received receipt before marking delivered.
- Matching includes available normalized and hashed email, phone, first/last name, plus literal fbp/fbc. Marketing consent is checked again before sending. Patient notes are not included in the direct Meta payload.
- The Purchase event ID remains stable on delivery retry. However, submitting the same sale twice creates two sales and two event IDs: business-operation idempotency must be added for external CRM synchronization.
- Booked/attended/status actions depend on scheduled delivery; they do not use the sale action's immediate dispatch hook.

Evidence: app/o/[org]/leads/actions.ts; lib/delivery/payload.ts; lib/delivery/meta.ts; lib/delivery/dispatch.ts; migrations 0006_sales.sql and 0007_tracking_events.sql.

Verification completed: 68 automated tests passed; TypeScript check passed; 37 local delivery integration checks passed. The integration checks use throwaway local tenants and mock Meta/container receivers, including value/currency, consent, tenant isolation, retry scheduling, overlapping-worker claims and lead ingestion. They do not prove live Meta receipt or campaign optimization.

## Production checks still required

Production deployment identified as https://clear-advance-platform.vercel.app. Its console requires sign-in in the available browser. Vercel production environment retrieval succeeds but service-role, encryption and dispatch credentials are protected and unavailable for direct inspection. The ordinary local environment points to 127.0.0.1; its seed records must not be described as production evidence.

Once signed in, verify the Kamborlieva destination is enabled, routes to the intended Meta dataset, and uses the intended live/test mode. Inspect sale-to-event-to-delivery records and failures. Confirm the deployed version includes immediate sale dispatch. Verify actual scheduled request success and recovery, not merely cron job existence. Confirm a corresponding receipt in Meta Events Manager without creating a fake live patient purchase. If no suitable existing evidence exists, use an isolated synthetic Test Events setup without rerouting real clinic traffic.

Review the dataset's applicable health-data restrictions before approving treatment-linked signals. A generic event name or hashed identifier does not by itself make a treatment outcome appropriate to share. Meta's health-information guidance is at https://www.facebook.com/business/help/361948878201809; its content required login during this audit. No account-specific policy eligibility was verified.

## Recommended Zubite architecture

Connect the clinic's Zubite profile to its Clear Advance organization once. Reception works in Zubite; Clear Advance owns attribution, source-to-lead links, advertising eligibility and delivery. Zubite does not receive Meta credentials or call Meta directly.

For our landing pages, retain the existing early capture in Clear Advance and automatically create/link the lead in Zubite. Store the returned Clear Advance lead ID in the Zubite link record. Use a durable outbox so a Zubite outage does not lose the original enquiry.

For a lead created directly in Zubite, create an outbound event in the same transaction as the lead. Deliver it immediately to Clear Advance, persist the returned lead ID, retry until acknowledged and reconcile missing records. This is near-real-time synchronization; network outages prevent a literal same-instant guarantee. Preserve source occurrence time and source identity. Leads from our landing pages must reuse their existing link, not create another Clear Advance lead.

Forward subsequent permitted workflow and revenue facts with immutable source operation IDs. Keep treatment-started as a distinct internal fact from a sale/payment: status alone must not invent revenue. Define whether a revenue entry means contracted amount, invoiced amount or collected payment before mapping it. Do not transmit medical notes, diagnoses or procedure details to advertising systems.

## Required implementation contract before copy/paste handoff

The existing POST /api/v1/leads is available for lead creation and returns lead_id. No Zubite-specific outcome endpoint or clinic-profile mapping has been verified or implemented. Do not invent a working endpoint in the handoff.

The final implementation brief must specify and test:

1. Server-authenticated clinic-to-organization mapping; no trust in a caller-selected tenant; per-connection permissions, revocation and isolated credentials.
2. Lead-created/linked events, original attribution and consent provenance, Clear Advance/Zubite source IDs, and handling of direct enquiries with no ad identifiers. Never manufacture click identity.
3. Idempotent status and revenue ingestion with source event ID, source lead ID, original occurrence time, schema version, currency and integer minor amount where applicable.
4. Durable outboxes and acknowledgements on both required directions; retry/backoff; out-of-order dependencies; loop suppression and reconciliation. Phone/email alone must not silently merge separate enquiries or family members.
5. Domain writes to lead history, appointments and sales; database triggers remain the only authors of tracking_events.
6. Separate correction/refund facts: do not resend a corrected cumulative amount as an additional purchase or assume Meta retracts prior events.
7. Consent withdrawal and retention propagation; internal clinical records remain separate from advertising payloads and policy eligibility.
8. Automated tests for both lead-entry routes, duplicate submissions, repeat revenue events, delayed messages, recovery, consent withdrawal and cross-clinic rejection.
9. Explicit production receipt proof and a rollback that retains the current console workflow until the Zubite integration is verified.

The local Zubite.bg directory contains no application source or configured remote, so its actual data model and extension points remain unverified. Finalize the exact copy/paste implementation file after the production delivery check and access to the real Zubite source/API contract.

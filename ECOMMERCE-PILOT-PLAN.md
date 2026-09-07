# Iliana ecommerce pilot and shared Shopify foundation

Planning date: 7 September 2026. This is an implementation plan, not evidence of a deployed change. Findings refer to the inspected local platform and Iliana repositories; live configuration and delivery still require verification.

## Objective and limits

Use Iliana's custom Vercel frontend / Render backend as the first pilot: connect consented visits to orders, reliably report eligible outcomes, and determine whether this improves data coverage and business performance. Reuse the engine for Shopify through a separate source adapter.

Reported baseline: €70/week Meta spend and 1–2 orders/day, approximately 7–14 orders/week. That implies €5–€10 ad spend per order placed, assuming the figures cover the same period. It is neither confirmed customer acquisition cost nor Meta-attributed cost per purchase. Paid/delivered volume, revenue, margin, payment mix, refusals and returns are not yet verified.

Do not promise a ROAS uplift. Better reporting can raise attributed revenue without generating another sale. An already reliable native CAPI installation may gain little from a replacement.

## Where we are

| Capability | Current source evidence | Required work |
|---|---|---|
| Merchant outcome ingestion | Clear Advance has signed Stripe and direct commerce endpoints, immutable orders and tenant isolation | Use direct ingestion for Iliana's card, COD and bank flows; verify deployed wiring |
| Meta delivery | Clear Advance has retries, delivery diagnostics and replay | Prove scheduled dispatch, failed delivery recovery and actual Meta acceptance |
| Existing Iliana tracking | Browser funnel events; backend Purchase; order-level fbp/fbc; signed Clear Advance connector | Preserve useful existing signals and fix the connector before extending it |
| Click identifier persistence | Direct adapter accepts fbp/fbc; commerce SQL whitelist rejects these keys | Align adapter and database validation, with ingestion-to-dispatch coverage |
| Event identity | Direct input accepts event_id but SQL uses provider_order_id for Meta | Separate webhook receipt identity from canonical conversion identity; preserve Iliana's existing order-based Purchase ID |
| Reliable source forwarding | Iliana claims clear_advance_reported_at before sending, without releasing it on failure; forwarding is coupled to the legacy Meta path | Independent durable source outbox and acknowledgement-based completion |
| Visitor-to-order linking | No shared visitor/session/cart collector in Clear Advance | Consent-aware collector plus deterministic checkout/order links |
| Economic outcome truth | Iliana defaults COD Purchase to shipped; courier lifecycle includes delivered/returned | Track placed, shipped, delivered, collected/paid and returned distinctly |
| Shopify | No native connector | Add after the custom-store pilot through the same event contract |

Relevant platform files: lib/commerce/direct.ts, lib/commerce/receive.ts, lib/delivery/dispatch.ts, lib/delivery/meta.ts and migrations 0016, 0017, 0022, 0023. Iliana files: backend/clear_advance.py, backend/meta_capi.py, backend/tradefy_integration.py, frontend/src/lib/consent.js, frontend/src/lib/meta.js and frontend/src/pages/LandingPage.jsx.

Existing ECOMMERCE.md contains claims that must be corrected during implementation: dispatch is not proof of COD revenue; sharing an event ID does not justify indefinite dual-sender operation without checking Meta deduplication; attribution cannot be reduced to fbc alone. This pilot uses shadow collection and a controlled sender cutover instead.

## Phase 1 — establish truth and repair delivery

1. Confirm deployed versions, Iliana's pixel/dataset, active Purchase senders, consent behavior, payment methods, shipping integration, dispatch scheduler and source-to-console configuration. Inspect configuration presence without exposing secrets.
2. Reconcile the previous 28 days where records exist: order IDs, created/paid/shipped/delivered/returned timestamps, actual revenue, refunds and Meta spend. Explicitly label missing historical data. Verify whether delivered means accepted and whether COD collection/settlement is separately available.
3. Add an independent durable outbox in Iliana's backend. Persist the order transition and pending outbound event atomically; retry timeouts and failures; acknowledge only after successful ingestion. Preserve original outcome time and conversion ID across retries. Restarting Render or disabling the legacy Meta sender must not suppress Clear Advance reporting.
4. Fix the commerce identifier whitelist and define conversion identity separately from receipt identity. Test real-format fbp/fbc through database storage and dispatch. Keep canonical Purchase ID compatible with Iliana's existing sender; scope source keys by tenant and connection.
5. Preserve purchase value, currency, quantity and product IDs. Current Iliana Meta payload includes product contents; moving delivery must not silently discard them. Document the existing IP/user-agent matching difference: do not introduce raw storage into Clear Advance merely to claim parity.
6. Replace the courier adapter's unknown-status fallback to shipped with an unresolved status requiring review. Preserve source timestamps; do not invent a payment timestamp from receipt time.
7. Apply one explicit consent policy across paths. Hashing does not make an identifier anonymous or replace consent. Keep permitted business order records separate from advertising eligibility; no marketing identifiers or ad delivery when the required permission is absent. Record any policy change as a baseline discontinuity.

Acceptance: authenticated source-to-tenant routing; rejected invalid/replayed signatures outside the allowed window; stable IDs and no duplicate conversion after retries; successful recovery after an outage/restart; refusal and unknown courier states cannot fabricate paid revenue; verified scheduler execution and queue recovery. Use synthetic end-to-end tests, then reconcile real eligible orders. Existing unit tests alone do not establish live delivery.

## Phase 2 — add the useful WeTracked-style layer

Capture after marketing consent: first-party visitor ID, session ID, observed ad click identifiers, fbp/fbc, sanitized landing/referrer and UTMs, and observation timestamps. Follow consent withdrawal and existing retention rules. Construct fbc only from a real observed fbclid with the corresponding timestamp; never invent missing clicks.

Create a stable checkout correlation token and persist it with the backend order. Link visitor → session → checkout → order using these explicit keys. Iliana does not need an artificial cart system solely to mimic Shopify. Keep first and subsequent touches timestamped; a recorded touch is not proof that an ad caused a purchase.

Use a same-origin collection route where practical, forwarding into the shared ingestion service. Public browser identifiers cannot authorize purchases or choose a tenant/pixel. Keep browser observations separate from signed merchant outcomes; add payload limits, rate limits and domain checks as abuse controls.

Use tenant-scoped visitor/session/source-link/outcome records with schema versions. Collect only the identifiers needed; keep raw customer contact details out of anonymous collection. Do not add fingerprinting or probabilistic cross-device identity claims.

Acceptance: consenting click → checkout → source-confirmed outcome links correctly; cross-domain navigation and repeat visits are tested; refusal/withdrawal behave correctly; two tenants cannot share identities; no browser request can forge a paid order. Compare identifier coverage against the existing sender before claiming improvement.

## Phase 3 — shadow trial, then one sender

Run 3–7 days of real shadow ingestion, inspecting every order at this volume. Shadow records must be explicitly excluded from live Meta delivery, including future replays. Keep the current sender active. Use isolated synthetic transactions in Meta Test Events for delivery checks; shadow traffic is not a live A/B experiment.

For every eligible order compare source ledger, old candidate payload and new candidate payload: matching IDs, amount/currency, actual milestone/time, consent, matching fields, delivery disposition and missing records. Explain every discrepancy. Proposed release gates:

- All synthetic security, consent, deduplication and restart tests pass.
- Every eligible real source outcome is accounted for; no unresolved missing outcome after 24 hours.
- No duplicate Purchase, altered amount/currency, cross-tenant link or ineligible ad send.
- Healthy-path delivery aims for under 60 seconds at the 95th percentile; low sample size must be disclosed. Demonstrate outage recovery under the configured retry schedule.
- Confirm receipt in Meta and inspect diagnostics. API acceptance does not prove attribution or optimization value.

Cut over future Purchases to Clear Advance only after these gates pass. Keep browser funnel events unchanged. Record the boundary and canonical IDs. Stop the legacy Purchase sender while leaving its source outbox independent. Rollback switches future delivery ownership; it must not resend accepted historical events or release shadow history into production.

Track COD economic outcomes from the start, but do not silently switch optimization from shipped to delivered/paid during the same tracking comparison. Label shipped events honestly. A later, separately logged change can select a verified paid/collected or accepted-delivery signal based on available evidence and latency. Returns/refunds update internal net results; they do not automatically retract a Meta Purchase.

## Phase 4 — assess improvement at €70/week

First prove technical improvement: source completeness, eligible identifier coverage, deterministic checkout links, duplicates, latency and recovery. These can be assessed even at low order volume. Meta event match quality is a diagnostic, not a business result.

Then observe at least four weeks after cutover at the existing budget: approximately €280 and 28–56 placed orders if the current rate continues. This is a planning range, not a forecast or statistically powered test. Extend observation if outcomes remain inconclusive; do not increase spend simply to purchase certainty or split this budget across multiple experimental cells.

Keep offers, prices, targeting, budget and creative reasonably stable; log unavoidable changes. Use a manual weekly Meta Ads Manager export and a backend outcome ledger. This does not require building the deferred ROAS dashboard or spend-ingestion product.

Compare cohorts after a consistent delivery/return maturation period:

- Meta-reported purchases and attributed ROAS, with the same attribution settings.
- Placed, accepted/delivered, paid and retained order counts separately.
- Ad spend divided by retained orders, explicitly labelled store-wide if acquisition source is uncertain.
- Net retained revenue divided by ad spend as a blended revenue-to-ad-spend ratio, not causal Meta ROAS.
- Contribution after product, fulfillment, payment, refusal/return and advertising costs where cost data exists.

A before/after comparison is descriptive and can be confounded by seasonality or ad changes. At 7–14 orders/week, a small uplift may remain impossible to distinguish from normal variation. Report “better tracking, business impact inconclusive” when that is what evidence supports. A rise in attributed ROAS alone is not a success criterion.

## Phase 5 — Shopify adapter on the same engine

After Iliana's source-to-order and delivery contract is proven, build and test a Shopify development-store adapter:

1. Installation and authenticated shop-to-tenant mapping, minimum required access and safe secret storage.
2. Supported Web Pixels API and consent handling for browser observations. Verify available cart/checkout identifiers in the sandbox; do not assume unrestricted browser access.
3. Verified backend order-paid webhooks as purchase truth, with receipt deduplication and durable processing. Browser checkout_completed alone is not payment confirmation.
4. Deterministic cart/checkout/order linking using supported fields verified in the development store; preserve currency, products and quantities.
5. Refund/cancellation reconciliation, uninstall handling and applicable privacy webhooks/data deletion. Test native checkout and any additional checkout type separately.
6. Reconcile against Shopify orders, and coordinate a single Purchase sender when a native Meta integration already exists. Do not replace a reliable native integration without evidence of a gap.

The shared engine handles identity links, outcome eligibility, consent, delivery and diagnostics. Custom/Shopify adapters handle source authentication and source-specific lifecycle semantics. Public app distribution and its requirements are a separate milestone; they do not block Iliana's pilot.

## Implementation sequence and open operational facts

Deliver repairs and a working shadow pipeline first, then collector linking, verified cutover, and the four-week observation. Shopify follows without delaying Iliana. No fingerprinting, additional ad platforms, broad attribution UI or automated budget changes in this pilot.

Before live cutover verify access to deployed environments/Meta diagnostics, actual payment mix, bank payment confirmation, courier status trustworthiness, recording of refusals/returns, consent configuration, average order value and margin. Missing economic facts block profitability claims, not implementation of shadow diagnostics.

## Primary references

- WeTracked checkout documentation: https://help.wetracked.io/en/article/differences-of-checkout-type-y6xzuk/ — backend paid-order signals and checkout/cart linking; not proof of a particular proprietary identity algorithm.
- Shopify Web Pixels API: https://shopify.dev/docs/api/web-pixels-api — supported sandboxed browser integration.
- Shopify webhook verification: https://shopify.dev/docs/apps/build/webhooks/verify-deliveries — authenticated backend event intake.
- Shopify native Meta data sharing: https://help.shopify.com/en/manual/promoting-marketing/analyze-marketing/meta-data-sharing — existing native integration baseline.
- Meta CAPI diagnostics guidance: https://www.facebookblueprint.com/student/page/566594-optimize-meta-conversions-api — coverage, matching, deduplication and freshness.
- Meta conversion-lift education: https://www.facebookblueprint.com/student/path/253065-conversion-lift-marketing-measurement — distinguish measurement from incremental business impact.

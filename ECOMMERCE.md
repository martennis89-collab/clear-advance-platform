# Onboarding a shop

Written against Iliana Stoykova's bookshop, which is the first one, but the
contract is not specific to it.

## What was found there

The shop already reports `Purchase` to Meta itself, from `backend/meta_capi.py`,
and it does it well: server-side only, never from the browser, gated on a paid
status transition, with identifiers hashed and `fbp`/`fbc` forwarded. Its
deduplication key is the order id.

It also handles **three** payment methods — `payment_method: "Card" | "COD" |
"Bank"` — and sends `Purchase` for all of them, with configurable timing for
cash on delivery (`shipped` by default, or `created`).

That last point is the one that matters, and it changed the plan.

## Why the Stripe connector alone would have been wrong

Clear Advance's commerce ingestion was Stripe webhooks only. Connecting it to
this shop would have captured card orders and silently missed every cash-on-
delivery and bank-transfer sale.

For a Bulgarian bookshop that is not a rounding error. Meta would have been told
that card buyers convert and everyone else does not, and it would have bid
accordingly — spending the budget on the payment method rather than on the
customer. **Reporting a biased subset of conversions is worse than reporting
none**, because none leaves the algorithm honest about its own ignorance.

So there is now a `direct` connector: the shop's own backend reports the order,
whatever the payment method, because it is the only thing that knows an order is
genuinely paid.

## The double-counting trap, and why it is now closed

The conversion event's `event_id` used to be `commerce_<our internal uuid>`,
which means nothing outside this database. The shop keys on its order id. Two
different ids for one sale, so Meta could not tell they were the same event and
would have counted the revenue **twice**.

`event_id` is now the shop's own order id. The practical consequence is worth
stating plainly: **both systems may send during a migration and Meta will still
record one sale.** There is no flag day, and no window where the numbers are
wrong.

## The contract

`POST /api/v1/commerce/<connection-id>`

Header `x-ca-signature: t=<unix seconds>,v1=<hex>` — HMAC-SHA256 of
`` `${t}.${body}` `` using the connection's signing secret. Same scheme as
Stripe's, so a backend that already verifies one has nothing new to learn. The
timestamp is inside the signed string and must be within five minutes, so a
captured request cannot be replayed later.

```json
{
  "order_id": "ORD-2026-0042",
  "event_id": "ORD-2026-0042",
  "amount_minor": 2990,
  "currency": "BGN",
  "occurred_at": "2026-09-06T11:20:00.000Z",
  "consent_marketing": true,
  "livemode": true,
  "user_data": {
    "em": "<sha256>", "ph": "<sha256>", "fn": "<sha256>",
    "fbp": "fb.1…", "fbc": "fb.1…"
  }
}
```

- **Identifiers must arrive already SHA-256 hashed.** A raw email is refused with
  `unhashed_em`, not hashed on the shop's behalf. This is deliberate: raw
  customer email and phone never cross the wire into this platform, so their
  absence here is provable by inspection rather than promised in a policy. The
  shop's existing hashing already satisfies this.
- `fbp` and `fbc` are **not** hashed — Meta matches them literally.
- `amount_minor` is an integer in minor units: 2990 is 29.90 BGN.
- `occurred_at` is when the sale happened. **For Iliana's shop a cash-on-delivery
  sale counts at dispatch**, which is what her `COD_PURCHASE_ON` already defaults
  to, so nothing changes on her side. See the note below on what that costs.
- `order_id` becomes the Meta deduplication key. Send the same value the shop
  sends in its own `Purchase`.
- `livemode` must match the connection, or the order is refused rather than
  quietly counted. A rehearsal cannot become a real conversion.
- Consent is required twice: the buyer's `consent_marketing`, and a recorded
  confirmation on the connection that the shop actually shows a consent notice.
  Without both, the order is still recorded but no identifiers are kept and
  nothing is sent.

Duplicates are safe. The same `order_id` twice returns `deduplicated: true` and
creates one order, provided the amount and currency match; if they differ it is
refused as `identity_conflict` rather than overwriting a financial record.

## Counting cash on delivery at dispatch

Dispatch is the right choice and it is what her shop already does. A COD order
is not revenue until someone actually takes delivery, and Bulgarian COD refusal
rates are not a rounding error — counting at order creation would report sales
that never happen, and Meta would bid on them.

It has one cost worth knowing about, because it is invisible when it bites.

Meta attributes a conversion by reading the click timestamp encoded in `fbc`,
and its default click window is seven days. Reporting at dispatch moves the
event later without moving the click, so **an order that ships more than seven
days after the ad click is reported correctly and still credited to nobody.**
The sale appears in Meta as an unattributed conversion, and the campaign that
actually produced it looks worse than it was.

Her code already does the part that makes this work at all: `fbp`, `fbc` and
`marketing_consent` are captured at order creation and stored on the order, so
they are still there at dispatch. The exposure is purely the gap between click
and dispatch. Worth watching the dispatch lag on anything that goes out of
stock; a book that ships in ten days is a sale we report and Meta discards.

Our own seven-day guard is measured from `occurred_at`, so prompt reporting at
dispatch is comfortably inside it. A report that arrives late — a retry after an
outage, or a backfill — is quarantined as `expired_event` rather than sent, and
appears in the console as **Needs review** rather than disappearing.

## Migrating a shop that already reports Purchase

1. Create the client in the console with **client type: ecommerce**, its own
   currency, locale and phone country.
2. Set the Meta destination — pixel id and CAPI token, in test mode to begin.
3. Create a `direct` commerce connection and take its id and signing secret.
4. Point the shop's backend at the contract above **in addition to** its existing
   Meta call. Because both key on the order id, Meta counts one sale, so this
   overlap is safe and can run as long as you like.
5. Compare: the console's Tracking health against Meta's Events Manager. When
   they agree, take test mode off.
6. Only then remove the shop's own `Purchase` call, if you want one system to
   own it. Nothing breaks if you never do — but leaving it means Google Ads and
   GA4 later need wiring twice.

## What we add to an order, and what we do not

Worth being exact, because "enrich" is the wrong word for what happens to a
commerce order.

For a **lead**, the platform genuinely enriches: click identity is captured when
the form is submitted, stored, and still there weeks later when the appointment
is attended, so an offline event carries the attribution of a click nobody has a
browser record of any more.

For an **order**, there is no such history to join to. The buyer did not fill in
a form weeks earlier; they bought. So we relay rather than enrich:

```
user_data:   exactly the match_data the shop sent
attribution: { landing_page: <the connection's store URL> }
value:       amount_minor / 10^exponent, in the order's own currency
event_id:    the shop's own order id
```

Everything Meta matches on therefore comes from the shop. If the shop does not
capture `fbp` and `fbc` at checkout and send them, the sale reaches Meta with
hashed contact details only, and match quality is whatever that yields. That is
the single biggest lever on attribution quality for an ecommerce client, and it
lives in their checkout, not here.

**Google is absent from this path entirely.** The order payload has no `gclid`,
`gbraid` or `wbraid` field, so a shop's sales cannot currently be uploaded as
Google Ads offline conversions however the container is configured. Adding it
means extending the contract and the shop capturing those ids at checkout the
same way it captures Meta's. Nothing about the current design prevents it; it
simply is not built.

## A shop on Shopify

The `direct` connector assumes the shop can run code. A Shopify merchant usually
cannot -- there is no server to add a reporting module to -- so Shopify needs its
own provider. `commerce_connections.provider` is a checked column precisely so
this is an addition rather than a redesign.

The shape is the Stripe one: subscribe to `orders/paid`, verify Shopify's
`X-Shopify-Hmac-Sha256` (base64 HMAC over the raw body, keyed with the app's
shared secret -- a different scheme from ours, so a separate verifier), map their
order payload, and let everything downstream stay as it is. Deduplication,
quarantine, the seven-day window, delivery and retry are all provider-agnostic
already.

Two things about it matter more than the plumbing.

**Shopify sends raw personal data.** Their webhook carries plain email, phone and
name. The `direct` contract refuses anything unhashed so that raw customer detail
never crosses into this database and its absence is provable by inspection. A
Shopify provider must hash at ingest, as the Stripe one already does. That is a
real weakening and should be stated rather than discovered: the guarantee holds
for `direct`, not for connectors that receive raw payloads.

**Double counting is a worse risk there than it was for Iliana.** She was safe
because her backend and ours both key on her order id, so Meta collapses the two
reports into one sale. Shopify's own Facebook and Instagram channel sends
Purchase with *Shopify's* event ids, which we cannot predict or match. A merchant
running both would report every sale twice and Meta would bid on doubled revenue.

So for a Shopify client the rule is: **either their Meta channel or ours, never
both.** Turn off Shopify's Facebook and Instagram sales channel before
connecting, and confirm it in Events Manager rather than assuming.

One thing is easier there. Shopify's `orders/paid` fires for every gateway,
including cash on delivery and manual payments, so the gap that made a
Stripe-only connector wrong for a Bulgarian bookshop does not exist.

## What this does not do

It does not retract anything Meta has already accepted, and it does not reach
orders that predate the connection. Advertising identifiers are purged at 90
days, so a shop connected in month six starts from month six.

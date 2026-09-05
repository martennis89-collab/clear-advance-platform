# Backlog

Open items that are decided but not scheduled, and proposals awaiting review. Only an
item explicitly marked approved may be built; `CLAUDE.md` still governs what is locked.

---

## 1. Capture click identity before production — REVIEWED, PRIVACY DECISION REQUIRED

**Status:** reviewed 2026-09-05. The data-capture direction is approved because the
identifiers cannot be recovered later. Implementation remains blocked until the clinic's
marketing-consent and retention rules explicitly cover each stored identifier.

**Review conditions:** store advertising click ids and `_fbp`/`_fbc` only when marketing
consent is present; use typed columns for `_fbp`, `_fbc`, `gbraid`, and `wbraid`; keep
`ttclid` and `msclkid` in the touch JSON until their integrations exist. The current
landing-page attribution helper captures `fbclid`/`gclid` before consent, so the change
must audit existing identifiers as well as the new ones. Raw IP must either have a
documented necessity, restricted access and short retention, or be omitted—hashing it
does not preserve its intended Meta matching use. Add ingestion tests proving that a
consent-off payload cannot persist advertising identifiers through either columns or
the touch JSON.

### Why this is being raised

The point of the platform is better Meta and Google tracking: send real outcomes back
so ROAS optimises against revenue rather than form fills. Those outcome events
(`appointment_booked`, `appointment_attended`, `sale`) fire **from the server, days or
weeks after the click**. There is no browser at that moment, so matching them back to
an ad depends entirely on identifiers stored at capture time.

### What is missing today

| Identifier | Status | Consequence if never stored |
|---|---|---|
| `_fbp`, `_fbc` | Reach `kamborlieva-lp`'s route and go straight to Meta; **never forwarded to the platform** | Later server-side Meta events have no Meta browser identifier; matching falls back to hashed email/phone |
| `wbraid`, `gbraid` | **Not captured at all** — `lib/attribution.ts` tracks `fbclid, gclid, ttclid, msclkid` | iOS Google Ads traffic cannot be attributed offline |
| client IP, user agent | Used for the immediate Meta call, not stored | Cannot be replayed on a later server event |

Already stored: `gclid`, `fbclid`, full UTM set, first/last touch, raw email and phone
(hashable at send time for Meta `em`/`ph` and Google Enhanced Conversions),
`consent_marketing`, and a shared `event_id`. The click ids are currently captured before
marketing consent, so their storage is not considered correct until this item resolves it.

### Why it cannot wait for V0.5

A click id exists for one moment, in one URL, in one browser. It cannot be backfilled.
Every lead captured before this change is permanently less attributable than every lead
after it.

### Proposed change (roughly 40 lines, pure data capture)

No sending, no event engine, no Stape, no Meta call. Storage only, so the V0.5/V0.6
locks are untouched. Five files across the platform and landing-page repositories, in
this order.

**1. `supabase/migrations/0005_click_identity.sql`** (new file; `0004` is pipeline
integrity)

```sql
-- 0005_click_identity.sql — store what a later server-side event needs to match.
--
-- A click id exists for one moment, in one browser. When V0.5 fires this lead's
-- `attended` event weeks from now there is no browser left to ask, so whatever
-- is not on this row is gone for good.
alter table public.leads
  add column fbp        text,  -- _fbp cookie, Meta browser id
  add column fbc        text,  -- _fbc cookie, derived from fbclid at click time
  add column wbraid     text,  -- Google web-to-app click id (iOS)
  add column gbraid     text;  -- Google app-to-web click id (iOS)

-- client_ip and user_agent are deliberately excluded until necessity and
-- retention are approved. Add them in this migration only if that review passes.
```

**2. `kamborlieva-lp/lib/attribution.ts`** — one line:

```diff
-const CLICK_ID_KEYS = ['fbclid', 'gclid', 'ttclid', 'msclkid'] as const
+const CLICK_ID_KEYS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid'] as const
```

**3. `kamborlieva-lp/app/api/lead/route.ts`** — the landing page already has `_fbp` and
`_fbc`, and step 2 adds the Google braid values to its touch data. Forward identifiers
only when the visitor gave marketing consent. Client IP and user agent remain excluded
unless their separate necessity and retention review passes.

```diff
   const delivered = await sendToClearAdvance({
     name,
     phone,
     email,
     consent_privacy: true,
     consent_marketing: body.consentMarketing === true,
     event_id: eventId,
     landing_page: last.landing_page,
     referrer: last.referrer,
+    // Forward advertising identifiers only with the matching consent.
+    ...(body.consentMarketing === true
+      ? { fbp: body.fbp, fbc: body.fbc }
+      : {}),
     first_touch: first,
     last_touch: last,
   })
```

**4. `lib/validate.ts`** — accept them (`str()` already trims, caps and nulls empties):

The validator must also remove advertising click ids from `first_touch` and `last_touch`
when `consent_marketing` is false; column gating alone would leave them in JSON.

```diff
 export interface LeadPayload {
   ...
+  fbp?: unknown
+  fbc?: unknown
 }

 export interface ValidLead {
   ...
+  fbp: string | null
+  fbc: string | null
 }
```

and in the returned `lead` object:

```diff
+      fbp: str(body.fbp, 100),
+      fbc: str(body.fbc, 300),
```

**5. `app/api/v1/leads/route.ts`** — add to the `row` literal:

```diff
-    fbclid: pick(last, 'fbclid'),
-    gclid: pick(last, 'gclid'),
+    // Defence in depth: never persist these without marketing consent, even
+    // when a caller sends them contrary to the API contract.
+    fbclid: lead.consent_marketing ? pick(last, 'fbclid') : null,
+    gclid: lead.consent_marketing ? pick(last, 'gclid') : null,
+    wbraid: lead.consent_marketing ? pick(last, 'wbraid') : null,
+    gbraid: lead.consent_marketing ? pick(last, 'gbraid') : null,
+    fbp: lead.consent_marketing ? lead.fbp : null,
+    fbc: lead.consent_marketing ? lead.fbc : null,
   }
```

Then: `npx supabase migration up --local`, `npm run verify:isolation`, and post a lead
with `fbp`/`fbc` set to confirm they land.

### Nothing needs backfilling

Every lead in the database today is a local test row created during V0.2/V0.3
verification. There is no production traffic yet, so nothing has been lost. This needs
to land **before the first real ad click**, not urgently today.

### Honest limits — do not oversell this

- A sale that closes weeks later may fall outside the Meta campaign's configured click
  attribution window even with perfect identifiers. Do not promise that every stored
  identity will produce an attributed sale.
- The real ROAS gain therefore comes from `appointment_booked` and
  `appointment_attended`, which land within days — not from `sale`.
- Google's offline conversion import is more forgiving (up to ~90 days on `gclid`).

### Decisions still required

- Whether raw `client_ip` and user agent are necessary and proportionate. If not, drop
  them; do not hash an IP and pretend it still serves Meta matching.
- The concrete retention period and deletion mechanism for advertising identifiers.

---

## 2. Put `clear-advance-platform` under version control — DONE 2026-09-05

The verified V0.3 baseline is commit `90b256e` on `main`. The mistakenly initialised
empty repository under `Documents/ChatGPT/Clear Advance Dashboard Server Side` is not
the application and should not be used for future work.

## 3. Production deployment

Hosted Supabase project, Vercel deploy, real ingestion API key, `app.clearadvance.bg`
and `api.clearadvance.bg` DNS. Then the cutover check: verify a real submission lands
before Kamborlieva's page is pointed at production.

Prerequisites: merge the landing page's uncommitted work, publish the Bulgarian privacy
notice, complete backlog item 1, configure and test Resend, and run the isolation plus
end-to-end ingestion checks against the hosted environment.

## 4. Local Supabase Studio image is broken

`npx supabase start` fails on an unhealthy Studio container (corrupt image from an
interrupted pull) and takes the whole stack down with it. Workaround in use:
`npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor`.
Re-pull the image to get Studio back.

## 5. Tenant locale and phone-country configuration

Bulgarian UI shipped in V0.3 for client #1, but the shared `/o/[org]` application and
notification template now assume every future client reads Bulgarian. Lead validation
also accepts only Bulgarian phone numbers, while organisation defaults assume dental,
EUR and Europe/Sofia.

Before client #2: add organisation locale and default phone country, validate with those
values after resolving the API key, localise client-facing copy and notification
templates, and remove country/industry/currency defaults that can silently create a
misconfigured tenant.

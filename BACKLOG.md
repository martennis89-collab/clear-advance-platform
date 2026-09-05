# Backlog

Open items that are decided but not scheduled, and proposals awaiting review. Nothing
here is approved for building — `CLAUDE.md` still governs what is locked.

---

## 1. Capture the click ids and Meta cookies on the lead row — NEEDS REVIEW

**Status:** proposed 2026-09-05, parked for review against Codex before any decision.

### Why this is being raised

The point of the platform is better Meta and Google tracking: send real outcomes back
so ROAS optimises against revenue rather than form fills. Those outcome events
(`appointment_booked`, `appointment_attended`, `sale`) fire **from the server, days or
weeks after the click**. There is no browser at that moment, so matching them back to
an ad depends entirely on identifiers stored at capture time.

### What is missing today

| Identifier | Status | Consequence if never stored |
|---|---|---|
| `_fbp`, `_fbc` | Reach `kamborlieva-lp`'s route and go straight to Meta; **never forwarded to the platform** | Server-side Meta events for this lead have no Meta browser identifier; match quality falls back to hashed email/phone + IP only |
| `wbraid`, `gbraid` | **Not captured at all** — `lib/attribution.ts` tracks `fbclid, gclid, ttclid, msclkid` | iOS Google Ads traffic cannot be attributed offline |
| client IP, user agent | Used for the immediate Meta call, not stored | Cannot be replayed on a later server event |

Already stored and correct: `gclid`, `fbclid`, full UTM set, first/last touch, raw email
and phone (hashable at send time for Meta `em`/`ph` and Google Enhanced Conversions),
`consent_marketing` (the legal basis to send anything back), and a shared `event_id`.

### Why it cannot wait for V0.5

A click id exists for one moment, in one URL, in one browser. It cannot be backfilled.
Every lead captured before this change is permanently less attributable than every lead
after it.

### Proposed change (roughly 40 lines, pure data capture)

No sending, no event engine, no Stape, no Meta call. Storage only, so the V0.5/V0.6
locks are untouched. Four files, in this order.

**1. `supabase/migrations/0004_click_identity.sql`** (new file)

```sql
-- 0004_click_identity.sql — store what a later server-side event needs to match.
--
-- A click id exists for one moment, in one browser. When V0.5 fires this lead's
-- `attended` event weeks from now there is no browser left to ask, so whatever
-- is not on this row is gone for good.
alter table public.leads
  add column fbp        text,  -- _fbp cookie, Meta browser id
  add column fbc        text,  -- _fbc cookie, derived from fbclid at click time
  add column wbraid     text,  -- Google web-to-app click id (iOS)
  add column gbraid     text,  -- Google app-to-web click id (iOS)
  add column client_ip  text,  -- the visitor's IP, not the landing page server's
  add column user_agent text;
```

**2. `kamborlieva-lp/lib/attribution.ts`** — one line:

```diff
-const CLICK_ID_KEYS = ['fbclid', 'gclid', 'ttclid', 'msclkid'] as const
+const CLICK_ID_KEYS = ['fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'msclkid'] as const
```

**3. `kamborlieva-lp/app/api/lead/route.ts`** — the landing page already has all four
values; it just never passes them on. The IP matters especially: Clear Advance sees the
*landing page server's* address on this hop, so the visitor's own IP has to be sent
explicitly or it is lost.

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
+    // Meta's browser identifiers, and the visitor's own network identity. Not
+    // used here - stored so a server-side event weeks from now can still match.
+    fbp: body.fbp,
+    fbc: body.fbc,
+    client_ip: clientIp(req),
+    user_agent: req.headers.get('user-agent') ?? undefined,
     first_touch: first,
     last_touch: last,
   })
```

**4. `lib/validate.ts`** — accept them (`str()` already trims, caps and nulls empties):

```diff
 export interface LeadPayload {
   ...
+  fbp?: unknown
+  fbc?: unknown
+  client_ip?: unknown
+  user_agent?: unknown
 }

 export interface ValidLead {
   ...
+  fbp: string | null
+  fbc: string | null
+  client_ip: string | null
+  user_agent: string | null
 }
```

and in the returned `lead` object:

```diff
+      fbp: str(body.fbp, 100),
+      fbc: str(body.fbc, 300),
+      client_ip: str(body.client_ip, 64),
+      user_agent: str(body.user_agent, 500),
```

**5. `app/api/v1/leads/route.ts`** — add to the `row` literal:

```diff
     fbclid: pick(last, 'fbclid'),
     gclid: pick(last, 'gclid'),
+    wbraid: pick(last, 'wbraid'),
+    gbraid: pick(last, 'gbraid'),
+    fbp: lead.fbp,
+    fbc: lead.fbc,
+    client_ip: lead.client_ip,
+    user_agent: lead.user_agent,
   }
```

Then: `npx supabase migration up --local`, `npm run verify:isolation`, and post a lead
with `fbp`/`fbc` set to confirm they land.

### Nothing needs backfilling

Every lead in the database today is a local test row created during V0.2/V0.3
verification. There is no production traffic yet, so nothing has been lost. This needs
to land **before the first real ad click**, not urgently today.

### Honest limits — do not oversell this

- Meta's default click attribution window is 7 days. A sale that closes weeks later will
  **not** appear in Meta's ads reporting even with perfect identifiers; its value is
  feeding the optimisation model and offline conversions.
- The real ROAS gain therefore comes from `appointment_booked` and
  `appointment_attended`, which land within days — not from `sale`.
- Google's offline conversion import is more forgiving (up to ~90 days on `gclid`).

### Open questions for review

- Is storing raw `client_ip` proportionate under GDPR, or should it be hashed or dropped?
  The clinic is the controller and this is patient-adjacent data.
- Should `fbp`/`fbc` live in the `last_touch` JSON rather than as columns? They are not
  really attribution *touches*, which argues for columns.
- Is there a case for capturing `msclkid`/`ttclid` as columns too, or is JSON enough
  until Microsoft/TikTok spend actually exists?
- Does the retention policy for these identifiers need stating before we start storing
  them?

---

## 2. Put `clear-advance-platform` under version control

The repo has no git history at all. Migrations, RLS policies, the ingestion route and
the governing docs exist only as working files. `../kamborlieva-lp` has a clean history;
this does not. Needs `git init` and an initial commit.

## 3. Production deployment

Hosted Supabase project, Vercel deploy, real ingestion API key, `app.clearadvance.bg`
and `api.clearadvance.bg` DNS. Then the cutover check: verify a real submission lands
before Kamborlieva's page is pointed at production.

## 4. Local Supabase Studio image is broken

`npx supabase start` fails on an unhealthy Studio container (corrupt image from an
interrupted pull) and takes the whole stack down with it. Workaround in use:
`npx supabase start -x studio,imgproxy,storage-api,edge-runtime,logflare,vector,supavisor`.
Re-pull the image to get Studio back.

## 5. Bulgarian UI for the client side

Tracked in `ROADMAP.md` under V0.3. The V0.1/V0.2 shells are English because they were
built for Clear Advance staff; the clinic owner reads Bulgarian.

# Stape setup

What I found in the account on 2026-09-05, what to create, and in what order.
Nothing in Stape has been changed — the two things that block it are yours to
unblock, and doing it in the wrong order costs money and produces a setup that
looks fine but doesn't work.

## Account as it stands

| | |
|---|---|
| Region | **EU** (`app.eu.stape.io`) — right choice for a Bulgarian clinic and GDPR |
| sGTM containers | **none** |
| Meta CAPI Gateways | **none** |
| Billing information | **not added** |

So this is a fresh account. Stape charges once a container or gateway is
running and a plan is selected, which means creating anything is a purchase
decision — yours, not mine.

## Use an sGTM container, not the Meta CAPI Gateway

Stape's own description of CAPI Gateway is the giveaway:

> a great fit if you want to set up the Meta (Facebook) Conversions API **only**
> and don't need server-side tracking for Google Analytics, Google Ads, TikTok
> — it uses **Meta Pixel events** to send data to Conversions API.

Two reasons that is the wrong product here:

1. **It's Meta-only.** Google Ads offline conversions are half the point.
2. **It mirrors browser pixel events.** Our whole thesis is events that have no
   browser behind them — `appointment_attended` three weeks after the click,
   typed in by reception. A gateway driven by pixel events cannot carry those.

An sGTM container accepts our server-to-server events and fans them out to Meta,
Google Ads and GA4 from one place. One container per client.

> This also means `STAPE_CAPI_URL` in `kamborlieva-lp` points at the wrong kind
> of product. It becomes the container endpoint, or the landing page stops
> sending its own server event once the container handles both.

## Blocked on two things

**1. Billing information.** No container can run without it. This is a card
decision and a plan choice — check the per-container cost against your per-client
margin before creating the first one.

**2. The client's domain.** A container needs a custom domain on the **client's
own registrable domain** — the same one the landing page runs on. Kamborlieva's
is `diamondclinic.bg`, and `blueprint/kamborlieva/facts.md:14` records that
access is not yet available.

Creating the container now on Stape's default domain would give you third-party
cookies: Safari caps them, matching degrades, and you would have paid for
server-side tagging and received none of its benefit. It also has to be redone
later, including the DNS.

**Do the domain first.** Everything else is twenty minutes.

## Order of work, once unblocked

1. **Decide the landing page domain** — e.g. `invisalign.diamondclinic.bg`, and
   get DNS access to `diamondclinic.bg`.
2. **Add billing information** in Stape and pick a plan.
3. **Create one sGTM container** named for the client (`kamborlieva`).
4. **Set its custom domain** to a subdomain of the *client's* domain, e.g.
   `t.diamondclinic.bg`, and add the CNAME Stape gives you to that DNS. Confirm
   Stape reports the domain as verified before going further.
5. **Configure a data client** in the container that accepts our payload (see
   below), and tags for Meta CAPI and Google Ads offline conversions. The pixel
   ID, CAPI token and Google credentials live **in the container**, not in our
   database — which is why a dump of Clear Advance cannot write conversions into
   anyone's ad account.
6. **Connect it to the platform** — one command:

   ```bash
   npm run integration:set -- kamborlieva https://t.diamondclinic.bg/collect <shared-secret> --test
   ```

   Drop `--test` when you are satisfied. The script warns if the endpoint is not
   on the organisation's own domain.
7. **Correct the organisation domain**, which currently says `kamborlieva.bg`.

## What the container will receive

One POST per event, `Authorization: Bearer <shared-secret>`:

```json
{
  "client": "kamborlieva",
  "event_name": "appointment_attended",
  "event_id": "…",
  "event_time": 1788600000,
  "event_time_iso": "2026-09-05T10:00:00.000Z",
  "action_source": "system_generated",
  "test_mode": false,
  "value": 4000,
  "currency": "EUR",
  "user_data": {
    "em": "<sha256>", "ph": "<sha256>", "fn": "<sha256>",
    "fbp": "fb.1…", "fbc": "fb.1…"
  },
  "attribution": {
    "fbclid": "…", "gclid": "…", "gbraid": "…",
    "utm_source": "facebook", "utm_campaign": "invisalign_sliven",
    "landing_page": "https://…"
  },
  "lead_reference": "<lead uuid>"
}
```

Notes for whoever configures the tags:

- **Personal data arrives already SHA-256 hashed**, normalised the way Meta and
  Google require. Do not hash it again. A patient's phone number never exists in
  plain text inside the container or its logs.
- `fbp`, `fbc` and the click ids are **not** hashed — they are matched literally.
- `value` is in major units (4000 = €4,000). `currency` is present only on `sale`.
- `event_id` on `lead_created` is the landing page's own id, so the browser pixel
  and this server event **deduplicate into one conversion**. Map it to Meta's
  `event_id`, or Meta will count the lead twice.
- `action_source` is `website` for `lead_created` and `system_generated` for
  everything after it.

**This payload shape is ours, not a Stape standard.** Confirm the data client's
path and field mapping against the real container before pointing a live client
at it.

## Verifying it end to end

With the container live and the integration set:

```bash
npm run dispatch          # drains the queue
```

Then `/admin/clients/kamborlieva` shows Tracking health: delivered, queued,
failed, last delivered, and the last error if any. Meta's Events Manager should
show the events arriving with matching deduplication.

Until the container exists, every event is still recorded and queued with status
`skipped_no_integration`. Nothing is lost — set the integration and they send.

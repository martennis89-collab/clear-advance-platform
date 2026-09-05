# Stape setup

The container exists as of 2026-09-05. What remains is one DNS record, which
belongs to the client's domain administrator, and a Google Tag Manager server
container. Order matters here: done in the wrong sequence this produces a setup
that looks fine and quietly doesn't work.

## The container, as created 2026-09-05

| | |
|---|---|
| Name | `kamborlieva` |
| Container id | `horzjtow` |
| Region | **EU South (Italy)** — permanent, cannot be changed later |
| Plan | **Free** — 10,000 requests/month, 1 custom domain, valid to 2026-10-05 |
| Built-in URL | `https://horzjtow.eut.stape.net` |
| Custom domain | `t.diamondclinic.bg` — status **Verifying** |

Free was chosen deliberately. Custom Domain is included on it, so first-party
cookies and the DNS record are exactly what they would be on a paid plan, and
upgrading later needs **no DNS change**. What Free does not include: request
logs, Cookie Keeper, Bot Detection, monitoring alerts, and anything above 10,000
requests a month. Logs are the one worth missing — they make debugging a live
delivery harder — but the platform records delivery status itself, on
`/admin/clients/kamborlieva`, so we are not blind.

Auto-upgrade to the next paid tier is a toggle on the plan dialog. Watch the
request counter before ad spend scales; 10,000 a month is ample for our
server-to-server events alone, but not if the landing page also loads its tags
through the container.

### The DNS record

| Type | Host | Value |
|---|---|---|
| CNAME | `t.diamondclinic.bg` | `eut.stape.net` |

TTL: leave at the provider's default. **If the DNS sits behind Cloudflare, proxy
status must be OFF** (grey cloud, not orange) — Stape says so explicitly, and a
proxy in front of the container defeats the first-party behaviour being paid for.

Stape verifies for up to 72 hours and connects the domain by itself once the
record resolves. Nothing further is needed from us in between.

### Still outstanding on the container

It reads **"Waiting for config"**. An sGTM container needs a *Container
Configuration* string, which comes from a **server** container in Google Tag
Manager — so a GTM server container for the clinic has to exist, and its config
string pasted into Stape. That is a separate dependency from DNS and does not
block the DNS record.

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

## What is blocking now

**1. The DNS record.** `CNAME t.diamondclinic.bg -> eut.stape.net`, on
`diamondclinic.bg`, which the clinic controls. Until it resolves, the container
answers only on `horzjtow.eut.stape.net` — a third-party domain, where Safari
caps the cookies and matching degrades. Everything is already configured to
switch the moment the record appears; Stape connects the domain itself.

**2. A GTM server container**, for the Container Configuration string. Without
it the container reads "Waiting for config" and has no tags to run.

Neither blocks the landing page, which needs its own separate record:
`CNAME invisalign -> cname.vercel-dns.com`.

## Order of work

1. ~~Decide the landing page domain~~ — `invisalign.diamondclinic.bg`. **Done.**
2. ~~Add billing information in Stape~~ — **done 2026-09-05.**
3. ~~Create one sGTM container~~ — **done**, see above.
4. ~~Set its custom domain~~ — **done**, `t.diamondclinic.bg`, awaiting the CNAME.
5. **Create a GTM server container** for the clinic and paste its Container
   Configuration into Stape, clearing "Waiting for config".
6. **Configure a data client** in the container that accepts our payload (see
   below), and tags for Meta CAPI and Google Ads offline conversions. The pixel
   ID, CAPI token and Google credentials live **in the container**, not in our
   database — which is why a dump of Clear Advance cannot write conversions into
   anyone's ad account.
7. **Connect it to the platform** — one command:

   ```bash
   npm run integration:set -- kamborlieva https://t.diamondclinic.bg/collect <shared-secret> --test
   ```

   Drop `--test` when you are satisfied. The script warns if the endpoint is not
   on the organisation's own domain.
8. **Correct the organisation domain**, which currently says `kamborlieva.bg`.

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

# Clear Advance Platform — Product Contract

## Product

Clear Advance Platform is multi-tenant lead and measurement infrastructure for Clear
Advance clients. It receives leads from separate client websites, records the real
offline journey, and returns consented conversion outcomes to advertising platforms.

The CRM is an instrument, not the product. Its job is to produce reliable `qualified`,
`booked`, `attended`, and `won` signals that an advertising platform cannot observe in
the browser.

## Users

- Clear Advance staff use the master console across organisations.
- A client's owner and staff use the shared client application within their organisation.
- A client website is a machine caller identified by an ingestion API key. It writes
  leads and may read only its public browser configuration.

Dr Kamborlieva is client #1 and the current launch customer. Her language, country,
industry, currency, workflows, and brand must remain configuration rather than become
platform assumptions.

## Product rules

1. One application and one database serve every client.
2. PostgreSQL RLS is the tenant-isolation boundary.
3. The ingestion credential—not request data—chooses the organisation.
4. Operational actions and their conversion signals change atomically.
5. Capture irrecoverable attribution identifiers before the first paid click only with
   marketing consent, and delete them after 90 days. Raw IP and user agent are not stored.
6. Build only the active milestone. A future-feature stub is still scope creep.

## Current scope

V0.1-V0.7 maintenance and production hardening: tenant foundation, ingestion, lead
pipeline, revenue, the conversion event stream, delivery, onboarding, permissions, and
launch safety.

## Explicitly out of scope

Ad-spend ingestion, ROAS reporting, Google/GA4 container tags, automated Stape
provisioning, workflow builders, AI, billing, and self-serve onboarding remain locked by
`ROADMAP.md` and `CLAUDE.md`.

## Drift test

A change is off-course if it:

- requires a second dashboard, database, or CRM for client #2;
- hardcodes one client's country, language, treatment, currency, or workflow;
- improves generic CRM convenience without improving operational follow-up or the
  reliability of a future conversion signal;
- weakens tenant isolation, consent handling, auditability, or signal consistency; or
- implements a locked milestone early.

## Launch success condition

A real Kamborlieva submission reaches the correct organisation, alerts the clinic, can
move through appointment outcomes without inconsistent rows, remains invisible to
another tenant, and produces one consented, recoverable conversion stream without
placing ad-platform secrets in a landing-page repository.

# AGENTS.md: Clear Advance Platform

Instructions for coding agents (Codex, cloud agents and any tool that reads `AGENTS.md`). Claude Code reads `CLAUDE.md` in this same folder.

**Read `CLAUDE.md` in this folder first.** It is the binding project guide: this is multi-tenant SaaS (`organization_id` and RLS on every tenant table, the service-role key only in `lib/supabase/admin.ts`, no patient data in logs, numbered additive migrations, `tracking_events` written only by triggers), it lists what is **forbidden until explicitly unlocked**, and it says the Next.js here is not the version in your training data. Everything in it applies to you.

<!-- BEGIN:clearadvance-meta-standard -->
## Meta advertising standard (mandatory)

Adopted 2026-11-15 (ClearAdvance Meta Andromeda Standard, playbook v1.0). This block is the binding minimum for **any** agent working here, Claude Code, Codex or a cloud agent. It is complete on its own; the longer documents are an addition, not a prerequisite.

**It applies when a task touches** Meta (Facebook / Instagram) advertising: campaign strategy, creative briefs, ad copy or creative, a landing page Meta ads send people to, the conversion events we send to Meta, or a performance review or client report.

**Precedence:** law and Meta's current policies, then this repo's rules and the owner's recorded decisions (the stricter rule wins), then the standard, then its templates. If two rules point in different directions and neither is clearly stricter, stop and ask the owner. This standard is documentation and a review process. It unlocks nothing in "Forbidden until explicitly unlocked": no ROAS or ad-spend figures, no attribution reporting, no AI features, no new automation, no Google Ads calls.

**The chain.** offer, distinct concept hypotheses, creative matrix, campaign structure, landing-page match, measurement, review. A deliverable that skips a link is not finished.

**Rules.**
1. Build a portfolio of *materially different* motivations and messages, not crops, resizes, synonyms or colour swaps. Tag every creative NEW CONCEPT or PURPOSEFUL ITERATION (of which concept, why, with data that the parent has potential). No fixed creative counts, no "Andromeda hacks". Meta does not require 10, 20 or 50 creatives per ad set.
2. Small local dental budgets (about EUR 400/month): start with three distinct concepts and one prospecting ad set. A starting heuristic, not a quota. Do not fragment ad sets. Choose the campaign objective only after checking the events, the business goal, compliance and current Ads Manager options.
3. Judge results by qualified and attended consultations, then treatment starts and revenue, never by cheap leads or clicks alone. Own B2B ads and non-dental clients adapt the outcome chain (qualified, booked, attended, client or purchase). Dental-only items (clinician sign-off) do not apply to them.
4. Website landing pages, not Meta Instant Forms. The platform's existing lead source of origin is kept; the creative ID goes in `utm_content` and matches the ad name. No follow-up-reminder features and no new tracking pipelines, schema or API under this standard.
5. Nothing sensitive goes to Meta: no conditions, diagnoses, treatment plans, clinical notes, appointment purpose, clinical form answers or outcomes, via Pixel, Conversions API, URLs (path, query, fragment), referrers, parameters, event names, advanced matching or offline uploads. Renaming an event does not make a sensitive payload acceptable.
6. In this repo that means: an event reaches Meta only if the client has approved it (`integrations.approved_events`, see `META_EVENT_ALLOWLIST.md` where present); a new or changed event, parameter or destination is a request to the owner for review against current Meta policy, never something to just build; patient data is never logged.
7. Every claim, price, credential, offer, testimonial and comparison needs verifiable proof; never invent proof. No guarantees, invented discounts or scarcity, fear or pressure. No wording that implies the viewer's health status or a personal attribute. No before/after images unless the owner's current rules allow them (default: none). Treatment-related claims need a named clinician's sign-off (dental clients).
8. Natural, spoken Bulgarian for Bulgarian audiences. Mark statements as **[Meta-documented]**, **[ClearAdvance heuristic]** or **[Our data]**, so a heuristic is never presented as Meta policy.

**Approval gate, before anything is called final.** Check: one commercial goal and one CTA; each concept has a motivation and a falsifiable hypothesis; each is distinct from live concepts or a labelled iteration; claims and proof are verified; copy is local and natural; required approvals are in place; the landing page delivers the exact ad promise on a phone; creative IDs and lawful attribution are planned; success is defined downstream of clicks. Report PASS, PARTIAL PASS or FAIL, with the exceptions.

**Pending approvals block publication.** A required approval that is not recorded (named clinician sign-off on treatment claims; the owner's or client's approval of claims for other work; written permission for third-party marks or likenesses; the current Bulgarian dental advertising rules, which are still unconfirmed; the owner's OK for any launch action) means the work is **not publishable**, whatever else passes. PARTIAL PASS may continue as a draft only, with the open approvals listed first. FAIL is not sent to design and not called ready.

**Boundaries.** Never launch, activate, edit or pause a campaign, ad or audience, change spend, change a Pixel, dataset or Conversions API setting, upload to an ad account, send live events or deploy, without the owner's explicit OK for that action. That includes any Meta Ads connector tool that writes. Read-only analysis is fine when asked.

**Full documents.** The playbook, brief template, QA checklist and review template live in the owner's master folder, `marketing/meta-andromeda-standard/`, which is not part of this repository and may not be reachable from your session. If you cannot open them, work from this block; for strategy, copy or creative work ask the owner for the playbook instead of improvising beyond it.
<!-- END:clearadvance-meta-standard -->

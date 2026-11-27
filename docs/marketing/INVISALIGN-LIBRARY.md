# Invisalign intelligence library and the Andromeda framework

Built 27 November 2026 on the branch `claude/happy-mendel-hjlnct`, on top of production
as it stood that day (`main` at `78eed18`, migrations 0001-0039 applied, master library
loaded, four clients in onboarding). **Not merged, not migrated, not loaded.** Nothing in
production was written to while building it: every query against production was a read.

This is a library and a framework. It selects no angle, ranks nothing, starts no
experiment, creates no campaign, assigns no budget and switches on no integration.

## 1. What it adds

| | Before | Added | After |
|---|---|---|---|
| Invisalign angles | 12 (the agency's, reviewed) | 12 (starter, need review) | 24, in 8 families |
| Invisalign concepts | 36 | 25 | 61 |
| Invisalign hooks (Bulgarian) | 73 | 50 | 123 |
| Invisalign audience items | 58 | 19 (4 personas, 6 motivations, 7 objections, 2 visual directions) | 77 |
| Knowledge items | 45 | 91 | 136 |
| Research records (observed advertising) | 0 | 11 | 11 |
| Structured description of an angle | none | all 24 Invisalign angles | |
| Creative-diversity classification of a concept | none | all 61 Invisalign concepts | |

The 91 knowledge items, by code: `K-INV` 28 (positioning in four separately searchable
dimensions, tone, visual principles, audience and decision psychology, campaign research),
`K-EUR` 11 (the brand's European site, read page by page), `K-AND` 11 (Meta's two
Andromeda posts, the framework, the rule-by-rule mapping), `K-CPT` 18 production
templates, `K-FUN` 8 funnel frameworks, `K-MET` 4 metric definitions, `K-CPL` 11
compliance items.

Every one of them loads as a **draft**. Every new angle, concept, hook and audience item
loads as **needs review**. Nothing in code approves or reviews anything.

## 2. How it fits what was there

No parallel storage. The content goes into the tables the master library already uses,
through the loader that already exists (`seedLibrary`, the "Load / update master library"
button), which recognises a row by its stable code and never touches one that exists.

**The smallest schema change that makes the knowledge structured:** migration
`0040_marketing_library_structure.sql` adds four columns and nothing else.

| Column | Holds |
|---|---|
| `mkt_angles.data` (jsonb) | Family, the patient question, rationale, emotional or rational mechanism, clinical dependencies, proof required, formats, content structures, funnel stages, CTA approaches, landing-page match, sources, compliance limits, related records |
| `mkt_concepts.taxonomy` (jsonb) | Offer, proof mechanism, storytelling approach, visual treatment, funnel stages, CTA kind, the one-sentence message |
| `mkt_concepts.iteration_of` | The concept this one reworks, so an iteration is not counted as a new idea |
| `mkt_knowledge.provenance` | Where an item comes from: official brand, corporate announcement, case study, archive, observed advertising, platform, practitioner, our interpretation, hypothesis |

It alters no existing column, row, policy, trigger or function. The tables keep the row
level security 0038 gave them (marketing staff only); a test confirms someone outside
marketing staff reads none of the new columns.

**Existing rows.** The twelve Invisalign angles and their 36 concepts were loaded on
release day without a description. `enrichLibrary` attaches one **only where the field is
still empty**, matched by code. It never replaces a description a person wrote, and
changes no wording, review state, requirement or order. A second run changes nothing.

**Deduplication.** Thirty-six requested topics became 24 angles because equivalent topics
share an angle. The mapping is in knowledge item `K-INV-14`, and each angle lists the
topics it covers; a test asserts every topic has exactly one home. Audience items were
checked against the existing 46 before any was added.

## 3. Creative-diversity taxonomy

`lib/marketing/taxonomy.ts`. Twelve dimensions per concept: motivation, objection, message,
offer, proof mechanism, storytelling approach, visual treatment, format, funnel stage, CTA,
concept family, iteration parent.

- Different in motivation, objection, message, offer, proof, story or angle: a distinct concept.
- Same idea, different format or visual treatment: a **format variation**, tracked, not counted.
- Declared an iteration, or identical on every idea dimension: the same concept.
- Not classified: cannot be called distinct.

It is a ClearAdvance framework and says so on the screen. It sets no number of creatives.

## 4. Where it shows

| Screen | What is new |
|---|---|
| Marketing intelligence (`/marketing/intelligence`) | Six new categories; filters for where an item comes from, tag, market and last-reviewed; the source shown under each title |
| Treatment playbooks → Invisalign → Angles | Browse by family; each angle shows its structured description with links to its sources |
| A concept's page | A "Creative-diversity classification" panel: the twelve dimensions, editable, with "iteration of" |
| A knowledge item's page | Where it comes from, how far its source was checked, the angles it bears on (links), related items |
| Competitor intelligence (`/marketing/research`) | The 11 observed advertisements, filterable by market (Romania added); each record shows its evidence source, verification status, observation date and related master angles |
| An angle, again | "Observed advertising": the advertisers seen using a similar angle, with the note that use is not evidence |
| Search, coverage matrix, creative studio, strategist | Unchanged; they read the same tables and see the new rows |

Discovery, by what was asked: treatment (existing filter), angle and family (playbook),
audience, motivation and objection (playbook Audience tab; a concept's links), funnel stage
and format (angle description, concept classification, tags `format:…`), clinical
dependency (the "requires verified" facts), proof type (classification), source and brand
permissions (provenance filter; tags `trademark`, `pending_review`), market, knowledge
category, last reviewed.

## 5. Shared library, client by client

Three states, kept apart.

- **Available.** The knowledge library is one shared resource every marketing-staff user
  reads. The Invisalign playbook is available to any client given the Invisalign treatment.
- **Applicable.** A concept that depends on a fact the clinic has not verified (provider
  status, the orthodontist title, a scanner, teenagers treated, patient consent) is held
  for that client and says which fact. No fact is assumed for anyone.
- **Selected.** Only when a person plans it. Nothing here does.

On 27 November 2026 production had four marketing clients, all in onboarding, none with a
treatment assigned, none with a verified fact, no overrides. So for SNAP Dental, Diamond
Clinic and Dr Anton Petev Dental Center the library is available the moment each is given
the Invisalign treatment in onboarding, by a person; nothing was assigned for them here.
ClearAdvance itself is an internal client and is not treated as a treatment provider: the
Invisalign playbook is not assigned to it.

A client pins a published playbook version. New master content reaches a client only when
the master is published and a person accepts the update for that client; overrides are
kept. A test loads the new library over a client with a pinned version and an override and
finds both unchanged.

## 6. Sources: what was read, what was supplied, what is still open

Every knowledge item with a link carries one tag saying how far its source was checked,
shown on the item's page and filterable in the Knowledge list.

**Read (`source:read`, 18 items).** Opened on 27 November 2026 and written from the page:

| Source | Items |
|---|---|
| Meta Engineering, 28 October 2026, "Meta Andromeda: next-gen ads retrieval and GPU co-design" | `K-AND-21` (primary source) |
| Meta Engineering, 2 December 2024, the first Andromeda post | `K-AND-20` |
| invisalign.eu: home, adult, parent, Smile Assessment, patient stories, Find a Doctor | `K-EUR-01` to `K-EUR-11`, `K-INV-20`, `K-INV-23`, `K-INV-24`, `K-INV-25` |
| TikTok for Business case study, Invisalign Smile Quiz | `K-INV-30` |

**Supplied (`source:supplied`, 4 items).** The address and what it says came from Martin's
instruction; the sites refuse automated access, so the pages were not opened: Align's
investor releases for SHIFT Happens (`K-INV-22`), kids and teens (`K-INV-26`) and We See
Your Brilliance (`K-INV-27`), and the published 2025 provider brand guide (`K-CPL-10`).

**Search only (`source:search_only`, 3 items).** Made to Move, 2017 (`K-INV-21`); Meta's
creative-diversification guidance as third parties report it (`K-AND-22`, filed as a
third-party account and not as Meta's); the undocumented influencer and athlete campaigns
(`K-INV-28`, a recorded gap).

**Observed advertising: 11 research records** in Competitor intelligence, from the notes
Martin supplied on the workbook `ClearAdvance_Meta_Ad_Research.xlsx` (Bulgaria 7, Romania
3, United Kingdom 1), each with advertiser, market, observation date, the angle and offer
as described, the Meta Library id, its evidence source, "Not verified", and the master
angles it relates to. The workbook itself was not found in the repository or the
connected Drive. Copy, headline, CTA, format and run dates are empty because they were not
supplied; no figure was invented, no image is stored, and "still running" is unknown.
Anton Petev Dental Center's own advertisement is held as a baseline note, not as a
competitor. Importing the workbook later skips the ids already on file.

**How the three kinds of Andromeda statement are kept apart.** Meta's documented
engineering findings: `K-AND-20`, `K-AND-21`. ClearAdvance operating principles: the
sixteen existing rules `K-AND-01` to `K-AND-16`, unchanged, and `K-AND-25` to `K-AND-28`.
Hypotheses needing a client's own data: `K-AND-29`. `K-AND-30` goes through the sixteen
rules one by one and says which has a documented fact behind part of it (targeting
constraints are enforced in retrieval), which is an inference from the architecture, and
which is the agency's judgement alone. Both Meta posts give advertisers no instruction:
no creative count, no diversity advice, no structure. The library says so.

**What the brand's claims are recorded as.** The European site attaches a footnote to
every time-to-result, comparative and superlative statement. The library records that the
claims exist and how they are qualified, does not repeat the figures, and `K-EUR-11` sets
the rule that none is reused in clinic copy without checking the original evidence.

**Still open, each marked on its record:**

- No person has checked any summary against its source. All 91 items are drafts.
- The four supplied sources and three search-only sources were not opened.
- The image-level analysis of the brand's visuals was not done (`K-EUR-06` says so).
- The current provider-portal brand guideline has not been seen: `K-CPL-01`, `K-CPL-10`.
- Meta's advertising-policy pages were not read: `K-CPL-02`.
- Bulgarian advertising law and professional ethics: `K-CPL-08` states no law.
- No native speaker has read the Bulgarian copy; no clinician has reviewed any claim.
- Influencer, athlete and EMEA consumer patient-story campaigns: not documented.
- The research records are partial until the workbook is imported.
- **Browser verification was not possible** where this was built (no local Supabase
  stack). The new panels were rendered to markup with the real content and the list
  filters' queries were run on the real migrations, in tests. That is not the same as
  opening the pages, and it is reported as incomplete.

## 7. Releasing it

Each step that changes production needs Martin's go-ahead at the time.

1. Review and merge the pull request. Merging deploys the code. Before the migration the
   screens work as today: the new panels and filters stay hidden, and "Load / update
   master library" refuses with a message naming migration 0040 and changes nothing.
2. Apply `0040_marketing_library_structure.sql` with the Supabase CLI, as 0038-0039 were:
   `npx supabase@3.4.0 db push --dry-run --remote` must list exactly that one file.
   Take a logical export first; there is still no managed backup.
3. Signed in as a platform admin: Treatment playbooks → **Load / update master library**.
   Expect: "Added 19 items, 12 angles, 25 concepts, 50 hooks, 91 knowledge, 11 research" and
   "Attached the structured description to 12 existing angle(s) and the classification to
   36 concept(s); no wording was changed." A second press adds nothing.
4. Nothing else. No playbook version is published, no client is moved, nothing is
   scheduled.

To undo: the four columns can be dropped (`alter table … drop column`) and the added rows
removed by code (`INV-A13` to `INV-A24`, the `K-INV`, `K-EUR`, `K-CPT`, `K-FUN`, `K-MET`, `K-CPL`
items, `K-AND-20` to `K-AND-30`, and the 11 research records by Library id); no existing
row depends on them.

## 8. Tests

`tests/marketing-intelligence.test.mts`: the content is complete, structured, unapproved
and honestly sourced; the taxonomy tells a cosmetic change from a different idea; loading
onto the release-day library adds what is new and leaves every existing angle, concept,
hook, item, knowledge item, playbook, client, pinned version, override, setting and
automation identical, with no experiment, campaign, brief, asset, opportunity, task or
notification created; the new columns are agency-only.

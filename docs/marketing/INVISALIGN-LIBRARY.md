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
| Knowledge items | 45 | 93 | 138 |
| Research records (observed advertising) | 0 | 11 | 11 |
| Structured description of an angle | none | all 24 Invisalign angles | |
| Creative-diversity classification of a concept | none | all 61 Invisalign concepts | |

The 93 knowledge items, by code: `K-INV` 30 (positioning in four separately searchable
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

**Observed advertising: 11 research records** in Competitor intelligence (Bulgaria 7,
Romania 3, United Kingdom 1), from the "Live ads" worksheet of
`ClearAdvance_Meta_Ad_Research.xlsx` as Martin transcribed it on 27 November 2026. Each
holds market, advertiser, ad start date (first seen), observation date of 25 November
2026 (last seen), the angle, the offer or message, the CTA or destination, creative
details where the worksheet gives them (video lengths), the Meta Library id, its evidence
source, "Not independently reverified", and the master angles it relates to. They are
historical observations: the advertisements were not looked up again, no copy, image or
landing address is held, and "still running" is unknown.

- A competitor's price or package is in its research record and nowhere else. A test
  asserts none of those figures appears in any knowledge item, angle, concept or hook.
- Anton Petev Dental Center's own advertisement is held as a client-baseline note, not as
  a competitor.
- Loading is keyed on platform and Library id: a record on file is never duplicated. A
  later load fills fields that are still empty on a record the loader created and nobody
  has reviewed, analysed or saved by hand; it never replaces a value, and never touches a
  record a person has worked on.
- Search on Competitor intelligence matches advertiser, angle, offer, CTA, Library id,
  related master angle and evidence source; the market filter includes Romania.

**The workbook's two other worksheets.** "Tests": three directions proposed at the time
(a doctor-led first-visit walkthrough, price transparency and financing, an iTero / 3D
scanning explanation) are recorded in `K-INV-31` as historical research notes, each
mapped to an angle that already exists. They are not experiments and are not active,
planned or prioritised. "API setup": the Ad Library research procedure and saved search
terms for Bulgaria, Romania and Spain are recorded in `K-INV-32` as documentation of how
the research was done. Its contents were not transcribed; the workbook remains the
record. Its API version and permissions are not assumed valid, and no automated search
is configured or run.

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

- No person has checked any summary against its source. All 93 items are drafts.
- The four supplied sources and three search-only sources were not opened.
- The image-level analysis of the brand's visuals was not done (`K-EUR-06` says so).
- The current provider-portal brand guideline has not been seen: `K-CPL-01`, `K-CPL-10`.
- Meta's advertising-policy pages were not read: `K-CPL-02`.
- Bulgarian advertising law and professional ethics: `K-CPL-08` states no law.
- No native speaker has read the Bulgarian copy; no clinician has reviewed any claim.
- Influencer, athlete and EMEA consumer patient-story campaigns: not documented.
- The research records are a transcription; nobody has rechecked them against the Ad Library.
- **Browser verification was not possible** where this was built (no local Supabase
  stack). The new panels were rendered to markup with the real content and the list
  filters' queries were run on the real migrations, in tests. That is not the same as
  opening the pages, and it is reported as incomplete.

## 7. Release checklist

Nothing below has been done. Steps 1 to 4 run on Martin's computer with the Supabase CLI
as `npx supabase@3.4.0` (every command acts on the local database unless `--remote` is
given) and `DB_URL` set to the Session-pooler connection string, placed in the shell by
Martin and never in a conversation or a file. Each step that changes production needs
his go-ahead at the time. Project ref `rckcghryltzccyzotbto`.

**Order: database first, then the merge.** Both orders are safe. Code without the
migration: the new panels and filters stay hidden and "Load / update master library"
refuses with a message naming migration 0040, changing nothing. Migration without the
code: four unused columns.

1. **Secure database export.** There is still no managed backup.
   ```bash
   BK="$HOME/clear-advance-backups/$(date -u +%Y-%m-%dT%H%MZ)"
   mkdir -p "$BK" && chmod 700 "$BK"
   pg_dump "$DB_URL" --format=custom --no-owner --file "$BK/production.dump"
   chmod 600 "$BK/production.dump"
   shasum -a 256 "$BK/production.dump" > "$BK/production.dump.sha256"
   pg_restore --list "$BK/production.dump" | grep -c "TABLE DATA"
   ```
   The list must include `public.mkt_knowledge`, `public.mkt_angles`, `public.mkt_concepts`
   and `public.mkt_clients`. Restore `public` and `app` into a throwaway PostgreSQL 17
   database and compare row counts, as for the 0038-0039 release. Stop if it fails.
2. **Verify the migration history.**
   ```bash
   psql "$DB_URL" -Atc "select count(*), min(version), max(version) from supabase_migrations.schema_migrations"
   npx supabase@3.4.0 migration list --remote
   psql "$DB_URL" -At -f docs/marketing/release-checks/existing-schema-fingerprint.sql > /tmp/fingerprint.before.txt
   ```
   Expect `39|0001|0039`; 0001-0039 on both sides and 0040 local only. Anything else: stop.
3. **Dry run: the gate.**
   ```bash
   npx supabase@3.4.0 db push --dry-run --remote
   ```
   It must list exactly `0040_marketing_library_structure.sql` and nothing else. Never
   `--include-all`.
4. **Apply 0040.**
   ```bash
   npx supabase@3.4.0 db push --remote
   npx supabase@3.4.0 db push --dry-run --remote
   psql "$DB_URL" -Atc "select count(*) from information_schema.columns where table_schema='public' and (table_name, column_name) in (('mkt_angles','data'),('mkt_concepts','taxonomy'),('mkt_concepts','iteration_of'),('mkt_knowledge','provenance'))"
   psql "$DB_URL" -Atc "select count(*) from public.mkt_angles where data <> '{}'::jsonb"
   psql "$DB_URL" -Atc "select jobname from cron.job order by 1"
   psql "$DB_URL" -At -f docs/marketing/release-checks/existing-schema-fingerprint.sql > /tmp/fingerprint.after.txt
   diff /tmp/fingerprint.before.txt /tmp/fingerprint.after.txt && echo EXISTING_SCHEMA_UNCHANGED
   ```
   Expect: "Remote database is up to date."; `4`; `0`; `clear-advance-delivery` only.
   Then run the fingerprint query again into `/tmp/fingerprint.after.txt` and `diff` the
   two files: they must be identical, because the fingerprint covers everything that is
   not a `mkt_` table and 0040 touches only `mkt_` tables. If they differ, stop before
   merging.
5. **Merge the reviewed pull request** with a merge commit, after `git fetch origin && git
   log --oneline HEAD..origin/main` prints nothing. Merge nothing else. PR #22 stays
   unmerged: its files are numbered 0036 and 0039.
6. **Verify the Vercel production deployment**: Ready, on the merge commit. Rollback
   target is the deployment live before it (`dpl_2qGU2Dmv2Qzf6M1C1bMRt9prwGGD` on
   27 November 2026; confirm on the day).
7. **Smoke test** on `https://app.clearadvance.eu`, signed in as a platform admin,
   read-only: login; `/admin`; one clinic dashboard and one lead; `/marketing`;
   Treatment playbooks → Invisalign → Angles; Marketing intelligence; Competitor
   intelligence. Delivery: `select count(*) filter (where status_code = 200), count(*)
   from net._http_response where created > now() - interval '10 minutes'` shows every call
   at 200. Vercel runtime errors show nothing new. A clinic user still gets 404 on
   `/marketing`.
8. **Load the library, once**, by an authorised administrator: Treatment playbooks →
   **Load / update master library**. Expected message: "Added 19 items, 12 angles,
   25 concepts, 50 hooks, 93 knowledge, 11 research. Nothing that was already there was
   changed." and "Attached the structured description to 12 existing angle(s) and the
   classification to 36 concept(s); no wording was changed." A second press: "The library
   is up to date".
9. **Verify counts and inheritance.**
   ```sql
   select (select count(*) from mkt_angles) angles, (select count(*) from mkt_concepts) concepts,
          (select count(*) from mkt_hooks) hooks, (select count(*) from mkt_playbook_items) items,
          (select count(*) from mkt_knowledge) knowledge, (select count(*) from mkt_research) research,
          (select count(*) from mkt_playbooks) playbooks, (select count(*) from mkt_prompts) prompts;
   -- 75 | 163 | 327 | 221 | 138 | 11 | 9 | 14   (before: 63 | 138 | 277 | 202 | 45 | 0 | 9 | 14)
   select count(*) filter (where status = 'approved') approved, count(*) filter (where provenance is not null and status = 'draft') new_drafts from mkt_knowledge;
   -- approved unchanged from before the load | 93
   select count(*) from mkt_angles where code ~ '^INV-A' and data <> '{}'::jsonb;        -- 24
   select count(*) from mkt_concepts where code ~ '^INV-A' and taxonomy <> '{}'::jsonb;  -- 61
   select count(*) from mkt_angles where code ~ '^INV-A(1[3-9]|2[0-4])$' and review_state = 'needs_review';  -- 12
   select code, status, onboarding_step, cardinality(verified_facts) from mkt_clients order by code;  -- as before the load
   select (select count(*) from mkt_client_treatments) pinned, (select count(*) from mkt_client_overrides) overrides,
          (select max(published_version) from mkt_playbooks) published;                   -- as before the load
   ```
   In the workspace: a client's Invisalign treatment, once a person assigns it, shows the
   new angles; concepts that need an unverified fact read "requires review".
10. **Confirm nothing was started.**
    ```sql
    select (select count(*) from mkt_campaigns) campaigns, (select count(*) from mkt_experiments) experiments,
           (select count(*) from mkt_briefs) briefs, (select count(*) from mkt_tasks) tasks,
           (select count(*) from mkt_notifications) notifications, (select count(*) from mkt_assets) assets,
           (select count(*) from mkt_sync_runs) sync_runs, (select count(*) from mkt_generation_jobs) generations;
    select jobname from cron.job order by 1;                     -- clear-advance-delivery only
    select action, count(*) from mkt_activity where created_at > now() - interval '1 hour' group by 1;
    ```
    Every count equal to its value before the load (all zero on 27 November 2026). The
    activity log shows `library.seeded` and `library.enriched` and nothing else from the
    load. No e-mail, follow-up or newsletter is sent by any of this: no sending switch is
    touched.

**To undo.** Code: revert the merge commit. Rows: delete by code (`INV-A13` to `INV-A24`
with their concepts and hooks, the 19 audience items, the `K-INV`, `K-EUR`, `K-CPT`,
`K-FUN`, `K-MET`, `K-CPL` items, `K-AND-20` to `K-AND-30`, the 11 research records by
Library id). Columns: `alter table … drop column` for the four, then `migration repair
--status reverted 0040 --remote`. No existing row depends on any of it. Existing data
damaged: only the export from step 1.

## 8. Tests

`tests/marketing-intelligence.test.mts`: the content is complete, structured, unapproved
and honestly sourced; the taxonomy tells a cosmetic change from a different idea; loading
onto the release-day library adds what is new and leaves every existing angle, concept,
hook, item, knowledge item, playbook, client, pinned version, override, setting and
automation identical, with no experiment, campaign, brief, asset, opportunity, task or
notification created; the new columns are agency-only.

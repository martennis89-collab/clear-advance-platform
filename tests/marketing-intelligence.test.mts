import assert from 'node:assert/strict'
import test from 'node:test'
import { B2B, CONTENT, INTELLIGENCE, INVISALIGN, INVISALIGN_LIBRARY, KNOWLEDGE, PROMPTS, STARTERS } from '../lib/marketing/content/index.ts'
import { ANGLE_DATA, CONCEPT_TAXONOMY, INV_ANGLES, INV_ITEMS } from '../lib/marketing/content/invisalign-library.ts'
import { assignTreatment, enrichLibrary, seedLibrary, type SeedContent } from '../lib/marketing/service.ts'
import { ANGLE_FAMILIES, CTA_TYPES, FUNNEL_STAGES, OFFER_TYPES, PROOF_TYPES, PROVENANCE, STORY_TYPES, VISUAL_TREATMENTS, classify, compareConcepts, countDistinct, type ConceptTaxonomy } from '../lib/marketing/taxonomy.ts'
import { FORMATS, KNOWLEDGE_CATEGORIES } from '../lib/marketing/types.ts'
import { withTerminology } from '../lib/marketing/terminology.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, mktClient, type Database } from './marketing-harness.mts'

/**
 * The Invisalign intelligence library and the creative-diversity taxonomy.
 *
 * Two questions. Is the content what it says it is: structured, sourced
 * honestly, unapproved, complete? And does loading it onto a library that is
 * already in use - which is production's situation - add what is new and leave
 * everything that was there exactly as it was, while selecting, ranking and
 * starting nothing?
 */

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const n = async (db: Database, table: string) => (await one<{ n: number }>(db, `select count(*)::int as n from public.${table}`)).n

/** The library exactly as it was loaded into production on release day. */
const RELEASE: SeedContent = { ...CONTENT, playbooks: [INVISALIGN, ...STARTERS, B2B].map(withTerminology), knowledge: KNOWLEDGE, prompts: PROMPTS }

// ------------------------------------------------------------------ content
test('every Invisalign angle is described, belongs to a family, and the thirty-six topics each have exactly one home', () => {
  const angles = INVISALIGN_LIBRARY.angles
  assert.equal(angles.length, 24)
  assert.deepEqual(angles.map((a) => a.code), Array.from({ length: 24 }, (_, i) => `INV-A${String(i + 1).padStart(2, '0')}`))
  const knowledge = new Set(CONTENT.knowledge.map((k) => k.code))
  const codes = new Set([...angles.map((a) => a.code), ...angles.flatMap((a) => a.concepts.map((c) => c.code))])
  const topics: number[] = []
  for (const a of angles) {
    const d = ANGLE_DATA[a.code]
    assert.ok(d, `${a.code} has no description`)
    assert.deepEqual(a.data, d, `${a.code} carries its description`)
    assert.ok(d.family && d.family in ANGLE_FAMILIES, `${a.code} family`)
    for (const field of ['question', 'rationale', 'proof', 'clinical', 'landing', 'compliance'] as const) assert.ok((d[field] ?? '').length > 15, `${a.code} ${field}`)
    assert.ok(['emotional', 'rational', 'both'].includes(d.mechanism ?? ''), `${a.code} mechanism`)
    assert.ok(d.formats?.length && d.formats.every((f) => f in FORMATS), `${a.code} formats`)
    assert.ok(d.structures?.length, `${a.code} structures`)
    assert.ok(d.funnel?.length && d.funnel.every((s) => s in FUNNEL_STAGES), `${a.code} funnel`)
    assert.ok(d.cta?.length && d.cta.every((c) => c in CTA_TYPES), `${a.code} cta`)
    assert.ok(d.sources?.length, `${a.code} sources`)
    for (const s of d.sources ?? []) assert.ok(knowledge.has(s), `${a.code} cites ${s}, which does not exist`)
    for (const r of d.related ?? []) assert.ok(codes.has(r) && r !== a.code, `${a.code} related ${r}`)
    topics.push(...(d.covers ?? []))
  }
  assert.deepEqual([...topics].sort((x, y) => x - y), Array.from({ length: 36 }, (_, i) => i + 1), 'each of the 36 topics is covered once')
  assert.deepEqual(Object.keys(ANGLE_DATA).sort(), angles.map((a) => a.code).sort(), 'no description without an angle')
})

test('what was added is unreviewed and unranked, and the twelve agency angles are untouched', () => {
  assert.deepEqual(INVISALIGN.angles.map((a) => a.code), Array.from({ length: 12 }, (_, i) => `INV-A${String(i + 1).padStart(2, '0')}`))
  for (const a of INV_ANGLES) {
    assert.ok(!a.reviewed, `${a.code} must not be reviewed`)
    assert.ok(a.concepts.length >= 2, a.code)
    assert.equal(a.concepts[0].hooks[0].text, a.example_hook, `${a.code} example hook leads its first concept`)
  }
  assert.ok(INV_ITEMS.every((i) => !i.reviewed))
  // The position of an angle is where it was written, after everything that existed: nothing is moved ahead of anything.
  const priorities = INVISALIGN_LIBRARY.angles.map((a) => a.priority!)
  assert.deepEqual(priorities, [...priorities].sort((x, y) => x - y))
  assert.deepEqual(INV_ANGLES.map((a) => a.priority), INV_ANGLES.map((_, i) => 130 + i * 10))
  // The first twelve are the same objects' content: code, title, copy.
  const pick = (a: (typeof INVISALIGN.angles)[number]) => ({ code: a.code, title: a.title, hook: a.example_hook, concepts: a.concepts.map((c) => [c.code, c.title, c.primary_text, c.hooks.map((h) => h.text)]) })
  assert.deepEqual(INVISALIGN_LIBRARY.angles.slice(0, 12).map(pick), INVISALIGN.angles.map(pick))
  // Parents are addressed wherever a child or teenager is concerned, and such angles wait for the clinic to treat them.
  assert.ok(INV_ANGLES.find((a) => a.code === 'INV-A16')!.requires!.includes('teens'))
  assert.ok(INV_ANGLES.find((a) => a.code === 'INV-A20')!.requires!.includes('patient_consent'))
})

test('every Invisalign concept is classified on the taxonomy, with values from the vocabularies', () => {
  const all = INVISALIGN_LIBRARY.angles.flatMap((a) => a.concepts)
  assert.equal(all.length, 61)
  assert.deepEqual(Object.keys(CONCEPT_TAXONOMY).sort(), all.map((c) => c.code).sort())
  for (const c of all) {
    const t = CONCEPT_TAXONOMY[c.code]
    assert.deepEqual(c.taxonomy, t, c.code)
    assert.ok(t.offer! in OFFER_TYPES, `${c.code} offer`)
    assert.ok(t.proof! in PROOF_TYPES, `${c.code} proof`)
    assert.ok(t.story! in STORY_TYPES, `${c.code} story`)
    assert.ok(t.visual! in VISUAL_TREATMENTS, `${c.code} visual`)
    assert.ok(t.cta! in CTA_TYPES, `${c.code} cta`)
    assert.ok(t.funnel?.length && t.funnel.every((s) => s in FUNNEL_STAGES), `${c.code} funnel`)
    assert.ok((t.message ?? '').length > 15, `${c.code} message`)
  }
  // No two concepts under one angle say the same thing.
  for (const a of INVISALIGN_LIBRARY.angles) {
    const messages = a.concepts.map((c) => CONCEPT_TAXONOMY[c.code].message)
    assert.equal(new Set(messages).size, messages.length, `${a.code} repeats a message`)
  }
})

test('intelligence records are drafts that say what they are and where they came from', () => {
  const categories: readonly string[] = KNOWLEDGE_CATEGORIES
  const allowedHosts = ['www.globenewswire.com', 'www.businesswire.com', 'invisalign.eu', 'www.invisalign.com', 'www.marketingdive.com', 'engineering.fb.com']
  for (const k of INTELLIGENCE) {
    assert.ok(!k.approved, `${k.code} must load as a draft`)
    assert.ok(k.provenance && k.provenance in PROVENANCE, `${k.code} provenance`)
    assert.ok(categories.includes(k.category), `${k.code} category`)
    assert.ok(k.tags?.length, `${k.code} tags`)
    // Structured, not dumped: paragraphs or lists, and no paragraph longer than a screen.
    for (const para of k.body.split('\n')) assert.ok(para.length < 1300, `${k.code} has an unbroken block of ${para.length} characters`)
    if (k.source_url) {
      assert.ok(allowedHosts.includes(new URL(k.source_url).host), `${k.code} links to ${k.source_url}`)
      assert.ok(k.source, `${k.code} names its source`)
      assert.notEqual(k.confidence, 'high', `${k.code}: an unread source cannot be high confidence`)
      assert.match(k.body, /not opened|could not be opened|could NOT be located|not found|not read/i, `${k.code} must say the page was not read`)
    }
    // A statement attributed to Meta or the brand is never ours, and ours is never attributed to them.
    if (k.evidence_class === 'official_documentation') assert.equal(k.provenance, 'platform_official', k.code)
    if (k.provenance === 'clearadvance_interpretation' || k.provenance === 'hypothesis') assert.equal(k.evidence_class, 'internal_hypothesis', k.code)
  }
  const by = (p: string) => INTELLIGENCE.filter((k) => k.provenance === p).length
  for (const p of ['official_brand', 'official_corporate', 'third_party_archive', 'platform_official', 'external_practitioner', 'clearadvance_interpretation', 'hypothesis']) assert.ok(by(p) >= 1, `no record with provenance ${p}`)
  // The four positioning dimensions are four separate, findable records.
  for (const d of ['emotional_promise', 'rational_justification', 'clinical_delivery', 'clinic_differentiation']) {
    assert.equal(INTELLIGENCE.filter((k) => k.tags?.includes(`dimension:${d}`)).length, 1, d)
  }
  // Andromeda: nothing claims a number or a guarantee as Meta's.
  const andromeda = INTELLIGENCE.filter((k) => k.code.startsWith('K-AND-'))
  assert.equal(andromeda.length, 10)
  for (const k of andromeda.filter((x) => x.provenance === 'platform_official')) assert.doesNotMatch(k.body, /Meta (requires|mandates)|must run \d+/i, k.code)
  assert.match(andromeda.find((k) => k.code === 'K-AND-24')!.body, /never said: that Meta publishes a required number of creatives, and that Andromeda guarantees/)
  // What we were asked to hold and do not is said, not invented.
  assert.match(INTELLIGENCE.find((k) => k.code === 'K-INV-29')!.body, /NOT in this library/)
  // Pending reviews are marked as pending.
  for (const code of ['K-CPL-01', 'K-CPL-02', 'K-CPL-07', 'K-CPL-08']) assert.match(INTELLIGENCE.find((k) => k.code === code)!.body, /PENDING/, code)
})

// ----------------------------------------------------------------- taxonomy
test('a cosmetic change is not a new concept, a format change is tracked separately, and a different idea is distinct', () => {
  const taxonomy: ConceptTaxonomy = { offer: 'consultation', proof: 'none', story: 'statement', visual: 'typographic', cta: 'book_consultation', funnel: ['information'], message: 'Aligners draw less attention.' }
  const base = { id: 'a', personas: [] as string[], motivations: ['M03'], objections: ['O05'], formats: ['static_4x5'], awareness: [3], cta: null, iteration_of: null as string | null, taxonomy }
  const angle = { code: 'INV-A14', data: { family: 'life' } }
  const a = { ...classify(base, angle), id: 'a' }
  assert.equal(a.family, 'life')
  assert.equal(a.angle, 'INV-A14')

  // Same idea, new colour or wording: nothing in the classification changes.
  const recoloured = { ...classify({ ...base, id: 'b' }, angle), id: 'b' }
  assert.equal(compareConcepts(a, recoloured).relation, 'same')
  // Declared as a reworking: an iteration whatever else differs.
  const iteration = { ...classify({ ...base, id: 'c', iteration_of: 'a', taxonomy: { ...base.taxonomy, message: 'A reworded line.' } }, angle), id: 'c' }
  assert.equal(compareConcepts(iteration, a).relation, 'iteration')
  assert.equal(compareConcepts(a, iteration).relation, 'iteration')
  // The same idea as a video: a format variation, not a concept.
  const video = { ...classify({ ...base, id: 'd', formats: ['video_9x16'], taxonomy: { ...base.taxonomy, visual: 'lifestyle_portrait' } }, angle), id: 'd' }
  assert.deepEqual(compareConcepts(a, video), { relation: 'format_variation', differs: [] })
  // A different proof mechanism and story: a different concept, and it says why.
  const other = { ...classify({ ...base, id: 'e', objections: ['O11'], taxonomy: { ...base.taxonomy, proof: 'clinician_explanation', story: 'doctor_to_camera', message: 'A clinician explains what is visible.' } }, angle), id: 'e' }
  assert.deepEqual(compareConcepts(a, other), { relation: 'distinct', differs: ['objection', 'message', 'proof', 'story'] })
  // Nobody classified it: it cannot be called distinct.
  const bare = { ...classify({ id: 'f', personas: [], motivations: [], objections: [], formats: ['carousel'], awareness: [], cta: null }, null), id: 'f' }
  assert.equal(compareConcepts(a, bare).relation, 'unclassified')

  assert.deepEqual(countDistinct([a, recoloured, iteration, video, other]), { distinct: 2, folded: 3, unclassified: 0 })
})

// ----------------------------------------------------------------- database
test('loading the new library onto the release-day library adds what is new and changes nothing that was there', async () => {
  const db = await database()
  const admin = await user(db, true)
  const me = as(db, admin)

  // Production's state: the release-day library, with a client working from it and some edits made since.
  const first = await seedLibrary(me, RELEASE)
  assert.deepEqual({ angles: first.angles, concepts: first.concepts, hooks: first.hooks, knowledge: first.knowledge, items: first.items }, { angles: 63, concepts: 138, hooks: 277, knowledge: 45, items: 202 })
  const inv = await one<{ id: string; treatment_id: string }>(db, `select p.id, p.treatment_id from public.mkt_playbooks p join public.mkt_treatments t on t.id = p.treatment_id where t.code = 'INV'`)
  const client = await mktClient(db, { name: 'Clinic with overrides' })
  const ct = await assignTreatment(me, client.id, inv.treatment_id, '2026-11-27')
  const a01 = await one<{ id: string }>(db, `select id from public.mkt_angles where code = 'INV-A01'`)
  await db.query(`insert into public.mkt_client_overrides (client_treatment_id, entity_type, entity_id, applicability, applicability_reason) values ($1, 'angle', $2, 'not_applicable', 'The clinic decided against it')`, [ct.id, a01.id])
  // Someone edited a concept and described one angle by hand.
  await db.query(`update public.mkt_concepts set title = 'Edited by the director' where code = 'INV-A01-C01'`)
  await db.query(`update public.mkt_angles set data = '{"family":"trust","question":"Written by a person"}'::jsonb where code = 'INV-A02'`)

  const snapshot = async () => ({
    angles: await rows(db, `select code, title, motivation, description, example_hook, restrictions, awareness, requires, priority, review_state, archived from public.mkt_angles where code !~ '^INV-A(1[3-9]|2[0-4])' order by code`),
    concepts: await rows(db, `select code, title, idea, visual, formats, primary_text, headline, cta, restrictions, hypothesis, landing, production, personas, motivations, objections, awareness, requires, review_state, iteration_of from public.mkt_concepts where code !~ '^INV-A(1[3-9]|2[0-4])' order by code`),
    hooks: await rows(db, `select c.code, h.short_code, h.text, h.review_state from public.mkt_hooks h join public.mkt_concepts c on c.id = h.concept_id where c.code !~ '^INV-A(1[3-9]|2[0-4])' order by 1, 2`),
    items: await rows(db, `select playbook_id, kind, code, title, body, data, review_state, sort from public.mkt_playbook_items where not (playbook_id = $1 and code = any($2::text[])) order by playbook_id, kind, code`, [inv.id, INV_ITEMS.map((i) => i.code)]),
    knowledge: await rows(db, `select code, title, body, category, evidence_class, confidence, status, version, provenance from public.mkt_knowledge where code = any($1::text[]) order by code`, [KNOWLEDGE.map((k) => k.code)]),
    playbooks: await rows(db, `select id, title, sections, maturity, published_version, status from public.mkt_playbooks order by id`),
    clients: await rows(db, `select * from public.mkt_clients order by id`),
    pinned: await rows(db, `select * from public.mkt_client_treatments order by id`),
    overrides: await rows(db, `select * from public.mkt_client_overrides order by id`),
    settings: await rows(db, `select * from public.mkt_settings`),
    automations: await rows(db, `select * from public.mkt_automations order by code`),
  })
  const before = await snapshot()
  const untouched = ['mkt_experiments', 'mkt_experiment_variants', 'mkt_campaigns', 'mkt_ads', 'mkt_briefs', 'mkt_assets', 'mkt_opportunities', 'mkt_offers', 'mkt_performance', 'mkt_research', 'mkt_generation_jobs', 'mkt_sync_runs', 'mkt_learnings', 'mkt_notifications', 'mkt_tasks']
  const countsBefore = Object.fromEntries(await Promise.all(untouched.map(async (t) => [t, await n(db, t)])))

  // The update.
  const added = await seedLibrary(me, CONTENT)
  assert.deepEqual(added, { treatments: 0, playbooks: 0, items: INV_ITEMS.length, angles: 12, concepts: 25, hooks: 50, knowledge: INTELLIGENCE.length, prompts: 0 })
  const enriched = await enrichLibrary(me, CONTENT)
  // Eleven of the twelve existing angles were undescribed (INV-A02 was described by a person and is left); all 36 existing concepts were unclassified.
  assert.deepEqual(enriched, { angles: 11, concepts: 36 })

  // Everything that existed is exactly as it was: copy, review state, order, the client, its pinned version and its override.
  assert.deepEqual(await snapshot(), before)
  assert.deepEqual((await one<{ data: unknown }>(db, `select data from public.mkt_angles where code = 'INV-A02'`)).data, { family: 'trust', question: 'Written by a person' })
  assert.equal((await one<{ title: string }>(db, `select title from public.mkt_concepts where code = 'INV-A01-C01'`)).title, 'Edited by the director')

  // What is new is there, unreviewed, and structured.
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_angles where playbook_id = $1`, [inv.id])).n, 24)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_angles where playbook_id = $1 and data <> '{}'::jsonb`, [inv.id])).n, 24)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_concepts where playbook_id = $1 and taxonomy <> '{}'::jsonb`, [inv.id])).n, 61)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_angles where code ~ '^INV-A(1[3-9]|2[0-4])$' and review_state = 'needs_review'`)).n, 12)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_concepts where code ~ '^INV-A(1[3-9]|2[0-4])-' and review_state = 'needs_review'`)).n, 25)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_knowledge where code = any($1::text[]) and status = 'draft' and approved_by is null and provenance is not null`, [INTELLIGENCE.map((k) => k.code)])).n, INTELLIGENCE.length)
  // Wording that names the brand or the specialist title is held until the clinic has verified the fact.
  const held = await one<{ requires: string[] }>(db, `select requires from public.mkt_concepts where code = 'INV-A20-C01'`)
  assert.ok(held.requires.includes('patient_consent'))

  // Nothing was selected, ranked, planned, started or published by the update.
  assert.deepEqual(Object.fromEntries(await Promise.all(untouched.map(async (t) => [t, await n(db, t)]))), countsBefore)
  assert.deepEqual(await rows(db, `select action from public.mkt_activity where action not in ('library.seeded', 'library.enriched', 'library.guards_applied') and created_at > now() - interval '1 minute' and action not like 'client.%' and action not like 'treatment.%' and action not like 'playbook.%'`), [])
  // The client is not moved to anything: its pinned version is what it was, and the master was not published.
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [inv.id])).published_version, (before.playbooks.find((p) => (p as { id: string }).id === inv.id) as { published_version: number }).published_version)

  // A second run adds and changes nothing.
  assert.deepEqual(await seedLibrary(me, CONTENT), { treatments: 0, playbooks: 0, items: 0, angles: 0, concepts: 0, hooks: 0, knowledge: 0, prompts: 0 })
  assert.deepEqual(await enrichLibrary(me, CONTENT), { angles: 0, concepts: 0 })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'library.enriched'`)).n, 1)
})

test('the structured columns are agency-only like the tables they sit on, and a concept cannot be its own parent', async () => {
  const db = await database()
  const admin = await user(db, true)
  await seedLibrary(as(db, admin), CONTENT)
  // A person with no marketing role and no admin flag reads none of it.
  const outsider = as(db, await user(db))
  for (const [table, columns] of [['mkt_angles', 'code, data'], ['mkt_concepts', 'code, taxonomy, iteration_of'], ['mkt_knowledge', 'code, provenance']] as const) {
    const { data } = await outsider.from(table).select(columns)
    assert.deepEqual(data ?? [], [], `${table} is readable by someone who is not marketing staff`)
  }
  const c = await one<{ id: string }>(db, `select id from public.mkt_concepts where code = 'INV-A14-C01'`)
  await assert.rejects(db.query(`update public.mkt_concepts set iteration_of = id where id = $1`, [c.id]), /mkt_concepts_not_own_parent/)
  await assert.rejects(db.query(`update public.mkt_knowledge set provenance = 'made_up' where code = 'K-INV-01'`), /mkt_knowledge_provenance_check/)
})

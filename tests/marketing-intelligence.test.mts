import assert from 'node:assert/strict'
import test from 'node:test'
import { B2B, CONTENT, INTELLIGENCE, INVISALIGN, INVISALIGN_LIBRARY, KNOWLEDGE, PROMPTS, RESEARCH, STARTERS } from '../lib/marketing/content/index.ts'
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
const RELEASE: SeedContent = { ...CONTENT, playbooks: [INVISALIGN, ...STARTERS, B2B].map(withTerminology), knowledge: KNOWLEDGE, prompts: PROMPTS, research: undefined }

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
  const all = new Set(CONTENT.knowledge.map((k) => k.code))
  const angleCodes = new Set(INVISALIGN_LIBRARY.angles.map((a) => a.code))
  const allowedHosts = ['www.globenewswire.com', 'www.invisalign.eu', 'www.marketingdive.com', 'engineering.fb.com', 'investor.aligntech.com', 'ads.tiktok.com', 'device.report']
  const checks = { 'source:read': /^Read from the source page on 27 November 2026/, 'source:supplied': /^The source address and the account of what it says were supplied by Martin/, 'source:search_only': /not opened|was not found by search|not read/ }
  for (const k of INTELLIGENCE) {
    assert.ok(!k.approved, `${k.code} must load as a draft`)
    assert.ok(k.provenance && k.provenance in PROVENANCE, `${k.code} provenance`)
    assert.ok(categories.includes(k.category), `${k.code} category`)
    assert.ok(k.tags?.length, `${k.code} tags`)
    // Structured, not dumped: paragraphs or lists, and no paragraph longer than a screen.
    for (const para of k.body.split('\n')) assert.ok(para.length < 1300, `${k.code} has an unbroken block of ${para.length} characters`)
    for (const r of k.related ?? []) assert.ok(all.has(r), `${k.code} relates to ${r}, which does not exist`)
    // How far a source was checked is stated once, as a tag, and the body opens by saying the same.
    const check = (k.tags ?? []).filter((t) => t in checks) as (keyof typeof checks)[]
    if (k.source_url) {
      assert.ok(allowedHosts.includes(new URL(k.source_url).host), `${k.code} links to ${k.source_url}`)
      assert.ok(k.source, `${k.code} names its source`)
      assert.notEqual(k.confidence, 'high', `${k.code}: nothing unchecked by a person is high confidence`)
      assert.equal(check.length, 1, `${k.code} must say how far its source was checked`)
      assert.match(k.body, checks[check[0]], `${k.code} body does not match its ${check[0]} tag`)
      // Only what was actually opened may be called read.
      if (check[0] === 'source:read') assert.ok(['engineering.fb.com', 'www.invisalign.eu', 'ads.tiktok.com'].includes(new URL(k.source_url).host), `${k.code} claims a page was read on a host that refused access`)
      if (['investor.aligntech.com', 'device.report'].includes(new URL(k.source_url).host)) assert.equal(check[0], 'source:supplied', k.code)
    }
    // An angle named in a tag exists.
    for (const t of (k.tags ?? []).filter((x) => x.startsWith('angle:'))) assert.ok(angleCodes.has(t.slice(6).toUpperCase()), `${k.code} tag ${t}`)
    // A statement attributed to Meta or the brand is never ours, and ours is never attributed to them.
    if (k.evidence_class === 'official_documentation') assert.equal(k.provenance, 'platform_official', k.code)
    if (k.provenance === 'clearadvance_interpretation' || k.provenance === 'hypothesis') assert.equal(k.evidence_class, 'internal_hypothesis', k.code)
  }
  const by = (p: string) => INTELLIGENCE.filter((k) => k.provenance === p).length
  for (const p of ['official_brand', 'official_corporate', 'published_case_study', 'third_party_archive', 'platform_official', 'external_practitioner', 'clearadvance_interpretation', 'hypothesis']) assert.ok(by(p) >= 1, `no record with provenance ${p}`)
  // The four positioning dimensions are four separate, findable records.
  for (const d of ['emotional_promise', 'rational_justification', 'clinical_delivery', 'clinic_differentiation']) {
    assert.equal(INTELLIGENCE.filter((k) => k.tags?.includes(`dimension:${d}`) && k.provenance === 'clearadvance_interpretation').length, 1, d)
  }
  // The brand's European site: eleven records, read, each official-brand, each with our reading kept apart.
  const eur = INTELLIGENCE.filter((k) => k.code.startsWith('K-EUR-'))
  assert.equal(eur.length, 11)
  for (const k of eur) {
    assert.equal(k.provenance, 'official_brand', k.code)
    assert.ok(k.tags!.includes('source:read') && k.tags!.includes('invisalign_eu'), k.code)
    assert.match(k.body, /ClearAdvance reading:/, `${k.code} must keep our reading apart from what the page says`)
    assert.ok(k.tags!.some((t) => t.startsWith('angle:')), `${k.code} is linked to no angle`)
  }
  // Brand claims are recorded as the brand's, with the rule against reusing them; the figures themselves are not in the library.
  const results = eur.find((k) => k.code === 'K-EUR-11')!
  assert.match(results.body, /No time-to-result figure, comparison with braces or other aligners, or superiority statement taken from the brand/)
  for (const k of INTELLIGENCE.filter((x) => x.provenance === 'official_brand')) assert.doesNotMatch(k.body, /\b6 months\b|22 million|\b80%|4\.5 million/, `${k.code} repeats a brand figure`)
  // Andromeda: nothing claims a number or a guarantee as Meta's.
  const andromeda = INTELLIGENCE.filter((k) => k.code.startsWith('K-AND-'))
  assert.equal(andromeda.length, 11)
  // Meta's two posts are primary sources that were read; what third parties report is not filed as Meta's.
  const meta = andromeda.filter((k) => k.provenance === 'platform_official')
  assert.deepEqual(meta.map((k) => k.code), ['K-AND-20', 'K-AND-21'])
  for (const k of meta) { assert.ok(k.tags!.includes('source:read') && k.tags!.includes('meta_documented'), k.code); assert.match(k.body, /What the post does not state/, k.code) }
  assert.equal(meta[1].source_url, 'https://engineering.fb.com/2026/10/28/ml-applications/meta-andromeda-next-gen-ads-retrieval-gpu-co-design/')
  assert.match(meta[1].body, /Meta's own aggregate measurement[\s\S]*not a forecast for any advertiser/)
  assert.ok(!andromeda.find((k) => k.code === 'K-AND-22')!.tags!.includes('meta_documented'))
  // The sixteen rules are not duplicated: one item maps each of them, and no new item restates one.
  const mapping = andromeda.find((k) => k.code === 'K-AND-30')!
  for (let i = 1; i <= 16; i++) assert.ok(mapping.body.includes(`K-AND-${String(i).padStart(2, '0')}`), `rule ${i} is not mapped`)
  assert.equal(KNOWLEDGE.filter((k) => /^K-AND-(0[1-9]|1[0-6])$/.test(k.code)).length, 16)
  // The case study is history, and does not move the funnel onto a platform's form.
  const quiz = INTELLIGENCE.find((k) => k.code === 'K-INV-30')!
  assert.equal(quiz.provenance, 'published_case_study')
  assert.match(quiz.body, /Not a prediction, not a benchmark, not a guarantee/)
  assert.match(quiz.body, /That decision stands/)
  // SHIFT Happens is a US example and says so.
  assert.deepEqual(INTELLIGENCE.find((k) => k.code === 'K-INV-22')!.markets, ['US'])
  assert.match(INTELLIGENCE.find((k) => k.code === 'K-INV-22')!.body, /not evidence about Bulgaria/)
  for (const k of andromeda.filter((x) => x.provenance === 'platform_official')) assert.doesNotMatch(k.body, /Meta (requires|mandates)|must run \d+/i, k.code)
  assert.match(andromeda.find((k) => k.code === 'K-AND-24')!.body, /never said: that Meta publishes a required number of creatives, and that Andromeda guarantees/)
  // What we were asked to hold and do not is said, not invented.
  assert.match(INTELLIGENCE.find((k) => k.code === 'K-INV-28')!.body, /Nothing is asserted here/)
  assert.match(INTELLIGENCE.find((k) => k.code === 'K-INV-29')!.body, /not independently reverified/)
  // Pending reviews are marked as pending.
  for (const code of ['K-CPL-01', 'K-CPL-02', 'K-CPL-07', 'K-CPL-08', 'K-CPL-10', 'K-EUR-11']) assert.match(INTELLIGENCE.find((k) => k.code === code)!.body, /PENDING/, code)
})

test('observed advertising is recorded as the worksheet has it: eleven records, every field kept, nothing added, each tied to angles that exist', () => {
  // Market, advertiser, ad start, angle, CTA, Library id: the "Live ads" worksheet as supplied.
  const sheet: [string, string, string, string, string, string][] = [
    ['Bulgaria', 'Medical Dent Ortho', '2026-11-13', 'Price transparency', 'See details', '2180941922811212'],
    ['Bulgaria', 'Medical Dent Ortho', '2026-11-13', 'Price transparency', 'Online booking mentioned', '1497268142257922'],
    ['Bulgaria', 'Kobakova Dental & Beauty', '2026-11-11', 'Paid first visit', 'Learn more / contact form', '1677309610770881'],
    ['Bulgaria', 'Dental Vision by Dr Shiekova', '2026-04-23', 'Treatment comparison', 'Sign up', '3139750109553452'],
    ['Bulgaria', 'Charani Clinic', '2026-10-16', 'Parent education', 'Learn more / clinic website', '1080732701546498'],
    ['Bulgaria', 'Aligner Center Dr Misova', '2026-11-20', 'Clinician experience', 'Telephone in copy', '1557186406171510'],
    ['Bulgaria', 'Anton Petev Dental Center', '2026-10-25', 'Local access', 'Five-question quiz / free telephone consultation', '1718946359793760'],
    ['Romania', 'Northo', '2026-07-16', 'Everyday convenience', 'Learn more / orthodontics page', '1556438895976053'],
    ['Romania', 'Northo', '2026-06-26', 'Clinician experience', 'Learn more / Invisalign page', '2244735269608980'],
    ['Romania', 'Northo', '2026-06-29', 'Function and hygiene', 'Sign up', '1641262803639943'],
    ['United Kingdom', 'Banning Dental & Skin Clinique', '2026-09-29', 'Inclusive package', 'Learn more', '1468314728534227'],
  ]
  assert.deepEqual(RESEARCH.map((r) => [r.country, r.advertiser, r.started, r.angle_note, r.cta, r.external_ad_id]), sheet)
  // The offers and creative details, where the worksheet gives them.
  const by = (id: string) => RESEARCH.find((r) => r.external_ad_id === id)!
  assert.match(by('2180941922811212').offer!, /€3,300 and €3,900 packages, three instalments or a full-payment discount; free consultation with 3D scan and simulation/)
  assert.match(by('1497268142257922').offer!, /€3,300 and €3,900/); assert.equal(by('1497268142257922').visual_note, '45-second video version of the same offer.')
  assert.match(by('1677309610770881').offer!, /€35 examination, previously €70, promotion through 30 November; panoramic X-ray required; suitability explanation/)
  assert.match(by('1557186406171510').offer!, /Free consultation; clinician case volume and Invisalign provider status mentioned/)
  assert.match(by('1468314728534227').offer!, /£2,700 package with refinements, whitening and retainers; free consultation, scan and X-rays, at selected practices/)
  assert.deepEqual(['3139750109553452', '1080732701546498', '1556438895976053', '2244735269608980', '1641262803639943'].map((id) => by(id).visual_note!.match(/^\d+/)![0]), ['44', '60', '12', '52', '63'])
  const angles = new Map(INVISALIGN_LIBRARY.angles.map((a) => [a.code, a]))
  for (const r of RESEARCH) {
    assert.equal(r.platform, 'meta'); assert.equal(r.observed, '2026-11-25'); assert.equal(r.treatment, 'INV')
    assert.ok(r.started! < r.observed, `${r.external_ad_id} started before it was observed`)
    assert.equal(r.source_url, `https://www.facebook.com/ads/library/?id=${r.external_ad_id}`)
    assert.match(r.evidence, /"Live ads" worksheet of the workbook ClearAdvance_Meta_Ad_Research\.xlsx, observed on 25 November 2026/)
    assert.match(r.verification, /^Not independently reverified/)
    assert.match(r.limitations, /not known to be running now/)
    assert.match(r.limitations, /not evidence that it worked/)
    assert.match(r.limitations, /never attributed to, or proposed for, a client/)
    assert.ok(r.angles.length, r.external_ad_id)
    for (const code of r.angles) {
      assert.ok(angles.has(code), `${r.external_ad_id} relates to ${code}`)
      // The cross-reference runs both ways: the angle lists the advertisement.
      assert.ok(((angles.get(code)!.data as { research?: string[] }).research ?? []).includes(r.external_ad_id), `${code} does not list ${r.external_ad_id}`)
    }
  }
  // And no angle lists an advertisement that is not on file.
  const ids = new Set(RESEARCH.map((r) => r.external_ad_id))
  for (const a of INVISALIGN_LIBRARY.angles) for (const id of (a.data as { research?: string[] }).research ?? []) assert.ok(ids.has(id), `${a.code} lists ${id}`)
  // The client's own advertisement is a baseline note, not a competitor.
  const own = by('1718946359793760')
  assert.equal(own.kind, 'note'); assert.match(own.notes!, /^CLIENT BASELINE, not a competitor/)
  assert.ok(RESEARCH.filter((r) => r !== own).every((r) => r.kind === 'competitor_ad'))
  // A competitor's price lives in its research record and nowhere else: not in knowledge, an angle, a concept or a hook.
  const elsewhere = JSON.stringify([CONTENT.knowledge, CONTENT.playbooks])
  for (const figure of ['3,300', '3,900', '2,700', '€35', '€70']) assert.ok(!elsewhere.includes(figure), `a competitor's figure (${figure}) appears outside the research records`)
  // The other two worksheets are historical notes and documentation, and say they start nothing.
  const tests = INTELLIGENCE.find((k) => k.code === 'K-INV-31')!
  assert.match(tests.body, /Not experiments, not planned, not active, not prioritised/)
  for (const t of ['doctor-led walkthrough of the first visit', 'Price transparency and financing', 'iTero / 3D scanning']) assert.ok(tests.body.includes(t), t)
  const api = INTELLIGENCE.find((k) => k.code === 'K-INV-32')!
  assert.match(api.body, /no automated search runs/)
  assert.match(api.body, /What is NOT assumed: that the API version it names is still current/)
  assert.deepEqual(api.markets, ['BG', 'RO', 'ES'])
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
  const untouched = ['mkt_experiments', 'mkt_experiment_variants', 'mkt_campaigns', 'mkt_ads', 'mkt_briefs', 'mkt_assets', 'mkt_opportunities', 'mkt_offers', 'mkt_performance', 'mkt_generation_jobs', 'mkt_imports', 'mkt_reports', 'mkt_sync_runs', 'mkt_learnings', 'mkt_notifications', 'mkt_tasks']
  const countsBefore = Object.fromEntries(await Promise.all(untouched.map(async (t) => [t, await n(db, t)])))

  // The update.
  const added = await seedLibrary(me, CONTENT)
  assert.deepEqual(added, { treatments: 0, playbooks: 0, items: INV_ITEMS.length, angles: 12, concepts: 25, hooks: 50, knowledge: INTELLIGENCE.length, prompts: 0, research: 11 })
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

  // The observed advertising is on file as unreviewed research: ids kept, running state unknown, no copy, no concept made from it.
  const research = await rows<{ external_ad_id: string; status: string; active: boolean | null; copy: string | null; headline: string | null; cta: string | null; concept_id: string | null; first_seen: string | null; last_seen: string; source: string; analysis: Record<string, string>; country: string; kind: string }>(db, `select external_ad_id, status, active, copy, headline, cta, concept_id, first_seen::text, last_seen::text, source, analysis, country, kind from public.mkt_research order by external_ad_id`)
  assert.equal(research.length, 11)
  for (const r of research) {
    const seed = RESEARCH.find((x) => x.external_ad_id === r.external_ad_id)!
    assert.deepEqual([r.status, r.active, r.copy, r.headline, r.cta, r.concept_id, r.first_seen, r.last_seen, r.source], ['unreviewed', null, null, null, seed.cta, null, seed.started, '2026-11-25', 'import'], r.external_ad_id)
    assert.match(r.analysis.verification, /^Not independently reverified/)
    assert.match(r.analysis.related_angles, /^INV-A\d{2}/)
    assert.ok(!('relevance' in r.analysis) && !('by' in r.analysis), 'no analysis is attributed to anyone')
  }
  // A record someone already saved under the same Library id is left as it is and not doubled.
  await db.query(`update public.mkt_research set notes = 'Edited by a person', status = 'reviewed' where external_ad_id = '1468314728534227'`)

  // Nothing was selected, ranked, planned, started or published by the update.
  assert.deepEqual(Object.fromEntries(await Promise.all(untouched.map(async (t) => [t, await n(db, t)]))), countsBefore)
  assert.deepEqual(await rows(db, `select action from public.mkt_activity where action not in ('library.seeded', 'library.enriched', 'library.guards_applied') and created_at > now() - interval '1 minute' and action not like 'client.%' and action not like 'treatment.%' and action not like 'playbook.%'`), [])
  // The client is not moved to anything: its pinned version is what it was, and the master was not published.
  assert.equal((await one<{ published_version: number }>(db, `select published_version from public.mkt_playbooks where id = $1`, [inv.id])).published_version, (before.playbooks.find((p) => (p as { id: string }).id === inv.id) as { published_version: number }).published_version)

  // A second run adds and changes nothing.
  assert.deepEqual(await seedLibrary(me, CONTENT), { treatments: 0, playbooks: 0, items: 0, angles: 0, concepts: 0, hooks: 0, knowledge: 0, prompts: 0, research: 0 })
  assert.deepEqual(await enrichLibrary(me, CONTENT), { angles: 0, concepts: 0 })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'library.enriched'`)).n, 1)
  assert.equal(await n(db, 'mkt_research'), 11)
  assert.deepEqual(await one(db, `select notes, status from public.mkt_research where external_ad_id = '1468314728534227'`), { notes: 'Edited by a person', status: 'reviewed' })

  // Records loaded from the earlier, thinner notes are COMPLETED by a later load: empty fields are filled, nothing held is replaced.
  await db.query(`update public.mkt_research set first_seen = null, cta = null, visual_note = null, offer = 'As the earlier notes had it', analysis = analysis - 'verification' where external_ad_id in ('2244735269608980', '1468314728534227')`)
  // A record a person saved by hand under the same id, and one a person analysed, are theirs.
  await db.query(`update public.mkt_research set source = 'manual', cta = null where external_ad_id = '1556438895976053'`)
  await db.query(`update public.mkt_research set cta = null, analysis = analysis || '{"by":"person","strategic_idea":"Mine"}'::jsonb where external_ad_id = '1641262803639943'`)
  const again = await seedLibrary(me, CONTENT)
  assert.equal(again.research, 0); assert.equal(again.research_completed, 1)
  assert.deepEqual(await one(db, `select first_seen::text, cta, visual_note, offer, analysis->>'verification' as v from public.mkt_research where external_ad_id = '2244735269608980'`),
    { first_seen: '2026-06-26', cta: 'Learn more / Invisalign page', visual_note: '52-second orthodontist-led video.', offer: 'As the earlier notes had it', v: RESEARCH[0].verification })
  // Reviewed by a person, saved by a person, analysed by a person: none was written to.
  assert.deepEqual(await one(db, `select first_seen, cta, offer, status from public.mkt_research where external_ad_id = '1468314728534227'`), { first_seen: null, cta: null, offer: 'As the earlier notes had it', status: 'reviewed' })
  assert.equal((await one<{ cta: string | null }>(db, `select cta from public.mkt_research where external_ad_id = '1556438895976053'`)).cta, null)
  assert.equal((await one<{ cta: string | null }>(db, `select cta from public.mkt_research where external_ad_id = '1641262803639943'`)).cta, null)
  assert.equal(await n(db, 'mkt_research'), 11)
  assert.deepEqual(Object.fromEntries(await Promise.all(untouched.map(async (t) => [t, await n(db, t)]))), countsBefore)
  // No client row was written to at any point.
  assert.deepEqual((await snapshot()).clients, before.clients)
})

test('the structured columns are agency-only like the tables they sit on, and a concept cannot be its own parent', async () => {
  const db = await database()
  const admin = await user(db, true)
  await seedLibrary(as(db, admin), CONTENT)
  // A person with no marketing role and no admin flag reads none of it.
  const outsider = as(db, await user(db))
  for (const [table, columns] of [['mkt_angles', 'code, data'], ['mkt_concepts', 'code, taxonomy, iteration_of'], ['mkt_knowledge', 'code, provenance'], ['mkt_research', 'advertiser, external_ad_id']] as const) {
    const { data } = await outsider.from(table).select(columns)
    assert.deepEqual(data ?? [], [], `${table} is readable by someone who is not marketing staff`)
  }
  const c = await one<{ id: string }>(db, `select id from public.mkt_concepts where code = 'INV-A14-C01'`)
  await assert.rejects(db.query(`update public.mkt_concepts set iteration_of = id where id = $1`, [c.id]), /mkt_concepts_not_own_parent/)
  await assert.rejects(db.query(`update public.mkt_knowledge set provenance = 'made_up' where code = 'K-INV-01'`), /mkt_knowledge_provenance_check/)
})

// ------------------------------------------------------------------ screens
// No browser was available where this was written. These render the new panels
// to markup with the real content and run the list filters' own queries on the
// real migrations. They show the components and queries work; they are not a
// substitute for opening the pages.
test('the angle and concept panels render the library content, and the knowledge filters return the right records', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const { createElement } = await import('react')
  const { AngleDescription, ConceptClassification, FamilyTag } = await import('../components/marketing/classification.tsx')
  const db = await database()
  const me = as(db, await user(db, true))
  await seedLibrary(me, CONTENT)

  const { data: angle } = await me.from('mkt_angles').select('*').eq('code', 'INV-A07').single()
  const { data: knowledge } = await me.from('mkt_knowledge').select('id, code').in('code', angle.data.sources)
  const { data: ads } = await me.from('mkt_research').select('id, advertiser, country, external_ad_id').in('external_ad_id', angle.data.research)
  const html = renderToStaticMarkup(createElement('div', null,
    createElement(FamilyTag, { angle }),
    createElement(AngleDescription, { angle, knowledge: new Map(knowledge!.map((k: { code: string; id: string }) => [k.code, k.id])), research: new Map(ads!.map((r: { external_ad_id: string }) => [r.external_ad_id, r])) as never }),
  ))
  for (const text of ['Cost and value', 'Patient question', 'What will it cost, what is included', 'Proof required', 'Funnel stages', 'Trademark and compliance', 'K-INV-23', 'K-EUR-04', 'Medical Dent Ortho', 'Banning Dental', '2180941922811212', 'That it was used is not evidence that it works']) {
    assert.ok(html.includes(text), `the angle panel does not show "${text}"`)
  }
  assert.equal((html.match(/href="\/marketing\/intelligence\//g) ?? []).length, angle.data.sources.length, 'every cited source is a link')
  assert.equal((html.match(/href="\/marketing\/research\//g) ?? []).length, 5, 'every observed advertisement is a link')

  const { data: concept } = await me.from('mkt_concepts').select('*').eq('code', 'INV-A24-C01').single()
  const { data: primary } = await me.from('mkt_angles').select('*').eq('code', 'INV-A24').single()
  const panel = renderToStaticMarkup(createElement(ConceptClassification, {
    concept, primaryAngle: primary, siblings: [], action: async () => {}, back: '/x', canWrite: true,
    items: { motivation: new Map([['M15', 'Reducing uncertainty about the first consultation']]), objection: new Map([['O24', 'Doubt about online self-assessments']]) },
  }))
  for (const text of ['Concept family', 'Clarity: options, process and questions', 'Audience motivation', 'Objection', 'Message', 'Offer', 'Proof mechanism', 'Storytelling approach', 'Visual treatment', 'Format', 'Funnel stages', 'Call to action', 'Iteration of', 'A few questions prepare the first conversation.', 'not a Meta specification']) {
    assert.ok(panel.includes(text), `the classification panel does not show "${text}"`)
  }
  assert.match(panel, /<option value="self_assessment" selected="">/)

  // The list's filters, as the page builds them.
  const codes = async (q: PromiseLike<{ data: { code: string }[] | null }>) => ((await q).data ?? []).map((k) => k.code).sort()
  const select = () => me.from('mkt_knowledge').select('code')
  assert.deepEqual(await codes(select().eq('provenance', 'platform_official')), ['K-AND-20', 'K-AND-21'])
  assert.deepEqual(await codes(select().eq('provenance', 'published_case_study')), ['K-INV-30'])
  assert.deepEqual(await codes(select().eq('provenance', 'hypothesis')), ['K-AND-29'])
  // The tag and market filters are array containment; the test client has no such operator, so they run as the SQL PostgREST produces.
  const having = async (column: 'tags' | 'markets', value: string) => (await rows<{ code: string }>(db, `select code from public.mkt_knowledge where ${column} @> array[$1]::text[] order by code`, [value])).map((k) => k.code)
  assert.equal((await having('tags', 'invisalign_eu')).length, 11)
  assert.deepEqual(await having('tags', 'source:supplied'), ['K-CPL-10', 'K-INV-22', 'K-INV-26', 'K-INV-27'])
  assert.deepEqual(await having('tags', 'source:read'), ['K-AND-20', 'K-AND-21', 'K-EUR-01', 'K-EUR-02', 'K-EUR-03', 'K-EUR-04', 'K-EUR-05', 'K-EUR-06', 'K-EUR-07', 'K-EUR-08', 'K-EUR-09', 'K-EUR-10', 'K-EUR-11', 'K-INV-20', 'K-INV-23', 'K-INV-24', 'K-INV-25', 'K-INV-30'])
  assert.ok((await having('tags', 'angle:inv-a24')).includes('K-INV-30'))
  assert.deepEqual(await having('markets', 'US'), ['K-INV-22'])
  assert.deepEqual(await codes(select().eq('category', 'campaign_research').eq('provenance', 'official_corporate')), ['K-INV-21', 'K-INV-22', 'K-INV-26', 'K-INV-27'])
  // Official, observed and hypothetical never share a provenance.
  const official = new Set(await codes(select().in('provenance', ['official_brand', 'official_corporate', 'platform_official'])))
  for (const code of await codes(select().in('provenance', ['clearadvance_interpretation', 'hypothesis', 'external_practitioner', 'third_party_archive']))) assert.ok(!official.has(code), code)
  // Research: by market, as the research page filters.
  const { data: bg } = await me.from('mkt_research').select('external_ad_id').eq('country', 'Bulgaria')
  assert.equal(bg!.length, 7)
  // And by advertiser, angle, Library id, related master angle and source: the columns the research search matches, as SQL.
  const find = async (where: string, term: string) => (await rows<{ external_ad_id: string }>(db, `select external_ad_id from public.mkt_research where ${where} ilike $1 order by 1`, [`%${term}%`])).map((r) => r.external_ad_id)
  assert.deepEqual(await find('advertiser', 'northo'), ['1556438895976053', '1641262803639943', '2244735269608980'])
  assert.deepEqual(await find('angle_note', 'price transparency'), ['1497268142257922', '2180941922811212'])
  assert.deepEqual(await find('external_ad_id', '1468314728534227'), ['1468314728534227'])
  assert.deepEqual(await find(`analysis->>'related_angles'`, 'INV-A24'), ['1718946359793760'])
  assert.equal((await find(`analysis->>'evidence_source'`, 'ClearAdvance_Meta_Ad_Research.xlsx')).length, 11)
  assert.deepEqual(await find('offer', 'instalments'), ['1497268142257922', '1718946359793760', '2180941922811212'])
})

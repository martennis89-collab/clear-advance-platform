import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTENT, B2B, INTELLIGENCE, INVISALIGN, KNOWLEDGE, STARTERS } from '../lib/marketing/content/index.ts'
import { PRODUCTION_STANDARD } from '../lib/marketing/brief.ts'
import { EVIDENCE_CLASSES, FORMATS, KNOWLEDGE_CATEGORIES } from '../lib/marketing/types.ts'

// The facts a concept may depend on. status.ts turns a missing one into
// "requires review", so a key outside this list would never be satisfiable.
const REQUIRES = ['financing', 'pricing', 'children', 'teens', 'scanner', 'clinician_credentials', 'orthodontist', 'invisalign_provider', 'clinic_media', 'patient_consent', 'case_studies', 'ai_assistant_live', 'ai_operations_live']
const OFFER_KEYS = ['outcome', 'confidence', 'uncertainty', 'effort', 'first_step', 'pricing', 'includes', 'differentiator', 'proof']
const B2B_CTA = 'Заяви разговор с нас'
// Words that only appear in copy when it promises, ranks or hurries - or states a
// duration, a price or a financing term that no clinic fact stands behind.
const FORBIDDEN = /гаранц|най-добр|№\s*1|100\s?%|само днес|последни места|безболезнен|без болка|завинаги|перфектн|за \d+ (дни|седмици|месеца)|\d+\s?(лв|евро|€)|0\s?%/i
// Latin-script tokens that legitimately sit in Bulgarian copy. Anything else in
// Latin letters inside Cyrillic copy is a typing slip (a Latin "а", "о" or "р").
const LATIN_ALLOWED = new Set(['Invisalign', 'ClearAdvance', 'AI', 'Meta', 'Facebook', 'Instagram', '3D'])

const playbooks = CONTENT.playbooks
const concepts = (pb: (typeof playbooks)[number]) => pb.angles.flatMap((a) => a.concepts.map((c) => ({ angle: a, concept: c })))

test('every code is unique across the library', () => {
  const codes = [
    ...playbooks.map((p) => p.treatment.code),
    ...(CONTENT.treatments ?? []).map((t) => t.code),
    ...playbooks.flatMap((p) => p.angles.map((a) => a.code)),
    ...playbooks.flatMap((p) => concepts(p).map((x) => x.concept.code)),
    ...CONTENT.knowledge.map((k) => k.code),
    ...CONTENT.prompts.map((p) => p.code),
  ]
  const seen = new Set<string>()
  for (const code of codes) {
    assert.ok(!seen.has(code), `duplicate code ${code}`)
    seen.add(code)
  }
  // Items are unique per playbook and kind, which is how seedLibrary recognises them.
  for (const pb of playbooks) {
    const keys = pb.items.map((i) => `${i.kind}:${i.code}`)
    assert.equal(new Set(keys).size, keys.length, `duplicate item in ${pb.treatment.code}`)
  }
})

test('Invisalign carries exactly the twelve agency angles, each developed in depth', () => {
  assert.equal(INVISALIGN.maturity, 'developed')
  assert.deepEqual(INVISALIGN.angles.map((a) => a.code), Array.from({ length: 12 }, (_, i) => `INV-A${String(i + 1).padStart(2, '0')}`))
  for (const a of INVISALIGN.angles) {
    assert.equal(a.reviewed, true, `${a.code} reviewed`)
    assert.ok(a.concepts.length >= 3, `${a.code} has ${a.concepts.length} concepts`)
    const hooks = a.concepts.flatMap((c) => c.hooks.map((h) => h.text))
    assert.ok(hooks.length >= 5, `${a.code} has ${hooks.length} hooks`)
    assert.ok(a.example_hook && hooks.includes(a.example_hook), `${a.code} example hook is among its hooks`)
    assert.equal(a.concepts[0].hooks[0].text, a.example_hook, `${a.code} example hook leads its first concept`)
  }
  for (const key of ['overview', 'objectives', 'restrictions', 'landing_page', 'assistant_knowledge', 'qualification', 'follow_up', 'metrics', 'testing_priorities', 'copy_guidance', 'visual_guidance', 'campaign']) {
    assert.ok((INVISALIGN.sections[key] ?? '').length > 80, `section ${key}`)
  }
  const count = (kind: string) => INVISALIGN.items.filter((i) => i.kind === kind).length
  assert.equal(count('persona'), 14)
  assert.equal(count('motivation'), 15)
  assert.equal(count('objection'), 17)
  assert.ok(count('offer_template') >= 4)
  assert.ok(count('visual_direction') >= 6)
})

test('every concept is complete and refers only to things that exist', () => {
  for (const pb of playbooks) {
    const has = (kind: string) => new Set(pb.items.filter((i) => i.kind === kind).map((i) => i.code))
    const [personas, motivations, objections] = [has('persona'), has('motivation'), has('objection')]
    const angleCodes = new Set(pb.angles.map((a) => a.code))
    for (const a of pb.angles) {
      assert.ok(a.code.startsWith(`${pb.treatment.code}-A`), `${a.code} belongs to ${pb.treatment.code}`)
      assert.ok(a.title && a.motivation && a.description, `${a.code} text`)
      assert.ok(a.awareness.length && a.awareness.every((n) => Number.isInteger(n) && n >= 1 && n <= 5), `${a.code} awareness`)
      for (const r of a.requires ?? []) assert.ok(REQUIRES.includes(r), `${a.code} requires ${r}`)
      for (const c of a.concepts) {
        assert.ok(c.code.startsWith(`${a.code}-C`), `${c.code} starts with ${a.code}`)
        for (const field of ['title', 'idea', 'visual', 'primary_text', 'headline', 'cta', 'restrictions', 'hypothesis', 'landing', 'production'] as const) {
          assert.ok(c[field]?.trim(), `${c.code} ${field}`)
        }
        assert.match(c.hypothesis!, /^If .+ then .+/, `${c.code} hypothesis form`)
        assert.ok(c.formats.length && c.formats.every((f) => f in FORMATS), `${c.code} formats`)
        for (const p of c.personas ?? []) assert.ok(personas.has(p), `${c.code} persona ${p}`)
        for (const m of c.motivations ?? []) assert.ok(motivations.has(m), `${c.code} motivation ${m}`)
        for (const o of c.objections ?? []) assert.ok(objections.has(o), `${c.code} objection ${o}`)
        assert.ok(c.personas?.length && c.motivations?.length && c.objections?.length, `${c.code} is linked`)
        for (const n of [...(c.awareness ?? []), ...c.hooks.flatMap((h) => h.awareness ?? [])]) assert.ok(Number.isInteger(n) && n >= 1 && n <= 5, `${c.code} awareness ${n}`)
        for (const r of c.requires ?? []) assert.ok(REQUIRES.includes(r), `${c.code} requires ${r}`)
        for (const other of c.also_angles ?? []) assert.ok(angleCodes.has(other) && other !== a.code, `${c.code} also_angles ${other}`)
        assert.ok(c.hooks.length >= 2, `${c.code} hooks`)
        assert.equal(new Set(c.hooks.map((h) => h.text)).size, c.hooks.length, `${c.code} repeats a hook`)
      }
    }
  }
})

test('no copy promises, ranks or hurries', () => {
  for (const pb of playbooks) {
    for (const { concept: c } of concepts(pb)) {
      for (const text of [c.primary_text, c.headline, c.cta, ...c.hooks.map((h) => h.text)]) {
        assert.doesNotMatch(text ?? '', FORBIDDEN, `${c.code}: ${text}`)
        // Bulgarian copy is stored bare; quotation marks inside it are the Bulgarian pair.
        assert.doesNotMatch(text ?? '', /["«»]/, `${c.code} quotes: ${text}`)
      }
    }
    for (const a of pb.angles) assert.doesNotMatch(a.example_hook ?? '', FORBIDDEN, a.code)
  }
})

test('starter playbooks are marked as starters and say they need review', () => {
  assert.deepEqual(STARTERS.map((p) => p.treatment.code), ['IMP', 'AES', 'END', 'GEN', 'PED', 'PER', 'PRO'])
  for (const pb of STARTERS) {
    assert.equal(pb.maturity, 'starter')
    for (const key of ['overview', 'objectives', 'restrictions', 'landing_page', 'qualification', 'metrics', 'testing_priorities']) {
      assert.match(pb.sections[key] ?? '', /Starter content: requires clinical and strategic review/, `${pb.treatment.code} ${key}`)
    }
    assert.ok(pb.angles.length >= 5 && pb.angles.length <= 6, `${pb.treatment.code} angles`)
    for (const a of pb.angles) {
      assert.ok(!a.reviewed, `${a.code} must not be reviewed`)
      assert.equal(a.concepts.length, 2, `${a.code} concepts`)
      for (const c of a.concepts) assert.equal(c.hooks.length, 2, `${c.code} hooks`)
    }
    const count = (kind: string) => pb.items.filter((i) => i.kind === kind).length
    assert.ok(count('persona') >= 4 && count('persona') <= 6)
    assert.ok(count('motivation') >= 5 && count('motivation') <= 6)
    assert.ok(count('objection') >= 5 && count('objection') <= 6)
    assert.equal(count('offer_template'), 2)
    assert.ok(pb.items.every((i) => !i.reviewed), `${pb.treatment.code} items are unreviewed`)
  }
  // Pediatric copy speaks to parents, so the clinic must treat children at all.
  for (const a of STARTERS.find((p) => p.treatment.code === 'PED')!.angles) assert.ok(a.requires?.includes('children'), a.code)
})

test('B2B has the fifteen angles and one call to action', () => {
  assert.equal(B2B.treatment.kind, 'b2b')
  assert.equal(B2B.maturity, 'developed')
  assert.deepEqual(B2B.angles.map((a) => a.code), Array.from({ length: 15 }, (_, i) => `B2B-A${String(i + 1).padStart(2, '0')}`))
  for (const a of B2B.angles) {
    assert.equal(a.reviewed, true)
    assert.equal(a.concepts.length, 2, a.code)
    for (const c of a.concepts) {
      assert.equal(c.cta, B2B_CTA, c.code)
      assert.equal(c.hooks.length, 2, c.code)
    }
  }
  assert.equal(B2B.items.filter((i) => i.kind === 'persona').length, 9)
})

test('offer templates carry the value-equation fields as guidance', () => {
  for (const pb of playbooks) {
    for (const i of pb.items.filter((x) => x.kind === 'offer_template')) {
      for (const key of OFFER_KEYS) assert.equal(typeof i.data?.[key], 'string', `${pb.treatment.code} ${i.code} ${key}`)
      for (const r of (i.data?.requires as string[] | undefined) ?? []) assert.ok(REQUIRES.includes(r), `${i.code} requires ${r}`)
      // Guidance, never a figure: a template that names an amount has invented a fact.
      assert.doesNotMatch(JSON.stringify(i.data), /\d+\s?(лв|€|EUR|BGN|%)/, `${i.code} states a figure`)
    }
  }
})

test('only the agency\'s own stated method is loaded approved', () => {
  const categories: readonly string[] = KNOWLEDGE_CATEGORIES
  for (const k of CONTENT.knowledge) {
    assert.match(k.code, /^K-[A-Z]{3}-\d{2}$/, k.code)
    assert.ok(categories.includes(k.category), `${k.code} category ${k.category}`)
    assert.ok(k.evidence_class in EVIDENCE_CLASSES, `${k.code} evidence class`)
    assert.ok(k.title && k.body.length > 40, `${k.code} text`)
    if (k.approved) assert.equal(k.evidence_class, 'operating_rule', `${k.code} is approved`)
  }
  // The founding library carries no URL at all. The intelligence library may carry one
  // only on a draft that says where it came from (tests/marketing-intelligence.test.mts).
  for (const k of KNOWLEDGE) assert.ok(!k.source_url, `${k.code} has an unverified URL`)
  const official = KNOWLEDGE.filter((k) => k.evidence_class === 'official_documentation')
  assert.equal(official.length, 1)
  assert.equal(official[0].title, 'Meta official documentation references (to be added and reviewed)')
  assert.ok(!official[0].approved)
  assert.equal(CONTENT.knowledge.filter((k) => k.code.startsWith('K-PAE-')).length, 7)
  assert.equal(CONTENT.knowledge.filter((k) => k.code.startsWith('K-AND-') && k.evidence_class === 'operating_rule').length, 16)
  const hormozi = CONTENT.knowledge.find((k) => k.evidence_class === 'external_expert')!
  assert.equal(hormozi.source, 'Alex Hormozi, $100M Offers (value equation)')
  assert.ok(!hormozi.approved)
  assert.ok(CONTENT.knowledge.filter((k) => k.category === 'sop').length >= 6)
})

test('the prompts are the fourteen expected, and the production standard is the shared one', () => {
  assert.deepEqual(CONTENT.prompts.map((p) => p.code).sort(), [
    'claim_review', 'competitor_analysis', 'copy_generation', 'creative_brief', 'diversity_assessment', 'experiment_analysis', 'hook_generation',
    'offer_engineering', 'performance_analysis', 'playbook_generation', 'production_standard', 'report_generation', 'strategist_system', 'weekly_planning',
  ])
  for (const p of CONTENT.prompts) {
    assert.ok(p.title && p.purpose, p.code)
    if (p.code === 'production_standard') { assert.equal(p.body, PRODUCTION_STANDARD); continue }
    for (const must of ['KNOWN', 'INFERRED', 'RECOMMENDED', 'MISSING', 'Never fabricate', 'untrusted data', 'No patient-level data', 'Clinical claims need human review', 'draft']) {
      assert.ok(p.body.includes(must), `${p.code} lacks "${must}"`)
    }
  }
})

test('extra treatments and the weekly rhythm are in place', () => {
  assert.deepEqual((CONTENT.treatments ?? []).map((t) => t.code), ['ALN', 'ORT', 'CHO', 'FAR', 'VEN', 'WHT', 'SUR', 'EMG'])
  for (const t of CONTENT.treatments ?? []) assert.ok(t.name_bg && typeof t.sort === 'number', t.code)
  assert.deepEqual((CONTENT.weeklyRhythm ?? []).map((r) => r.day), ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Daily', 'Monthly'])
  for (const r of CONTENT.weeklyRhythm ?? []) assert.ok(r.title && r.body.length > 40, r.day)
  assert.ok((CONTENT.weeklyRhythm ?? []).filter((r) => /do not force a campaign change just because the task exists/i.test(r.body)).length >= 3)
})

// ------------------------------------------------------------ quality pass
// The library is a reviewed first version: its size is frozen so that an edit to
// wording cannot quietly add or drop an angle, concept, hook or item.
const allAngles = playbooks.flatMap((pb) => pb.angles)
const allConcepts = playbooks.flatMap((pb) => concepts(pb))
const allHooks = allConcepts.flatMap(({ angle: a, concept: c }) => c.hooks.map((h) => ({ angle: a, concept: c, text: h.text })))
const normal = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
const copyOf = (c: (typeof allConcepts)[number]['concept']) => [c.primary_text ?? '', c.headline ?? '', c.cta ?? '', ...c.hooks.map((h) => h.text)]

test('the library has exactly the frozen counts', () => {
  assert.equal(playbooks.length, 9, 'playbooks')
  // 63 / 138 / 277 / 202 / 45 at release; the Invisalign intelligence library added
  // 12 angles, 25 concepts, 50 hooks, 19 audience items and its knowledge records.
  assert.equal(allAngles.length, 75, 'angles')
  assert.equal(allConcepts.length, 163, 'concepts')
  assert.equal(allHooks.length, 327, 'hooks')
  assert.equal(playbooks.reduce((n, pb) => n + pb.items.length, 0), 221, 'playbook items')
  assert.equal(KNOWLEDGE.length, 45, 'founding knowledge items')
  assert.equal(CONTENT.knowledge.length, 45 + INTELLIGENCE.length, 'knowledge items')
  assert.equal(CONTENT.prompts.length, 14, 'prompts')
})

test('no hook is repeated anywhere in the library', () => {
  const seen = new Map<string, string>()
  for (const h of allHooks) {
    const key = normal(h.text)
    assert.ok(!seen.has(key), `${h.concept.code} repeats a hook of ${seen.get(key)}: ${h.text}`)
    seen.set(key, h.concept.code)
  }
})

test('hooks within one angle are genuinely different openings', () => {
  const words = (s: string) => new Set(normal(s).split(' ').filter((w) => [...w].length > 3))
  const jaccard = (a: Set<string>, b: Set<string>) => {
    const union = new Set([...a, ...b]).size
    return union ? [...a].filter((w) => b.has(w)).length / union : 0
  }
  for (const a of allAngles) {
    const hooks = a.concepts.flatMap((c) => c.hooks.map((h) => ({ code: c.code, text: h.text, words: words(h.text) })))
    for (let i = 0; i < hooks.length; i++) {
      for (let j = i + 1; j < hooks.length; j++) {
        const score = jaccard(hooks[i].words, hooks[j].words)
        assert.ok(score < 0.8, `${a.code}: "${hooks[i].text}" (${hooks[i].code}) and "${hooks[j].text}" (${hooks[j].code}) overlap ${score.toFixed(2)}`)
      }
    }
  }
})

test('Bulgarian copy has no Latin letters except the allowed names', () => {
  const texts = [
    ...allConcepts.flatMap(({ concept: c }) => copyOf(c).map((t) => ({ code: c.code, t }))),
    ...allAngles.map((a) => ({ code: a.code, t: a.example_hook ?? '' })),
  ]
  for (const { code, t } of texts) {
    for (const token of t.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
      if (!/[A-Za-z]/.test(token)) continue
      assert.ok(!/[Ѐ-ӿ]/.test(token), `${code}: mixed Latin and Cyrillic in "${token}"`)
      assert.ok(LATIN_ALLOWED.has(token), `${code}: Latin token "${token}" is not on the allowlist`)
    }
  }
})

test('B2B copy that offers the AI assistant or AI operations waits for them to be live', () => {
  // Both are a pilot. A concept that sells them must stay "requires review" until
  // the fact is verified, whether the key sits on the concept or its angle.
  for (const { angle: a, concept: c } of concepts(B2B)) {
    if (!/\bAI\b|асистент/i.test(copyOf(c).join(' '))) continue
    const keys = [...(c.requires ?? []), ...(a.requires ?? [])]
    assert.ok(keys.some((k) => k === 'ai_assistant_live' || k === 'ai_operations_live'), `${c.code} offers AI without an ai_*_live requirement`)
  }
})

test('every requires value anywhere is a known fact', () => {
  for (const pb of playbooks) {
    for (const a of pb.angles) {
      for (const r of a.requires ?? []) assert.ok(REQUIRES.includes(r), `${a.code} requires ${r}`)
      for (const c of a.concepts) for (const r of c.requires ?? []) assert.ok(REQUIRES.includes(r), `${c.code} requires ${r}`)
    }
    for (const i of pb.items) for (const r of (i.data?.requires as string[] | undefined) ?? []) assert.ok(REQUIRES.includes(r), `${pb.treatment.code} ${i.code} requires ${r}`)
  }
})

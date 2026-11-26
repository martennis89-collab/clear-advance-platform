import assert from 'node:assert/strict'
import test from 'node:test'
import { scanCopy } from '../lib/marketing/brief.ts'
import { CONTENT, B2B, INVISALIGN, STARTERS } from '../lib/marketing/content/index.ts'
import { MarketingError, applyContentGuards, assignTreatment, createBrief, seedLibrary, type NewBrief } from '../lib/marketing/service.ts'
import { REQUIRE_LABELS } from '../lib/marketing/status.ts'
import { TERMINOLOGY, requiredFacts, withTerminology } from '../lib/marketing/terminology.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient, staff, type Database } from './marketing-harness.mts'

/**
 * Wording that is only true of some clinics - the title „ортодонт“, the
 * Invisalign name, a named qualification, a scanner, financing - depends on a
 * verified fact about the client, and content that uses it is held until that
 * fact is verified. Nothing here approves copy, and nothing rewrites it.
 */

const TODAY = '2026-11-25'
const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]

test('the title is told apart from the field: „ортодонт“ needs the fact, „ортодонтско лечение“ does not', () => {
  for (const title of ['Говори с ортодонт.', 'Ортодонтът ще прецени.', 'План от ортодонта.', 'Нашите ортодонти', 'при ортодонтите ни', 'Ask the orthodontist']) {
    assert.deepEqual(requiredFacts(title), ['orthodontist'], title)
  }
  for (const field of ['Ортодонтско лечение, съобразено с твоето ежедневие.', 'Кога е правилният момент за ортодонтски преглед?', 'Ортодонтията не е само за деца.', 'ортодонтска консултация']) {
    assert.deepEqual(requiredFacts(field), [], field)
  }
})

test('each clinic-specific wording maps to its fact, and plain educational copy maps to none', () => {
  assert.deepEqual(requiredFacts('Какво се случва по време на първата Invisalign консултация?'), ['invisalign_provider'])
  assert.deepEqual(requiredFacts('Сертифициран екип с 15 години опит.'), ['clinician_credentials'])
  assert.deepEqual(requiredFacts('Дигитално сканиране вместо отпечатък.'), ['scanner'])
  assert.deepEqual(requiredFacts('Плащане на вноски.'), ['financing'])
  assert.deepEqual(requiredFacts('Говори с ортодонт за Invisalign.'), ['orthodontist', 'invisalign_provider'])
  // "Discuss with a specialist" is calm guidance, not a qualification claim.
  assert.deepEqual(requiredFacts('Обсъди със специалист дали прозрачните алайнери са подходящи. Зависи от преглед.'), [])
  assert.deepEqual(requiredFacts(null, undefined, ''), [])
  // Every fact a rule names is one a client can actually be ticked for.
  for (const rule of TERMINOLOGY) assert.ok(REQUIRE_LABELS[rule.fact], rule.fact)
  // A reviewer is told what the wording depends on and what to write instead.
  assert.ok(scanCopy('Говори с ортодонт.').some((flag) => /title „ортодонт“.*verified/.test(flag) && /лекар/.test(flag)))
  assert.deepEqual(scanCopy('Разгледай възможностите за ортодонтско лечение.').filter((f) => /verified/.test(f)), [])
})

test('the shipped library: every angle and concept requires what its own advertising copy says', () => {
  let titled = 0
  let branded = 0
  for (const pb of CONTENT.playbooks) {
    for (const a of pb.angles) {
      for (const fact of requiredFacts(a.example_hook)) assert.ok(a.requires?.includes(fact), `${a.code} uses wording that needs ${fact}`)
      for (const c of a.concepts) {
        const facts = requiredFacts(c.primary_text, c.headline, c.cta, ...c.hooks.map((h) => h.text))
        for (const fact of facts) assert.ok(c.requires?.includes(fact), `${c.code} uses wording that needs ${fact}`)
        if (facts.includes('orthodontist')) titled++
        if (facts.includes('invisalign_provider')) branded++
      }
    }
  }
  // The rule is not vacuous: the library does use both, and both are now held behind a fact.
  assert.ok(titled > 0, 'no concept uses the title')
  assert.ok(branded > 0, 'no concept uses the brand name')
  // Deriving restrictions adds to what was written by hand and removes nothing.
  for (const [raw, shipped] of [INVISALIGN, ...STARTERS, B2B].map((pb, i) => [pb, CONTENT.playbooks[i]] as const)) {
    for (const [i, a] of raw.angles.entries()) {
      for (const r of a.requires ?? []) assert.ok(shipped.angles[i].requires!.includes(r))
      for (const [j, c] of a.concepts.entries()) for (const r of c.requires ?? []) assert.ok(shipped.angles[i].concepts[j].requires!.includes(r))
    }
  }
  // Counts and copy are untouched by it.
  assert.equal(JSON.stringify(withTerminology(INVISALIGN).angles.map((a) => a.concepts.map((c) => [c.code, c.primary_text, c.hooks]))), JSON.stringify(INVISALIGN.angles.map((a) => a.concepts.map((c) => [c.code, c.primary_text, c.hooks]))))
  // The AI pilot concepts stay held.
  const b2b = CONTENT.playbooks.find((p) => p.treatment.code === 'B2B')!
  assert.ok(b2b.angles.find((a) => a.code === 'B2B-A08')!.requires!.includes('ai_assistant_live'))
  assert.ok(b2b.angles.find((a) => a.code === 'B2B-A09')!.requires!.includes('ai_operations_live'))
})

test('a client without the fact: the concept is held and the brief refused by name; verifying the fact releases it; nothing is marked reviewed', async () => {
  const db = await database()
  const admin = await user(db, true)
  const me = as(db, admin)
  await seedLibrary(me, CONTENT)
  const producer = as(db, await staff(db, 'producer'))
  const client = await mktClient(db)
  const inv = await one<{ id: string }>(db, `select id from public.mkt_treatments where code = 'INV'`)
  const ct = await assignTreatment(me, client.id, inv.id, TODAY, { tasks: false })

  // A concept whose copy uses the title, taken from the library as loaded.
  const titled = await one<{ id: string; code: string; requires: string[] }>(db,
    `select c.id, c.code, c.requires from public.mkt_concepts c where c.code like 'INV-%' and 'orthodontist' = any (c.requires) order by c.code limit 1`)
  assert.ok(titled, 'the loaded library holds a concept behind the orthodontist fact')
  const angle = await one<{ angle_id: string }>(db, `select angle_id from public.mkt_concept_angles where concept_id = $1 and is_primary`, [titled.id])
  const brief = (o: Partial<NewBrief> = {}): NewBrief => ({ clientId: client.id, clientTreatmentId: ct.id, conceptId: titled.id, angleId: angle.angle_id, hookId: null, offerId: null, awareness: 3, format: 'static_4x5', cta: '', visualDirection: '', objective: 'Consultations', ...o })

  await assert.rejects(createBrief(producer, brief()), (e: unknown) => e instanceof MarketingError && /held/.test(e.message) && /orthodontist specialty/.test(e.message))
  // Verifying an unrelated fact changes nothing.
  await db.query(`update public.mkt_clients set verified_facts = array['scanner'] where id = $1`, [client.id])
  await assert.rejects(createBrief(producer, brief()), /held/)
  // Verifying everything this concept's wording depends on releases it.
  await db.query(`update public.mkt_clients set verified_facts = $2 where id = $1`, [client.id, titled.requires])
  const made = await createBrief(producer, brief())
  assert.equal(made.status, 'draft')
  assert.notEqual(made.content.held, 'yes')

  // Loading and guarding the library approved nothing and reviewed nothing beyond what the agency itself defined.
  const reviewed = await one<{ concepts: number; hooks: number }>(db, `select (select count(*)::int from public.mkt_concepts where review_state = 'reviewed') as concepts, (select count(*)::int from public.mkt_hooks where review_state = 'reviewed') as hooks`)
  assert.deepEqual(reviewed, { concepts: 0, hooks: 0 })
})

test('a hook someone types is held to the same rule, even on a concept that requires nothing', async () => {
  const db = await database()
  const lib = await library(db, 'TRM')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const producer = as(db, await staff(db, 'producer'))
  const client = await mktClient(db)
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const base: NewBrief = { clientId: client.id, clientTreatmentId: ct.id, conceptId: lib.concept['TRM-A01-C01'], angleId: lib.angle['TRM-A01'], hookId: null, offerId: null, awareness: 2, format: 'static_4x5', cta: '', visualDirection: '', objective: 'Consultations' }

  assert.equal((await createBrief(producer, { ...base, hookText: 'Една среща, една усмивка.' })).status, 'draft')
  await assert.rejects(createBrief(producer, { ...base, hookText: 'Попитай нашия ортодонт.' }), (e: unknown) => e instanceof MarketingError && /orthodontist specialty/.test(e.message))
  await assert.rejects(createBrief(producer, { ...base, hookText: 'Invisalign на вноски.' }), (e: unknown) => e instanceof MarketingError && /Invisalign provider/.test(e.message) && /financing/.test(e.message))
  // A client's own wording override is checked too.
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: base.conceptId, fields: { headline: 'Сертифициран Invisalign екип' } })
  await assert.rejects(createBrief(producer, base), /held/)
  await db.query(`update public.mkt_clients set verified_facts = array['invisalign_provider', 'clinician_credentials'] where id = $1`, [client.id])
  assert.equal((await createBrief(producer, base)).status, 'draft')
})

test('guards carry the new restrictions onto a library loaded before them, and only ever add', async () => {
  const db = await database()
  const admin = await user(db, true)
  const me = as(db, admin)
  // A library as it stood before terminology rules existed: loaded (this file's
  // tests share one database, so it may already be), with those two facts absent.
  await seedLibrary(me, { ...CONTENT, playbooks: [INVISALIGN] })
  for (const table of ['mkt_concepts', 'mkt_angles']) {
    await db.query(`update public.${table} set requires = array_remove(array_remove(requires, 'orthodontist'), 'invisalign_provider') where code like 'INV-%'`)
  }
  const before = await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_concepts where 'orthodontist' = any (requires) or 'invisalign_provider' = any (requires)`)
  assert.equal(before.n, 0)
  await db.query(`update public.mkt_concepts set requires = array_append(requires, 'clinic_media') where code = 'INV-A01-C01'`)

  const first = await applyContentGuards(me, CONTENT)
  assert.ok(first.concepts > 0)
  const after = await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_concepts where 'orthodontist' = any (requires) or 'invisalign_provider' = any (requires)`)
  assert.ok(after.n > 0)
  // What someone added by hand is still there, and the copy was not touched.
  assert.ok((await one<{ requires: string[] }>(db, `select requires from public.mkt_concepts where code = 'INV-A01-C01'`)).requires.includes('clinic_media'))
  const second = await applyContentGuards(me, CONTENT)
  assert.deepEqual([second.angles, second.concepts], [0, 0])
})

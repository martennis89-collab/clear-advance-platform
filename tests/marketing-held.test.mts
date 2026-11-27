import assert from 'node:assert/strict'
import test from 'node:test'
import { CONTENT } from '../lib/marketing/content/index.ts'
import { MarketingError, applyContentGuards, assignTreatment, briefHold, createBrief, seedLibrary, type NewBrief } from '../lib/marketing/service.ts'
import { REQUIRE_LABELS, applicability } from '../lib/marketing/status.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient, seedContent, staff, type Database } from './marketing-harness.mts'

/**
 * Pilot capabilities and held concepts. A concept that needs a fact the
 * client has not verified - financing terms, or an AI service that is not live
 * - is kept, and a brief for it is refused unless someone who may approve says
 * they know it is held; such a brief carries the hold and cannot be approved
 * until the fact is verified or a person decides. The guards that carry new
 * restrictions onto an existing library only ever add.
 */

const TODAY = '2026-11-25'
const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]

test('the two AI pilot facts have labels, and the B2B angles that describe them require them in the shipped library', () => {
  assert.equal(REQUIRE_LABELS.ai_assistant_live, 'AI patient assistant is live and may be advertised')
  assert.equal(REQUIRE_LABELS.ai_operations_live, 'AI operations service is available to sell')
  const b2b = CONTENT.playbooks.find((p) => p.angles.some((a) => a.code === 'B2B-A08'))!
  assert.deepEqual(b2b.angles.find((a) => a.code === 'B2B-A08')!.requires, ['ai_assistant_live'])
  assert.deepEqual(b2b.angles.find((a) => a.code === 'B2B-A09')!.requires, ['ai_operations_live'])
  // The other angles are not held by this.
  assert.ok(b2b.angles.filter((a) => !['B2B-A08', 'B2B-A09'].includes(a.code)).every((a) => !(a.requires ?? []).some((r) => r.startsWith('ai_'))))
  assert.equal(applicability({ requires: ['ai_assistant_live'] }, { verified_facts: [] }).reason, 'Needs verified: AI patient assistant is live and may be advertised')
})

test('content guards add missing restrictions to existing rows by code, never remove one, never touch copy, and run twice to the same result', async () => {
  const db = await database()
  const admin = await user(db, true)
  await library(db, 'GRD', admin)
  const me = as(db, admin)
  const content = seedContent('GRD')
  const pb = content.playbooks[0]
  // The library as shipped later: A01 now needs the assistant to be live, A03-C01 needs clinic media, A02 no longer lists financing.
  pb.angles[0].requires = ['ai_assistant_live']
  pb.angles[2].concepts[0].requires = ['clinic_media']
  pb.angles[1].requires = []
  pb.angles[1].concepts[0].title = 'Rewritten title that must not land'
  const before = await rows(db, `select code, title, idea from public.mkt_concepts where code like 'GRD-%' order by code`)

  assert.deepEqual(await applyContentGuards(me, content), { angles: 1, concepts: 3 })
  const requires = Object.fromEntries((await rows<{ code: string; requires: string[] }>(db, `select code, requires from public.mkt_angles where code like 'GRD-%' union all select code, requires from public.mkt_concepts where code like 'GRD-%'`)).map((r) => [r.code, r.requires]))
  assert.deepEqual(requires, {
    'GRD-A01': ['ai_assistant_live'], 'GRD-A02': ['financing'], 'GRD-A03': [],
    'GRD-A01-C01': ['ai_assistant_live'], 'GRD-A01-C02': ['ai_assistant_live'], 'GRD-A02-C01': ['financing'], 'GRD-A03-C01': ['clinic_media'],
  })
  assert.deepEqual(await rows(db, `select code, title, idea from public.mkt_concepts where code like 'GRD-%' order by code`), before)
  assert.deepEqual(await applyContentGuards(me, content), { angles: 0, concepts: 0 })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'library.guards_applied'`)).n, 1)

  // The real library: seeding it twice and guarding it leaves the AI angles and every concept under them held.
  await seedLibrary(me, CONTENT)
  await applyContentGuards(me, CONTENT)
  const held = await rows<{ code: string; requires: string[] }>(db, `select code, requires from public.mkt_concepts where code like 'B2B-A08-%' or code like 'B2B-A09-%' order by code`)
  assert.ok(held.length >= 4)
  for (const c of held) assert.ok(c.requires.includes(c.code.startsWith('B2B-A08') ? 'ai_assistant_live' : 'ai_operations_live'), c.code)
})

test('a brief for a held concept is refused with the missing fact, written only by an approver who acknowledges it, and not approvable until settled', async () => {
  const db = await database()
  const lib = await library(db, 'HLD')
  const director = await staff(db, 'director')
  const producer = await staff(db, 'producer')
  const me = as(db, director)
  const client = await mktClient(db, { name: 'Held Dental' })
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const input: NewBrief = {
    clientId: client.id, clientTreatmentId: ct.id, conceptId: lib.concept['HLD-A02-C01'], angleId: lib.angle['HLD-A02'], hookId: null, offerId: null,
    awareness: 4, format: 'static_1x1', cta: '', visualDirection: '', objective: 'Qualified consultations',
  }
  const refused = (re: RegExp) => (e: Error) => e instanceof MarketingError && re.test(e.message)
  await assert.rejects(createBrief(me, input), refused(/HLD-A02-C01 is held for Held Dental: needs verified financing terms/))
  await assert.rejects(createBrief(as(db, producer), { ...input, acknowledgeHeld: true, canApprove: false }), refused(/ask someone who may approve/))
  await assert.rejects(createBrief(me, { ...input, acknowledgeHeld: false, canApprove: true }), refused(/Tick "I understand it is held"/))
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_briefs where client_id = $1`, [client.id])).n, 0)

  const brief = await createBrief(me, { ...input, acknowledgeHeld: true, canApprove: true })
  assert.equal(brief.content.held, 'yes')
  assert.match(brief.content.prohibited_claims.split('\n')[0], /^HELD: needs verified financing terms\. Not to be produced/)
  assert.equal(await briefHold(me, brief), 'needs verified financing terms')
  // The concept is preserved, not archived.
  assert.equal((await one<{ archived: boolean }>(db, `select archived from public.mkt_concepts where id = $1`, [lib.concept['HLD-A02-C01']])).archived, false)

  // Verified: the hold lifts.
  await db.query(`update public.mkt_clients set verified_facts = array['financing'] where id = $1`, [client.id])
  assert.equal(await briefHold(me, brief), null)
  await db.query(`update public.mkt_clients set verified_facts = '{}' where id = $1`, [client.id])
  assert.equal(await briefHold(me, brief), 'needs verified financing terms')
  // Or a person decides, with a reason.
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: lib.concept['HLD-A02-C01'], applicability: 'applicable', applicability_reason: 'Financing confirmed by phone; document to follow' }).select()
  assert.equal(await briefHold(me, brief), null)

  // A concept a person ruled out is held with their reason.
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: lib.concept['HLD-A03-C01'], applicability: 'not_applicable', applicability_reason: 'No capacity this month' }).select()
  const ruledOut = { ...input, conceptId: lib.concept['HLD-A03-C01'], angleId: lib.angle['HLD-A03'], format: 'static_4x5' }
  await assert.rejects(createBrief(me, ruledOut), refused(/marked not applicable for this client \(No capacity this month\)/))
  const held = await createBrief(me, { ...ruledOut, acknowledgeHeld: true, canApprove: true })
  assert.match(held.content.prohibited_claims, /^HELD: marked not applicable/)
  // A brief that was never held is never stopped by this.
  const fine = await createBrief(me, { ...input, conceptId: lib.concept['HLD-A01-C01'], angleId: lib.angle['HLD-A01'], format: 'static_4x5' })
  assert.equal(fine.content.held, undefined)
  assert.equal(await briefHold(me, fine), null)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { cellMatches, readFilters } from '../app/marketing/matrix/filters.ts'
import { loadMatrix } from '../lib/marketing/matrix.ts'
import { computeOpportunities } from '../lib/marketing/opportunities.ts'
import { recordHistoricalExperiment } from '../lib/marketing/reconcile.ts'
import { acceptPlaybookUpdate, assignTreatment, createBrief, evaluateExperiment, publishPlaybook, recordAsset, type NewBrief } from '../lib/marketing/service.ts'
import type { CellSummary } from '../lib/marketing/status.ts'
import { database, rows } from './followup-harness.mts'
import { as, library, mktClient, staff, type Database, type Library, type MktClient } from './marketing-harness.mts'

/**
 * The creative matrix and its status engine, walked one step at a time for one
 * concept and one client, through the production service functions on the
 * real migrations. After every step the derived cell is read back exactly as
 * the matrix page reads it. Then playbook inheritance: what a client changed
 * survives a new version, what was made keeps the version it was made on, and
 * a client may keep its current wording when it accepts an update.
 */

const TODAY = '2026-11-25'
const NOW = '2026-11-25T09:00:00.000Z'

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const view = (cell: CellSummary, name: string) => cellMatches(cell, { ...readFilters({}), view: name, onCells: true, narrows: true })

const briefFor = (lib: Library, client: MktClient, ctId: string, concept: string, angle: string, o: Partial<NewBrief> = {}): NewBrief => ({
  clientId: client.id, clientTreatmentId: ctId, conceptId: lib.concept[concept], angleId: lib.angle[angle], hookId: null, offerId: null,
  awareness: 2, format: 'static_4x5', cta: '', visualDirection: 'Plenty of space', objective: 'Qualified consultations', ...o,
})

test('one concept for one client, from nothing to two executions: each step moves exactly the status it should', async () => {
  const db = await database()
  const lib = await library(db, 'MXS')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const a = await mktClient(db, { name: 'Alpha Matrix' })
  const b = await mktClient(db, { name: 'Beta Matrix', verifiedFacts: ['financing'] })
  const ctA = await assignTreatment(me, a.id, lib.treatmentId, TODAY, { tasks: false })
  const ctB = await assignTreatment(me, b.id, lib.treatmentId, TODAY, { tasks: false })
  const C01 = 'MXS-A01-C01'
  const matrix = async () => (await loadMatrix(me, { treatmentId: lib.treatmentId }, NOW)).treatments[0]
  const cell = async (client: MktClient, concept = C01, angle = concept.split('-').slice(0, 2).join('-')) =>
    (await matrix()).angles.find((x) => x.angle.code === angle)!.concepts.find((c) => c.concept.code === concept)!.cells[client.id]
  const angleCell = async (client: MktClient, angle: string) => (await matrix()).angles.find((x) => x.angle.code === angle)!.cells[client.id]
  const expect = async (o: Partial<CellSummary>, client = a, concept = C01) => {
    const c = await cell(client, concept)
    for (const [k, v] of Object.entries(o)) assert.deepEqual(c[k as keyof CellSummary], v, `${concept} ${k}`)
    return c
  }

  // Nothing.
  let c = await expect({ operational: 'not_planned', evidence: 'untested', applicability: 'applicable', creatives: 0, activeAds: 0 })
  assert.ok(view(c, 'produce_next') && view(c, 'never_tested') && !view(c, 'testing'))

  // Planned, by a person, on the client's override.
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ctA.id, entity_type: 'concept', entity_id: lib.concept[C01], fields: { planned: 'yes' } }).select()
  c = await expect({ operational: 'planned', evidence: 'untested' })
  assert.ok(!view(c, 'produce_next'))

  // A brief.
  const brief = await createBrief(me, briefFor(lib, a, ctA.id, C01, 'MXS-A01'))
  await expect({ operational: 'brief_created', evidence: 'untested' })

  // A file: in production, and tested by nobody.
  const { asset } = await recordAsset(me, { clientId: a.id, briefId: brief.id, title: 'Meeting static', kind: 'image', source: 'upload', storagePath: 'm/s1.png', rightsConfirmed: true })
  c = await expect({ operational: 'in_production', evidence: 'untested', creatives: 1 })
  assert.ok(!view(c, 'testing') && !view(c, 'awaiting_approval'))

  // Sent for review, approved, ready.
  await me.from('mkt_assets').update({ status: 'in_review' }).eq('id', asset.id).select()
  c = await expect({ operational: 'awaiting_review' })
  assert.ok(view(c, 'awaiting_approval'))
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', asset.id).select()
  await expect({ operational: 'approved' })
  await me.from('mkt_assets').update({ status: 'ready' }).eq('id', asset.id).select()
  await expect({ operational: 'ready_to_publish', evidence: 'untested' })

  // Linked to an ad that is published and not seen delivering: published, NOT active delivery.
  const { data: campaign } = await me.from('mkt_campaigns').insert({ client_id: a.id, name: 'Matrix leads' }).select('id').single()
  const campaignId = (campaign as { id: string }).id
  const { data: ad1, error: adError } = await me.from('mkt_ads').insert({ client_id: a.id, campaign_id: campaignId, name: 'Ad one', concept_id: lib.concept[C01], angle_id: lib.angle['MXS-A01'], asset_id: asset.id, brief_id: brief.id, publication_status: 'published', delivery_status: 'no_delivery' }).select('id').single()
  assert.equal(adError, null)
  const adOne = (ad1 as { id: string }).id
  c = await expect({ operational: 'published', activeAds: 0, evidence: 'untested' })
  assert.ok(!view(c, 'testing'))

  // Delivery observed.
  await me.from('mkt_ads').update({ delivery_status: 'delivering' }).eq('id', adOne).select()
  c = await expect({ operational: 'active_delivery', activeAds: 1, evidence: 'untested' })
  assert.ok(view(c, 'testing'))

  // An experiment running: being tested, nothing shown yet.
  const { data: exp } = await me.from('mkt_experiments').insert({ client_id: a.id, client_treatment_id: ctA.id, concept_id: lib.concept[C01], angle_id: lib.angle['MXS-A01'], title: 'Meeting vs nothing', category: 'concept', status: 'running', playbook_version: ctA.playbook_version }).select('id').single()
  c = await expect({ operational: 'active_delivery', evidence: 'insufficient_data', runningExperiments: 1 })
  assert.ok(view(c, 'needs_more_data') && view(c, 'testing'))

  // Evaluated promising: evidence moves, operational does not.
  await evaluateExperiment(me, (exp as { id: string }).id, { result: 'More qualified enquiries.', evidenceStatus: 'promising', confidence: 'medium', decision: 'Keep', learning: '', nextAction: '', figures: {} }, director)
  c = await expect({ operational: 'active_delivery', evidence: 'promising', completedExperiments: 1, runningExperiments: 0 })
  assert.ok(view(c, 'promising') && !view(c, 'needs_more_data'))

  // The ad paused: operational paused, evidence still promising. (Before the fix in status.ts the creative it ran still read "ready to publish".)
  await me.from('mkt_ads').update({ publication_status: 'paused', delivery_status: 'stopped' }).eq('id', adOne).select()
  c = await expect({ operational: 'paused', evidence: 'promising', activeAds: 0 })
  assert.ok(!view(c, 'testing'))

  // A second execution, approved BEFORE it goes on a published ad, delivering while the first stays paused: active delivery, both creatives counted.
  const brief2 = await createBrief(me, briefFor(lib, a, ctA.id, C01, 'MXS-A01', { format: 'video_9x16' }))
  const { asset: asset2 } = await recordAsset(me, { clientId: a.id, briefId: brief2.id, title: 'Meeting video', kind: 'video', source: 'upload', storagePath: 'm/v1.mp4', rightsConfirmed: true })
  await expect({ operational: 'in_production', creatives: 2 })
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', asset2.id).select()
  const { error: ad2Error } = await me.from('mkt_ads').insert({ client_id: a.id, campaign_id: campaignId, name: 'Ad two', concept_id: lib.concept[C01], asset_id: asset2.id, publication_status: 'published', delivery_status: 'delivering' }).select('id').single()
  assert.equal(ad2Error, null)
  await expect({ operational: 'active_delivery', evidence: 'promising', creatives: 2, activeAds: 1 })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_ads where client_id = $1 and concept_id = $2`, [a.id, lib.concept[C01]])).n, 2)

  // An angle is not unsuccessful while one of its concepts is still open. A03 holds A03-C01 and A01-C02 (which also serves it).
  const failed = async (concept: string, angle: string) => {
    const { data } = await me.from('mkt_experiments').insert({ client_id: a.id, client_treatment_id: ctA.id, concept_id: lib.concept[concept], angle_id: lib.angle[angle], title: `${concept} test`, category: 'concept', status: 'running' }).select('id').single()
    await evaluateExperiment(me, (data as { id: string }).id, { result: 'Few enquiries, none qualified.', evidenceStatus: 'unsuccessful', confidence: 'low', decision: 'Stop', learning: '', nextAction: '', figures: {} }, director)
  }
  await failed('MXS-A03-C01', 'MXS-A03')
  await expect({ evidence: 'unsuccessful' }, a, 'MXS-A03-C01')
  assert.equal((await angleCell(a, 'MXS-A03')).evidence, 'untested')
  await failed('MXS-A01-C02', 'MXS-A01')
  assert.equal((await angleCell(a, 'MXS-A03')).evidence, 'unsuccessful')
  // A01 still has its promising concept.
  assert.equal((await angleCell(a, 'MXS-A01')).evidence, 'promising')

  // Requires an unverified fact: held for review at A, applicable at B, where financing is verified.
  await expect({ applicability: 'requires_review', applicabilityReason: 'Needs verified: financing terms' }, a, 'MXS-A02-C01')
  await expect({ applicability: 'applicable', applicabilityReason: null }, b, 'MXS-A02-C01')

  // Proven at A and not planned at B: an opportunity for B, until B rules the concept out.
  const key = `proven-elsewhere:${ctB.id}:${lib.concept[C01]}`
  assert.ok((await computeOpportunities(me, NOW)).some((o) => o.dedupe_key === key))
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ctB.id, entity_type: 'concept', entity_id: lib.concept[C01], applicability: 'not_applicable', applicability_reason: 'Clinic does not want office settings' }).select()
  const after = await computeOpportunities(me, NOW)
  assert.ok(!after.some((o) => o.dedupe_key === key))
  assert.ok(!after.some((o) => o.client_id === b.id && JSON.stringify(o.evidence).includes(C01)))
  c = await expect({ applicability: 'not_applicable' }, b)
  assert.ok(!view(c, 'produce_next') && !view(c, 'never_tested'))

  // Historical evidence at B survives B adopting a new playbook version.
  const historical = await recordHistoricalExperiment(me, { clientId: b.id, conceptId: lib.concept['MXS-A03-C01'], title: 'Remembered test', from: '2026-09-01', to: '2026-10-01', observed: 'The clinic recalls more calls that month.', evidenceStatus: 'promising', confidence: 'low', source: 'memory' }, director)
  await expect({ evidence: 'promising', completedExperiments: 1 }, b, 'MXS-A03-C01')
  await me.from('mkt_concepts').update({ idea: 'Start within the month, said differently.' }).eq('id', lib.concept['MXS-A03-C01']).select()
  const v2 = await publishPlaybook(me, lib.playbookId, 'Reworded')
  assert.equal(await acceptPlaybookUpdate(me, ctB.id), v2)
  await expect({ evidence: 'promising', completedExperiments: 1 }, b, 'MXS-A03-C01')
  assert.deepEqual(await one(db, `select playbook_version, status from public.mkt_experiments where id = $1`, [historical]), { playbook_version: ctB.playbook_version, status: 'completed' })

  // A generated creative alone, even approved, never reads as testing, published or delivering.
  const { asset: generated } = await recordAsset(me, { clientId: b.id, conceptId: lib.concept['MXS-A01-C02'], title: 'Generated', kind: 'image', source: 'generated', provider: 'higgsfield', storagePath: 'g/1.png', rightsConfirmed: true })
  c = await expect({ operational: 'in_production', evidence: 'untested', activeAds: 0 }, b, 'MXS-A01-C02')
  assert.ok(!view(c, 'testing'))
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', generated.id).select()
  c = await expect({ operational: 'approved', evidence: 'untested', activeAds: 0 }, b, 'MXS-A01-C02')
  assert.ok(!view(c, 'testing') && !view(c, 'promising'))

  // Through all of that, A's work never touched B's cell for C01 beyond B's own decision.
  await expect({ operational: 'not_planned', evidence: 'untested', creatives: 0 }, b)
})

test('a newly assigned treatment shows every non-archived master angle and concept, and no other client\'s own concept', async () => {
  const db = await database()
  const lib = await library(db, 'MXN')
  const director = await staff(db, 'director')
  const me = as(db, director)
  await me.from('mkt_concepts').update({ archived: true }).eq('id', lib.concept['MXN-A03-C01']).select()
  const other = await mktClient(db, { name: 'Owner of a concept' })
  await me.from('mkt_concepts').insert({ playbook_id: lib.playbookId, client_id: other.id, code: 'MXN-A01-C09', short_code: 'C09', title: 'Theirs', origin: 'team' }).select()
  const fresh = await mktClient(db, { name: 'Fresh Clinic' })
  await assignTreatment(me, fresh.id, lib.treatmentId, TODAY, { tasks: false })

  const t = (await loadMatrix(me, { treatmentId: lib.treatmentId, clientId: fresh.id }, NOW)).treatments[0]
  const angles = await rows<{ code: string }>(db, `select code from public.mkt_angles where playbook_id = $1 and not archived order by code`, [lib.playbookId])
  const concepts = await rows<{ code: string }>(db, `select code from public.mkt_concepts where playbook_id = $1 and not archived and client_id is null order by code`, [lib.playbookId])
  assert.deepEqual(t.angles.map((a) => a.angle.code).sort(), angles.map((a) => a.code))
  const shown = [...new Set(t.angles.flatMap((a) => a.concepts.filter((c) => c.cells[fresh.id]).map((c) => c.concept.code)))].sort()
  assert.deepEqual(shown, concepts.map((c) => c.code))
  assert.ok(!shown.includes('MXN-A03-C01') && !shown.includes('MXN-A01-C09'))
  for (const a of t.angles) for (const c of a.concepts) if (c.cells[fresh.id]) assert.deepEqual([c.cells[fresh.id].operational, c.cells[fresh.id].evidence], ['not_planned', 'untested'])
})

test('playbook inheritance: overrides survive an update, briefs and experiments keep their version, and chosen wording can be kept', async () => {
  const db = await database()
  const lib = await library(db, 'MXP')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const client = await mktClient(db, { name: 'Inherit Dental' })
  const plain = await mktClient(db, { name: 'Plain Dental' })
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const ctPlain = await assignTreatment(me, plain.id, lib.treatmentId, TODAY, { tasks: false })
  const [C01, C02, A03C01] = [lib.concept['MXP-A01-C01'], lib.concept['MXP-A01-C02'], lib.concept['MXP-A03-C01']]
  const before = await one<{ idea: string; headline: string; primary_text: string | null }>(db, `select idea, headline, primary_text from public.mkt_concepts where id = $1`, [C01])
  const beforeC02 = await one<{ idea: string }>(db, `select idea from public.mkt_concepts where id = $1`, [C02])

  // The client's own decisions, keyed on the concept's id.
  await me.from('mkt_client_overrides').insert({ client_treatment_id: ct.id, entity_type: 'concept', entity_id: C01, applicability: 'requires_review', applicability_reason: 'Check with the clinic', fields: { headline: 'Our own headline' } }).select()
  const brief = await createBrief(me, briefFor(lib, client, ct.id, 'MXP-A01-C02', 'MXP-A01'))
  const experiment = await recordHistoricalExperiment(me, { clientId: client.id, conceptId: A03C01, title: 'Old', from: '2026-09-01', to: '2026-09-30', observed: 'Seen in Ads Manager.', evidenceStatus: 'inconclusive', confidence: 'low', source: 'ads_manager' }, director)

  // The master changes: wording of two concepts, and a concept added.
  await me.from('mkt_concepts').update({ idea: 'A new idea for the meeting.', headline: 'New master headline' }).eq('id', C01).select()
  await me.from('mkt_concepts').update({ idea: 'A new idea for the presentation.', primary_text: 'Нов основен текст.' }).eq('id', C02).select()
  const { data: added } = await me.from('mkt_concepts').insert({ playbook_id: lib.playbookId, code: 'MXP-A01-C03', short_code: 'C03', title: 'Added later', idea: 'New.', origin: 'team' }).select('id').single()
  const v2 = await publishPlaybook(me, lib.playbookId, 'Wording')

  // Keep the current wording for both changed concepts; the added one is not keepable and is ignored.
  assert.equal(await acceptPlaybookUpdate(me, ct.id, { keepConceptIds: [C01, C02, (added as { id: string }).id] }), v2)
  const overrides = new Map((await rows<{ entity_id: string; applicability: string | null; applicability_reason: string | null; fields: Record<string, string> }>(db,
    `select entity_id, applicability, applicability_reason, fields from public.mkt_client_overrides where client_treatment_id = $1 and entity_type = 'concept'`, [ct.id])).map((o) => [o.entity_id, o]))
  // C01: its applicability decision and own headline untouched; the previous master idea kept; marked with the version it came from.
  assert.deepEqual(overrides.get(C01), { entity_id: C01, applicability: 'requires_review', applicability_reason: 'Check with the clinic', fields: { headline: 'Our own headline', idea: before.idea, _kept_from_version: '1' } })
  // C02 had no override: one is made with the previous wording of what changed and nothing else. Its previous primary text was empty, so there is nothing to keep for it.
  assert.deepEqual(overrides.get(C02)?.fields, { idea: beforeC02.idea, _kept_from_version: '1' })
  assert.equal(overrides.has((added as { id: string }).id), false)
  assert.equal(before.headline !== 'New master headline', true)

  // What was made keeps what it was made on.
  assert.deepEqual(await one(db, `select playbook_version, content from public.mkt_briefs where id = $1`, [brief.id]), { playbook_version: 1, content: brief.content })
  assert.equal((await one<{ playbook_version: number }>(db, `select playbook_version from public.mkt_experiments where id = $1`, [experiment])).playbook_version, 1)
  assert.equal((await one<{ playbook_version: number }>(db, `select playbook_version from public.mkt_client_treatments where id = $1`, [ct.id])).playbook_version, v2)

  // A brief written after accepting reads the kept wording; the master still reads the new one.
  const next = await createBrief(me, briefFor(lib, client, ct.id, 'MXP-A01-C02', 'MXP-A01', { format: 'static_1x1' }))
  assert.match(next.content.concept, new RegExp(beforeC02.idea.slice(0, 20)))
  assert.equal((await one<{ idea: string }>(db, `select idea from public.mkt_concepts where id = $1`, [C02])).idea, 'A new idea for the presentation.')

  // Accepting without keeping anything writes no wording.
  await acceptPlaybookUpdate(me, ctPlain.id)
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_client_overrides where client_treatment_id = $1`, [ctPlain.id])).n, 0)
  const logged = await one<{ detail: Record<string, unknown> }>(db, `select detail from public.mkt_activity where action = 'client.playbook_update_accepted' and entity_id = $1`, [ct.id])
  assert.deepEqual(logged.detail.kept_wording, ['MXP-A01-C01', 'MXP-A01-C02'])
})

test('a concept that ran only as a comparison variant counts as tested, without borrowing the verdict', async () => {
  const db = await database()
  const lib = await library(db, 'VAR')
  const director = await staff(db, 'director')
  const me = as(db, director)
  const client = await mktClient(db)
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const subject = lib.concept['VAR-A01-C01']
  const comparison = lib.concept['VAR-A01-C02']
  const cellOf = async (conceptId: string) => {
    const m = await loadMatrix(me, { clientId: client.id }, NOW)
    return m.treatments.flatMap((t) => t.angles).flatMap((a) => a.concepts).find((c) => c.concept.id === conceptId)!.cells[client.id]
  }

  const { data: exp } = await me.from('mkt_experiments').insert({ client_id: client.id, client_treatment_id: ct.id, concept_id: subject, title: 'Meeting against presentation', category: 'concept', design: 'observational', status: 'running', hypothesis: 'If we show the meeting, then more enquiries qualify, because it is specific.', start_date: '2026-10-01', review_date: '2026-10-20' }).select().single()
  await me.from('mkt_experiment_variants').insert([{ experiment_id: exp!.id, label: 'A', is_control: true, concept_id: subject }, { experiment_id: exp!.id, label: 'B', is_control: false, concept_id: comparison }])
  assert.equal((await cellOf(comparison)).evidence, 'insufficient_data')
  assert.equal((await cellOf(comparison)).runningExperiments, 1)

  await evaluateExperiment(me, exp!.id, { result: 'The meeting brought more qualified enquiries.', evidenceStatus: 'promising', confidence: 'low', decision: 'Keep the meeting.', learning: '', nextAction: '', figures: {} }, director)
  assert.equal((await cellOf(subject)).evidence, 'promising')
  // The comparison took part; the verdict was not about it.
  assert.equal((await cellOf(comparison)).evidence, 'inconclusive')
})

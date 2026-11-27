import assert from 'node:assert/strict'
import test from 'node:test'
import { FakeAiProvider } from '../lib/marketing/ai/provider.ts'
import {
  decodeAiSuggestions, encodeAiSuggestions, loadReconciliation, missingList, parseAiSuggestions, recordHistoricalExperiment, reconcileProgress,
  reconcileSummaries, saveAdChanges, saveAssetConcepts, suggestFor, suggestFromNaming, suggestFromTokens, suggestWithAi, tokenize, type Index,
} from '../lib/marketing/reconcile.ts'
import { MarketingError, assignTreatment, recordAsset } from '../lib/marketing/service.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient, staff, type Database } from './marketing-harness.mts'

/**
 * Historical reconciliation. The pure suggestions and the missing list on
 * hand-made rows, then the writes on the real migrations as a signed-in
 * director: only the ticked rows change, a suggestion is never written by
 * itself, and a remembered test is a completed, historical, observational
 * experiment that says where the knowledge came from.
 */

const TODAY = '2026-11-25'

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]

/** A hand-made index: one treatment, two angles, three concepts, one hook. */
const INDEX: Index = {
  clientCode: 'SNAP',
  angles: [
    { id: 'a1', code: 'INV-A01', short_code: 'A01', title: 'Confidence at work', playbook_id: 'p', treatmentCode: 'INV' },
    { id: 'a2', code: 'INV-A02', short_code: 'A02', title: 'Affordable monthly', playbook_id: 'p', treatmentCode: 'INV' },
  ],
  concepts: [
    { id: 'c1', code: 'INV-A01-C01', short_code: 'C01', title: 'The meeting smile', playbook_id: 'p', client_id: null, requires: [], treatmentId: 't', treatmentCode: 'INV', angleIds: ['a1'] },
    { id: 'c2', code: 'INV-A01-C02', short_code: 'C02', title: 'The presentation', playbook_id: 'p', client_id: null, requires: [], treatmentId: 't', treatmentCode: 'INV', angleIds: ['a1'] },
    { id: 'c3', code: 'INV-A02-C01', short_code: 'C01', title: 'Monthly payments', playbook_id: 'p', client_id: null, requires: ['financing'], treatmentId: 't', treatmentCode: 'INV', angleIds: ['a2'] },
  ],
  hooks: [{ id: 'h1', concept_id: 'c1', short_code: 'H01', text: 'Криете ли усмивката си?' }],
}

// --------------------------------------------------------------- pure
test('the naming convention suggests the concept, angle and hook it names, and nothing for a name it does not parse to', () => {
  const s = suggestFromNaming('CA_SNAP_INV_A01_C01_H01_STATIC45_V02', INDEX)!
  assert.deepEqual([s.conceptId, s.angleId, s.hookId, s.via], ['c1', 'a1', 'h1', 'naming'])
  assert.match(s.reason, /naming convention: INV A01 C01 H01/)
  // Short codes repeat across angles (A01-C01 and A02-C01): the angle decides which.
  assert.equal(suggestFromNaming('CA_SNAP_INV_A02_C01_STATIC11', INDEX)!.conceptId, 'c3')
  // A hook that does not exist is said, not invented.
  const missingHook = suggestFromNaming('CA_SNAP_INV_A01_C02_H09', INDEX)!
  assert.deepEqual([missingHook.conceptId, missingHook.hookId], ['c2', null])
  assert.match(missingHook.reason, /no such hook/)
  // Another client's code in the name is pointed out.
  assert.match(suggestFromNaming('CA_DIAM_INV_A01_C01', INDEX)!.reason, /client code DIAM, not SNAP/)
  for (const name of ['Summer promo video', 'CA_SNAP_INV_A09_C01', 'CA_SNAP_INV_A01', 'CA_SNAP_XYZ_A01_C01']) assert.equal(suggestFromNaming(name, INDEX), null, name)
})

test('word overlap suggests only above the minimum score, and nothing when two concepts match about equally', () => {
  assert.deepEqual(tokenize('Meeting_Smile VIDEO v2 — 4x5 за реклама'), ['meeting', 'smile', '4x5'])
  const hit = suggestFromTokens('Meeting smile reel', null, INDEX)
  assert.equal(hit.suggestion?.conceptId, 'c1')
  assert.equal(hit.suggestion?.angleId, 'a1')
  assert.match(hit.suggestion!.reason, /"meeting", "smile".*The meeting smile.*100%/)
  // One word of a two-word title is 50%: suggested at the default minimum, refused above it.
  assert.equal(suggestFromTokens('Smile ad', null, INDEX).suggestion?.conceptId, 'c1')
  assert.equal(suggestFromTokens('Smile ad', null, INDEX, { minScore: 0.75 }).suggestion, null)
  // The campaign's name counts as context.
  assert.equal(suggestFromTokens('Ad 3', 'Monthly payments push', INDEX).suggestion?.conceptId, 'c3')
  // The full code in a free-form name is exact.
  assert.match(suggestFromTokens('old INV-A02-C01 creative', null, INDEX).suggestion!.reason, /contains the concept code INV-A02-C01/)
  // Words from two titles equally: no suggestion, and it says why.
  const tie = suggestFromTokens('Presentation and payments', null, { ...INDEX, concepts: [...INDEX.concepts, { ...INDEX.concepts[0], id: 'c4', code: 'INV-A01-C04', title: 'Payments presentation' }] })
  assert.equal(tie.suggestion, null)
  assert.match(tie.why, /Ambiguous/)
  const none = suggestFromTokens('Totally unrelated', null, INDEX)
  assert.equal(none.suggestion, null)
  assert.match(none.why, /No concept title/)
  // The convention wins over words.
  assert.equal(suggestFor({ name: 'CA_SNAP_INV_A01_C02_MEETINGSMILE' }, null, INDEX).suggestion?.via, 'naming')
})

test('the missing list counts only what is missing, and progress is the share of ads classified with a known status', () => {
  const ads = [
    { id: '1', concept_id: 'c1', asset_id: 'x', publication_status: 'published', delivery_status: 'delivering', first_delivery_on: '2026-10-01' },
    { id: '2', concept_id: null, asset_id: null, publication_status: 'unknown', delivery_status: 'unknown', first_delivery_on: null },
    { id: '3', concept_id: 'c2', asset_id: null, publication_status: 'paused', delivery_status: 'unknown', first_delivery_on: '2026-09-01' },
  ] as const
  const items = missingList({
    clientCode: 'SNAP', hasCrm: false, ads: ads.map((a) => ({ ...a })), unattributed: null,
    assets: [{ id: 'x', concept_id: 'c1', status: 'approved' }, { id: 'y', concept_id: null, status: 'draft' }, { id: 'z', concept_id: null, status: 'archived' }],
    experiments: [{ concept_id: 'c1' }],
  })
  assert.deepEqual(items.map((i) => [i.key, i.count]), [
    ['ads_no_concept', 1], ['ads_no_asset', 2], ['assets_no_concept', 1], ['ads_unknown_status', 2], ['delivered_untested', 1], ['no_crm', 1],
  ])
  assert.ok(items.every((i) => i.href.startsWith('/marketing/')))
  assert.deepEqual(reconcileProgress(ads.map((a) => ({ ...a }))), { total: 3, classified: 2, confirmed: 1, done: 1, share: 1 / 3 })
  assert.equal(reconcileProgress([]).share, null)
  // With a CRM and every enquiry matched, those two lines are not there at all.
  assert.deepEqual(missingList({ clientCode: 'S', hasCrm: true, ads: [], assets: [], experiments: [], unattributed: 0 }), [])
})

test('AI suggestions keep only codes we have for ads we sent, and survive the trip through the URL', () => {
  const refs = new Map([['a1', '11111111-aaaa-4aaa-8aaa-000000000001'], ['a2', '22222222-bbbb-4bbb-8bbb-000000000002']])
  const got = parseAiSuggestions('Sure: {"suggestions":[{"ref":"a1","concept":"INV-A01-C01","reason":"Says  meeting\\nsmile"},{"ref":"a2","concept":"MADE-UP","reason":"x"},{"ref":"a9","concept":"INV-A01-C01"},{"ref":"a1","concept":"INV-A01-C02"}]}', refs, new Set(['INV-A01-C01', 'INV-A01-C02']))
  assert.deepEqual(got, [{ adId: refs.get('a1'), conceptCode: 'INV-A01-C01', reason: 'Says meeting smile' }])
  assert.deepEqual(parseAiSuggestions('not json', refs, new Set()), [])
  assert.deepEqual(decodeAiSuggestions(encodeAiSuggestions(got), [...refs.values()]), got)
  assert.deepEqual(decodeAiSuggestions('garbage', [...refs.values()]), [])
})

// ---------------------------------------------------------- the database
async function world(db: Database, code: string) {
  const lib = await library(db, code)
  const director = await staff(db, 'director')
  const me = as(db, director)
  const client = await mktClient(db, { name: `Reconcile ${code}` })
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const { data: campaign } = await me.from('mkt_campaigns').insert({ client_id: client.id, name: 'Old leads campaign' }).select('id').single()
  const ad = async (name: string, extra: Record<string, unknown> = {}) => {
    const { data, error } = await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: (campaign as { id: string }).id, name, publication_status: 'unknown', delivery_status: 'unknown', status_source: 'import', ...extra }).select('id').single()
    assert.equal(error, null)
    return (data as { id: string }).id
  }
  return { lib, director, me, client, ct, ad, campaignId: (campaign as { id: string }).id }
}

test('loading a client reports what is unknown on the real migrations, and a suggestion shown is not a value saved', async () => {
  const db = await database()
  const { lib, me, client, ad } = await world(db, 'RCA')
  const named = await ad(`CA_${client.code}_RCA_A01_C01_H01_STATIC45_V01`)
  const free = await ad('The meeting reel')
  await ad('Spring video 3')
  await recordAsset(me, { clientId: client.id, title: 'Old file', kind: 'image', source: 'upload', storagePath: 'r/1.png' })

  const r = await loadReconciliation(me, (await one(db, `select * from public.mkt_clients where id = $1`, [client.id])) as never, TODAY)
  assert.deepEqual(r.missing.map((m) => [m.key, m.count]), [['ads_no_concept', 3], ['ads_no_asset', 3], ['assets_no_concept', 1], ['ads_unknown_status', 3], ['no_crm', 1]])
  assert.deepEqual(r.progress, { total: 3, classified: 0, confirmed: 0, done: 0, share: 0 })
  assert.ok(r.index.concepts.some((c) => c.code === 'RCA-A01-C01'))

  const s1 = suggestFor(r.ads.find((a) => a.id === named)!, null, r.index).suggestion!
  assert.deepEqual([s1.via, s1.conceptId, s1.hookId], ['naming', lib.concept['RCA-A01-C01'], lib.hook['RCA-A01-C01/H01']])
  const s2 = suggestFor(r.ads.find((a) => a.id === free)!, null, r.index).suggestion!
  assert.deepEqual([s2.via, s2.conceptId], ['tokens', lib.concept['RCA-A01-C01']])
  // Shown, not saved: every ad is exactly as imported.
  assert.deepEqual(await rows(db, `select concept_id, angle_id, hook_id, publication_status, delivery_status from public.mkt_ads where client_id = $1 group by 1,2,3,4,5`, [client.id]),
    [{ concept_id: null, angle_id: null, hook_id: null, publication_status: 'unknown', delivery_status: 'unknown' }])

  const summary = (await reconcileSummaries(me, [{ id: client.id, organization_id: null }])).get(client.id)!
  assert.deepEqual([summary.ads, summary.unclassified, summary.unknownStatus, summary.assetsNoConcept, summary.noCrm, summary.share], [3, 3, 3, 1, true, 0])
})

test('the AI is sent names and codes only, its use is recorded, and nothing it says is written to an ad', async () => {
  const db = await database()
  const { director, me, client, ad } = await world(db, 'RCB')
  const id = await ad('Meeting smile 2024', { first_delivery_on: '2024-05-01' })
  await db.query(`insert into public.mkt_performance (client_id, ad_id, day, spend, impressions, clicks, source) values ($1, $2, '2024-05-01', 123.45, 9876, 55, 'import')`, [client.id, id])
  const r = await loadReconciliation(me, (await one(db, `select * from public.mkt_clients where id = $1`, [client.id])) as never, TODAY)
  const provider = new FakeAiProvider((req) => {
    const body = JSON.parse(req.messages[0].content) as { ads: { ref: string }[] }
    return JSON.stringify({ suggestions: [{ ref: body.ads[0].ref, concept: 'RCB-A01-C01', reason: 'Name says meeting' }] })
  })
  const got = await suggestWithAi(me, provider, r.ads.map((a) => ({ id: a.id, name: a.name, campaign: 'Old leads campaign' })), r.index.concepts)
  assert.deepEqual(got.map((g) => [g.adId, g.conceptCode]), [[id, 'RCB-A01-C01']])
  const sent = JSON.stringify(provider.calls[0])
  for (const forbidden of ['123.45', '9876', 'spend', 'impressions', client.id, id]) assert.ok(!sent.includes(forbidden), forbidden)
  assert.deepEqual(Object.keys(JSON.parse(provider.calls[0].messages[0].content)).sort(), ['ads', 'concepts'])
  assert.deepEqual(await rows(db, `select purpose, provider, ok, tokens_in, user_id from public.mkt_ai_usage where user_id = $1`, [director]), [{ purpose: 'reconcile_classify', provider: 'fake', ok: true, tokens_in: 100, user_id: director }])
  assert.equal((await one<{ concept_id: string | null }>(db, `select concept_id from public.mkt_ads where id = $1`, [id])).concept_id, null)

  // A failed call is recorded as failed and refused in words.
  const failing = new FakeAiProvider('x', Object.assign(new Error('nope'), { kind: 'rate_limit' }) as never)
  await assert.rejects(suggestWithAi(me, failing, [{ id, name: 'x', campaign: null }], r.index.concepts), (e: Error) => e instanceof MarketingError && /rate limit/.test(e.message))
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_ai_usage where user_id = $1 and not ok and error_code = 'rate_limit'`, [director])).n, 1)
})

test('saving writes only the ticked rows, logs each one, and refuses what does not belong to the client', async () => {
  const db = await database()
  const { lib, director, me, client, ad } = await world(db, 'RCC')
  const [a, b, c] = [await ad('Ad A'), await ad('Ad B'), await ad('Ad C')]
  const r = await loadReconciliation(me, (await one(db, `select * from public.mkt_clients where id = $1`, [client.id])) as never, TODAY)

  // Bulk: one concept and a status for two of the three ads.
  const saved = await saveAdChanges(me, client, r.index, [a, b].map((adId) => ({ adId, conceptId: lib.concept['RCC-A01-C02'], publication: 'paused' as const, delivery: 'stopped' as const, verified: true })), director)
  assert.equal(saved, 2)
  const after = new Map((await rows<{ id: string; concept_id: string | null; angle_id: string | null; publication_status: string; delivery_status: string; status_source: string; status_confirmed_by: string | null }>(db,
    `select id, concept_id, angle_id, publication_status, delivery_status, status_source, status_confirmed_by from public.mkt_ads where client_id = $1`, [client.id])).map((x) => [x.id, x]))
  for (const id of [a, b]) {
    // The concept's home angle comes with it; the status is a person's and stamped as theirs.
    assert.deepEqual({ ...after.get(id), id: undefined }, { id: undefined, concept_id: lib.concept['RCC-A01-C02'], angle_id: lib.angle['RCC-A01'], publication_status: 'paused', delivery_status: 'stopped', status_source: 'manual', status_confirmed_by: director })
  }
  assert.deepEqual({ ...after.get(c), id: undefined }, { id: undefined, concept_id: null, angle_id: null, publication_status: 'unknown', delivery_status: 'unknown', status_source: 'import', status_confirmed_by: null })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'ad.reconciled' and client_id = $1`, [client.id])).n, 2)

  // The other concept serves A01 and A03: choosing A03 is allowed, an angle it does not serve is not.
  await saveAdChanges(me, client, r.index, [{ adId: c, conceptId: lib.concept['RCC-A01-C02'], angleId: lib.angle['RCC-A03'] }], director)
  assert.equal((await one<{ angle_id: string }>(db, `select angle_id from public.mkt_ads where id = $1`, [c])).angle_id, lib.angle['RCC-A03'])
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: c, conceptId: lib.concept['RCC-A01-C02'], angleId: lib.angle['RCC-A02'] }], director), /does not serve that angle/)
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: c, hookId: lib.hook['RCC-A01-C01/H01'] }], director), /hook belongs to another concept/)
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: c, treatmentId: crypto.randomUUID() }], director), /not a concept of the treatment/)
  // Unknown stays unknown: it can be kept, but not verified.
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: c, verified: true }], director), /Unknown stays unknown/)
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: c, publication: 'paused', delivery: 'delivering' }], director), /delivering is published/)
  await assert.rejects(saveAdChanges(me, client, r.index, [], director), /Tick the rows/)
  // Another client's ad is not this client's to change.
  const other = await world(db, 'RCX')
  const theirs = await other.ad('Theirs')
  await assert.rejects(saveAdChanges(me, client, r.index, [{ adId: theirs, conceptId: lib.concept['RCC-A01-C01'] }], director), /not this client's/)

  // Creatives: the concept, its home angle and the treatment are set; another concept's hook is refused.
  const { asset } = await recordAsset(me, { clientId: client.id, title: 'Old', kind: 'image', source: 'upload', storagePath: 'r/2.png' })
  assert.equal(await saveAssetConcepts(me, client, r.index, [{ assetId: asset.id, conceptId: lib.concept['RCC-A01-C01'], hookId: lib.hook['RCC-A01-C01/H02'] }]), 1)
  assert.deepEqual(await one(db, `select concept_id, angle_id, hook_id, treatment_id from public.mkt_assets where id = $1`, [asset.id]),
    { concept_id: lib.concept['RCC-A01-C01'], angle_id: lib.angle['RCC-A01'], hook_id: lib.hook['RCC-A01-C01/H02'], treatment_id: lib.treatmentId })
  await assert.rejects(saveAssetConcepts(me, client, r.index, [{ assetId: asset.id, conceptId: lib.concept['RCC-A01-C02'], hookId: lib.hook['RCC-A01-C01/H01'] }]), /hook belongs to another concept/)

  // A reviewer may read and may not write.
  const reviewer = await staff(db, 'reviewer')
  const refused = await saveAdChanges(as(db, reviewer), client, r.index, [{ adId: c, publication: 'paused', delivery: 'stopped' }], reviewer).then(() => null, (e: Error) => e)
  assert.ok(refused instanceof Error)
  assert.equal((await one<{ publication_status: string }>(db, `select publication_status from public.mkt_ads where id = $1`, [c])).publication_status, 'unknown')
})

test('a remembered test is a completed, historical, observational experiment that names its source, dated to when it was observed', async () => {
  const db = await database()
  const { lib, director, me, client, ct } = await world(db, 'RCD')
  const base = { clientId: client.id, conceptId: lib.concept['RCD-A01-C01'], title: 'Meeting concept, spring 2025', from: '2025-03-01', to: '2025-04-15', observed: 'More qualified enquiries than the other ad in the same ad set, by the clinic\'s count.', evidenceStatus: 'promising' as const, confidence: 'low' as const, source: 'spreadsheet' }
  const id = await recordHistoricalExperiment(me, base, director)
  const e = await one<Record<string, unknown>>(db, `select status, design, evidence_status, confidence, evaluation, evaluated_at::text, playbook_version, client_treatment_id, angle_id, start_date::text, review_date::text from public.mkt_experiments where id = $1`, [id])
  assert.deepEqual(e, {
    status: 'completed', design: 'observational', evidence_status: 'promising', confidence: 'low',
    evaluation: { historical: true, source: 'spreadsheet', observed_from: '2025-03-01', observed_to: '2025-04-15' },
    evaluated_at: '2025-04-15 12:00:00+00', playbook_version: ct.playbook_version, client_treatment_id: ct.id, angle_id: lib.angle['RCD-A01'],
    start_date: '2025-03-01', review_date: '2025-04-15',
  })
  assert.equal((await one<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'experiment.historical_recorded' and entity_id = $1`, [id])).n, 1)
  // Nothing to record is nothing recorded; a source is required; a test that ends in the future is not historical.
  await assert.rejects(recordHistoricalExperiment(me, { ...base, observed: '  ' }, director), /unknown stays unknown/)
  await assert.rejects(recordHistoricalExperiment(me, { ...base, source: 'rumour' }, director), /where this knowledge comes from/)
  await assert.rejects(recordHistoricalExperiment(me, { ...base, to: '2999-01-01' }, director), /has ended/)
  await assert.rejects(recordHistoricalExperiment(me, { ...base, from: '2025-05-01' }, director), /cannot end before it starts/)
  // A concept outside the client's treatments is refused.
  const elsewhere = await library(db, 'RCE', await user(db, true))
  await assert.rejects(recordHistoricalExperiment(me, { ...base, conceptId: elsewhere.concept['RCE-A01-C01'] }, director), /not in a treatment this client has/)
})

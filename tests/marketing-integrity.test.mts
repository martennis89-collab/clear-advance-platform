import assert from 'node:assert/strict'
import test from 'node:test'
import { guessMapping, planPerformanceImport, type ImportPlan } from '../lib/marketing/csv.ts'
import { sumDelivery } from '../lib/marketing/metrics.ts'
import { MarketingError, assignTreatment, createBrief, importPerformance, recordAsset, rollbackImport, type NewBrief } from '../lib/marketing/service.ts'
import { campaignDelivery } from '../lib/marketing/status.ts'
import type { Performance } from '../lib/marketing/types.ts'
import { commerceDatabase } from './commerce-test-db.mts'
import { clinic, database, lead, rows, user } from './followup-harness.mts'
import { as, library, mktClient, mktTables, sqlAs, staff, type Database, type Library, type MktClient } from './marketing-harness.mts'

/**
 * The four release defects of the Marketing OS, each closed in the database
 * (migration 0039) and pinned here on the real migrations, acting as signed-in
 * members of staff under row level security:
 *
 *   1. an approved creative, brief or offer cannot be changed and stay approved,
 *      and an ad keeps the exact creative version it carries;
 *   2. a campaign made here is published only after approval, and one that was
 *      already running at the platform is never recorded as approved here;
 *   3. an import never destroys figures, and rolling one back restores them;
 *   4. deleting a clinic leaves the agency's marketing history intact and
 *      linked to nothing.
 */

const TODAY = '2026-11-25'
const DENIED = '42501'
const REFUSED = '23514'

const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

async function world(db: Database, code: string) {
  const lib = await library(db, code)
  const director = await staff(db, 'director')
  const client = await mktClient(db)
  const ct = await assignTreatment(as(db, director), client.id, lib.treatmentId, TODAY, { tasks: false })
  return { lib, director, client, ct, me: as(db, director) }
}

const briefFor = (lib: Library, client: MktClient, ctId: string, o: Partial<NewBrief> = {}): NewBrief => ({
  clientId: client.id, clientTreatmentId: ctId, conceptId: lib.concept[`${lib.code}-A01-C01`], angleId: lib.angle[`${lib.code}-A01`],
  hookId: lib.hook[`${lib.code}-A01-C01/H01`], offerId: null, awareness: 2, format: 'static_4x5', cta: '', visualDirection: '', objective: 'Consultations', ...o,
})

// ===================================================== 1. approved assets
test('an approved creative keeps its file: a swap is refused, a material edit makes it a draft, filing stays editable, and the history says so', async () => {
  const db = await database()
  const { lib, client, ct, me, director } = await world(db, 'AAI')
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  const { asset } = await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'Meeting', kind: 'image', source: 'upload', storagePath: 'aai/v1.png', sha256: 'a'.repeat(64), rightsConfirmed: true, prompt: 'Calm office' })
  const state = () => one<{ status: string; approved_by: string | null; title: string; tags: string[] }>(db, `select status, approved_by, title, tags from public.mkt_assets where id = $1`, [asset.id])
  const history = () => rows<{ status: string; asset_version: number; sha256: string | null; storage_path: string | null; changed: string[]; decided_by: string | null }>(db,
    `select status, asset_version, sha256, storage_path, changed, decided_by from public.mkt_asset_approvals where asset_id = $1 order by decided_at, status`, [asset.id])

  // Approving: the approver is whoever is signed in, whatever the request names.
  const someoneElse = await staff(db, 'strategist')
  assert.equal((await me.from('mkt_assets').update({ status: 'approved', approved_by: someoneElse }).eq('id', asset.id).select()).error, null)
  assert.deepEqual([(await state()).status, (await state()).approved_by], ['approved', director])
  assert.deepEqual(await history(), [{ status: 'approved', asset_version: 1, sha256: 'a'.repeat(64), storage_path: 'aai/v1.png', changed: [], decided_by: director }])

  // The file itself cannot change under an approval: not the path, not the link, not the bytes.
  for (const patch of [{ storage_path: 'aai/swapped.png' }, { external_url: 'https://example.test/other.png' }, { sha256: 'b'.repeat(64) }]) {
    const refused = await me.from('mkt_assets').update(patch).eq('id', asset.id).select()
    assert.equal(refused.error?.code, REFUSED, JSON.stringify(patch))
    assert.match(refused.error!.message!, /Upload a new version instead/)
  }
  // The service role is held to it too: it is about the data, not about who asks.
  assert.equal((await as(db).from('mkt_assets').update({ storage_path: 'aai/worker.png' }).eq('id', asset.id).select()).error?.code, REFUSED)
  assert.equal((await one<{ storage_path: string }>(db, `select storage_path from public.mkt_assets where id = $1`, [asset.id])).storage_path, 'aai/v1.png')

  // The team's own filing is not what was approved.
  assert.equal((await me.from('mkt_assets').update({ title: 'Meeting, final', tags: ['q4'], favorite: true, review_note: 'Looks right' }).eq('id', asset.id).select()).error, null)
  assert.deepEqual(await state(), { status: 'approved', approved_by: director, title: 'Meeting, final', tags: ['q4'] })

  // Anything that was approved, changed: the approval goes, in the database, and the history records why.
  const producer = await staff(db, 'producer')
  assert.equal((await as(db, producer).from('mkt_assets').update({ prompt: 'A different scene' }).eq('id', asset.id).select()).error, null)
  assert.deepEqual([(await state()).status, (await state()).approved_by], ['draft', null])
  assert.deepEqual((await history()).map((h) => [h.status, h.changed, h.decided_by]), [['approved', [], director], ['invalidated', ['prompt'], producer]])
  assert.equal(await count(db, `public.mkt_activity where action = 'asset.approval_invalidated' and entity_id = $1`, [asset.id]), 1)

  // Each approval-relevant column, one at a time.
  for (const patch of [{ rights_confirmed: false }, { contains_patient: true, patient_consent_ref: 'C-1' }, { compliance: { claims: true } }, { format: 'static_1x1' }, { concept_id: lib.concept['AAI-A01-C02'] }, { width: 1080 }]) {
    await db.query(`update public.mkt_assets set status = 'approved', rights_confirmed = true, approved_by = $2 where id = $1`, [asset.id, director])
    assert.equal((await me.from('mkt_assets').update(patch).eq('id', asset.id).select()).error, null, JSON.stringify(patch))
    assert.equal((await state()).status, 'draft', JSON.stringify(patch))
  }
  // "Ready" holds the approval the same way, and keeps who approved it.
  await me.from('mkt_assets').update({ status: 'approved', rights_confirmed: true, contains_patient: false }).eq('id', asset.id)
  assert.equal((await me.from('mkt_assets').update({ status: 'ready', approved_by: producer }).eq('id', asset.id).select()).error, null)
  assert.deepEqual([(await state()).status, (await state()).approved_by], ['ready', director])
  assert.equal((await me.from('mkt_assets').update({ mime: 'image/webp' }).eq('id', asset.id).select()).error, null)
  assert.equal((await state()).status, 'draft')
  // Sent back by a person without any change: a withdrawal, not an invalidation.
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', asset.id)
  await me.from('mkt_assets').update({ status: 'revision_requested' }).eq('id', asset.id)
  assert.deepEqual((await history()).at(-1)!.status, 'revoked')
  // Nobody can write the history by hand, or change it.
  assert.equal((await sqlAs(db, director, `insert into public.mkt_asset_approvals (asset_id, asset_version, status) values ($1, 1, 'approved')`, [asset.id])).error?.code, DENIED)
  assert.equal((await sqlAs(db, director, `update public.mkt_asset_approvals set status = 'approved'`)).error?.code, DENIED)
  assert.equal((await sqlAs(db, director, `delete from public.mkt_asset_approvals`)).error?.code, DENIED)
})

test('a new version of an approved creative starts as a draft; the approved one stays approved and stays on its ads, at its exact version', async () => {
  const db = await database()
  const { lib, client, ct, me, director } = await world(db, 'AVR')
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  const { asset: v1 } = await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'v1', kind: 'image', source: 'upload', storagePath: 'avr/v1.png', sha256: '1'.repeat(64), rightsConfirmed: true })
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', v1.id)
  const campaign = await one<{ id: string }>(db, `insert into public.mkt_campaigns (client_id, name) values ($1, 'AVR plan') returning id`, [client.id])
  const ad = (await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: campaign.id, name: 'AVR ad', asset_id: v1.id, publication_status: 'published', delivery_status: 'delivering', status_source: 'manual' }).select().single()).data as { id: string; asset_version: number; asset_sha256: string }
  assert.deepEqual([ad.asset_version, ad.asset_sha256], [1, '1'.repeat(64)])

  const { asset: v2, duplicateOf } = await recordAsset(me, { clientId: client.id, parentId: v1.id, title: 'v2', kind: 'image', source: 'upload', storagePath: 'avr/v2.png', sha256: '2'.repeat(64), rightsConfirmed: true })
  assert.equal(duplicateOf, null)
  assert.deepEqual([v2.version, v2.status, v2.parent_id, v2.approved_by], [2, 'draft', v1.id, null])
  assert.deepEqual(await one(db, `select status, approved_by from public.mkt_assets where id = $1`, [v1.id]), { status: 'approved', approved_by: director })

  // The unapproved version cannot silently take the approved one's place on a published ad.
  const swap = await me.from('mkt_ads').update({ asset_id: v2.id }).eq('id', ad.id).select()
  assert.equal(swap.error?.code, REFUSED)
  assert.match(swap.error!.message!, /only an approved creative can be put on a published ad/)
  // Nor be put on a new published ad.
  assert.equal((await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: campaign.id, name: 'Shortcut', asset_id: v2.id, publication_status: 'published', status_source: 'manual' })).error?.code, REFUSED)
  // An ad not yet published may carry a draft, as a plan.
  assert.equal((await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: campaign.id, name: 'Planned', asset_id: v2.id, publication_status: 'not_published', status_source: 'manual' })).error, null)
  // Nor can the planned ad be marked published while its creative is still a draft.
  const planned = await me.from('mkt_ads').select('id').eq('name', 'Planned').eq('campaign_id', campaign.id).single()
  const publish = await me.from('mkt_ads').update({ publication_status: 'published' }).eq('id', planned.data!.id).select()
  assert.equal(publish.error?.code, REFUSED)
  assert.match(publish.error!.message!, /only an approved creative can be put on a published ad/)
  // Calling the ad "imported" does not get round that on a campaign made here:
  // what counts is where the CAMPAIGN came from, which a person cannot set.
  assert.equal((await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: campaign.id, name: 'Relabelled', asset_id: v2.id, publication_status: 'published', status_source: 'import' })).error?.code, REFUSED)
  // On a campaign that was already running at the platform, linking the
  // creative it ran with records history, approved here or not.
  const external = await me.from('mkt_campaigns').insert({ client_id: client.id, name: 'Seen at Meta', origin: 'external', data_source: 'import', status: 'published', external_status: 'ACTIVE' }).select().single()
  assert.equal(external.error, null)
  assert.equal((await me.from('mkt_ads').insert({ client_id: client.id, campaign_id: external.data!.id, name: 'Seen at Meta', asset_id: v2.id, publication_status: 'published', status_source: 'import' })).error, null)

  // Once v2 is approved it may replace v1, and the ad records the new exact version.
  await me.from('mkt_assets').update({ status: 'approved' }).eq('id', v2.id)
  assert.equal((await me.from('mkt_ads').update({ asset_id: v2.id }).eq('id', ad.id).select()).error, null)
  assert.deepEqual(await one(db, `select asset_id, asset_version, asset_sha256 from public.mkt_ads where id = $1`, [ad.id]), { asset_id: v2.id, asset_version: 2, asset_sha256: '2'.repeat(64) })
  // The stamp is the database's: it cannot be typed.
  await me.from('mkt_ads').update({ asset_version: 9, asset_sha256: 'forged' }).eq('id', ad.id)
  assert.deepEqual(await one(db, `select asset_version, asset_sha256 from public.mkt_ads where id = $1`, [ad.id]), { asset_version: 2, asset_sha256: '2'.repeat(64) })
  // Another client's creative cannot be put on this client's ad at all.
  const other = await mktClient(db)
  const theirs = await one<{ id: string }>(db, `insert into public.mkt_assets (client_id, title, kind, storage_path, rights_confirmed, status) values ($1, 'Theirs', 'image', 'x/y.png', true, 'approved') returning id`, [other.id])
  assert.equal((await me.from('mkt_ads').update({ asset_id: theirs.id }).eq('id', ad.id).select()).error?.code, REFUSED)

  // "Status confirmed by" is whoever confirmed it.
  const producer = await staff(db, 'producer')
  await as(db, producer).from('mkt_ads').update({ publication_status: 'paused', delivery_status: 'stopped', status_confirmed_by: director, status_confirmed_at: '2020-01-01T00:00:00Z' }).eq('id', ad.id)
  const confirmed = await one<{ status_confirmed_by: string; at: string }>(db, `select status_confirmed_by, status_confirmed_at::text as at from public.mkt_ads where id = $1`, [ad.id])
  assert.equal(confirmed.status_confirmed_by, producer)
  assert.ok(!confirmed.at.startsWith('2020'))
})

test('an approved brief or offer changed directly loses its approval, and every approver is the person signed in', async () => {
  const db = await database()
  const { lib, client, ct, me, director } = await world(db, 'BOI')
  const strategist = await staff(db, 'strategist')
  const producer = await staff(db, 'producer')
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  // Approved by the strategist, although the request names the director.
  assert.equal((await as(db, strategist).from('mkt_briefs').update({ status: 'approved', approved_by: director }).eq('id', brief.id).select()).error, null)
  const briefState = () => one<{ status: string; approved_by: string | null }>(db, `select status, approved_by from public.mkt_briefs where id = $1`, [brief.id])
  assert.deepEqual(await briefState(), { status: 'approved', approved_by: strategist })
  // The approver cannot be rewritten afterwards either.
  await as(db, producer).from('mkt_briefs').update({ approved_by: producer }).eq('id', brief.id)
  assert.deepEqual(await briefState(), { status: 'approved', approved_by: strategist })
  // Its title is filing; its content is what was approved. A direct update cannot keep the approval editBrief would drop.
  await as(db, producer).from('mkt_briefs').update({ title: 'Renamed' }).eq('id', brief.id)
  assert.equal((await briefState()).status, 'approved')
  for (const patch of [{ content: { ...brief.content, headline: 'Changed' } }, { prompt: 'Something else' }, { hook_id: lib.hook['BOI-A01-C01/H02'] }]) {
    await db.query(`update public.mkt_briefs set status = 'approved', approved_by = $2 where id = $1`, [brief.id, strategist])
    assert.equal((await as(db, producer).from('mkt_briefs').update(patch).eq('id', brief.id).select()).error, null)
    assert.deepEqual(await briefState(), { status: 'draft', approved_by: null }, JSON.stringify(patch))
  }
  assert.equal(await count(db, `public.mkt_activity where action = 'brief.approval_invalidated' and entity_id = $1`, [brief.id]), 3)

  const offer = await one<{ id: string }>(db, `insert into public.mkt_offers (client_id, title, body) values ($1, 'Consultation', '{"outcome":"A plan"}') returning id`, [client.id])
  await as(db, strategist).from('mkt_offers').update({ status: 'approved', approved_by: producer }).eq('id', offer.id)
  assert.deepEqual(await one(db, `select status, approved_by from public.mkt_offers where id = $1`, [offer.id]), { status: 'approved', approved_by: strategist })
  await as(db, producer).from('mkt_offers').update({ score: { clarity: 4 } }).eq('id', offer.id)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_offers where id = $1`, [offer.id])).status, 'approved')
  await as(db, producer).from('mkt_offers').update({ body: { outcome: 'A promise' } }).eq('id', offer.id)
  assert.deepEqual(await one(db, `select status, approved_by from public.mkt_offers where id = $1`, [offer.id]), { status: 'draft', approved_by: null })

  // Reports, knowledge and prompts: the approver is the caller.
  const report = await one<{ id: string }>(db, `insert into public.mkt_reports (client_id, title, period_from, period_to) values ($1, 'Oct', '2026-10-01', '2026-10-31') returning id`, [client.id])
  await as(db, strategist).from('mkt_reports').update({ status: 'approved', approved_by: director }).eq('id', report.id)
  assert.equal((await one<{ approved_by: string }>(db, `select approved_by from public.mkt_reports where id = $1`, [report.id])).approved_by, strategist)
  const knowledge = await one<{ id: string }>(db, `select id from public.mkt_knowledge where code = 'K-BOI-2'`)
  await me.from('mkt_knowledge').update({ status: 'approved', approved_by: strategist }).eq('id', knowledge.id)
  assert.equal((await one<{ approved_by: string }>(db, `select approved_by from public.mkt_knowledge where id = $1`, [knowledge.id])).approved_by, director)
  await me.from('mkt_prompts').update({ status: 'approved', approved_by: strategist }).eq('code', 'prompt_boi')
  assert.equal((await one<{ approved_by: string }>(db, `select approved_by from public.mkt_prompts where code = 'prompt_boi'`)).approved_by, director)
  // A draft inserted with an approver names nobody.
  const drafted = await as(db, producer).from('mkt_offers').insert({ client_id: client.id, title: 'Draft', approved_by: director }).select().single()
  assert.equal((drafted.data as { approved_by: string | null }).approved_by, null)
})

// ===================================================== 2. campaign approval
test('a campaign made here moves only through the workflow; nobody can insert or push it to approved, ready or published', async () => {
  const db = await database()
  const { client, me, director } = await world(db, 'CWF')
  const producer = await staff(db, 'producer')
  const strategist = await staff(db, 'strategist')
  const them = as(db, producer)
  const state = (id: string) => one<{ status: string; approved_by: string | null }>(db, `select status, approved_by from public.mkt_campaigns where id = $1`, [id])

  // Not by inserting it that way, whoever asks.
  assert.equal((await them.from('mkt_campaigns').insert({ client_id: client.id, name: 'Shortcut', status: 'approved' })).error?.code, DENIED)
  for (const status of ['ready', 'published', 'paused', 'approved']) {
    const refused = await me.from('mkt_campaigns').insert({ client_id: client.id, name: 'Shortcut', status, approved_by: director })
    assert.equal(refused.error?.code, REFUSED, status)
  }
  // An internal record cannot pretend to have come from the platform.
  assert.equal((await me.from('mkt_campaigns').insert({ client_id: client.id, name: 'Shortcut', origin: 'external', status: 'published' })).error?.code, REFUSED)
  assert.equal(await count(db, `public.mkt_campaigns where name = 'Shortcut'`), 0)

  const id = ((await them.from('mkt_campaigns').insert({ client_id: client.id, name: 'CWF plan', approved_by: director }).select().single()).data as { id: string }).id
  assert.deepEqual(await state(id), { status: 'draft', approved_by: null })
  // Skipping steps is refused for everyone, an approver included.
  for (const status of ['approved', 'ready', 'published']) assert.ok((await me.from('mkt_campaigns').update({ status }).eq('id', id).select()).error, status)
  assert.equal((await them.from('mkt_campaigns').update({ status: 'awaiting_approval' }).eq('id', id).select()).error, null)
  assert.equal((await them.from('mkt_campaigns').update({ status: 'approved' }).eq('id', id).select()).error?.code, DENIED)
  for (const status of ['ready', 'published']) assert.equal((await me.from('mkt_campaigns').update({ status }).eq('id', id).select()).error?.code, REFUSED, status)
  assert.equal((await state(id)).status, 'awaiting_approval')

  // Approved by an approver, who is recorded whatever the request says.
  assert.equal((await as(db, strategist).from('mkt_campaigns').update({ status: 'approved', approved_by: producer }).eq('id', id).select()).error, null)
  assert.deepEqual(await state(id), { status: 'approved', approved_by: strategist })
  // From here a writer takes it on: ready, published (a record of what the team did in Ads Manager), paused, resumed.
  for (const status of ['ready', 'published', 'paused', 'published']) {
    assert.equal((await them.from('mkt_campaigns').update({ status, approved_by: producer }).eq('id', id).select()).error, null, status)
    assert.deepEqual(await state(id), { status, approved_by: strategist })
  }
  // The origin is a fact about the record.
  assert.equal((await me.from('mkt_campaigns').update({ origin: 'external' }).eq('id', id).select()).error?.code, REFUSED)
  // Archived and back to draft: the approval does not survive it, so it cannot be published again without approval.
  await them.from('mkt_campaigns').update({ status: 'archived' }).eq('id', id)
  assert.deepEqual(await state(id), { status: 'archived', approved_by: strategist })
  await them.from('mkt_campaigns').update({ status: 'draft' }).eq('id', id)
  assert.deepEqual(await state(id), { status: 'draft', approved_by: null })

  // Returning to draft from any approval step clears the approver.
  const second = ((await them.from('mkt_campaigns').insert({ client_id: client.id, name: 'CWF second', status: 'awaiting_approval' }).select().single()).data as { id: string }).id
  await me.from('mkt_campaigns').update({ status: 'approved' }).eq('id', second)
  await them.from('mkt_campaigns').update({ status: 'ready' }).eq('id', second)
  await them.from('mkt_campaigns').update({ status: 'draft' }).eq('id', second)
  assert.deepEqual(await state(second), { status: 'draft', approved_by: null })
  await them.from('mkt_campaigns').update({ status: 'awaiting_approval' }).eq('id', second)
  assert.equal((await them.from('mkt_campaigns').update({ status: 'published' }).eq('id', second).select()).error?.code, REFUSED)
  // A row that reached "approved" without an approver on record (an old row) cannot go on to ready.
  await db.query(`update public.mkt_campaigns set status = 'approved', approved_by = null where id = $1`, [second])
  const unapproved = await them.from('mkt_campaigns').update({ status: 'ready' }).eq('id', second).select()
  assert.equal(unapproved.error?.code, REFUSED)
  assert.match(unapproved.error!.message!, /not been approved by an approver/)
})

const SHEET = ['Day', 'Campaign name', 'Campaign ID', 'Ad set name', 'Ad name', 'Ad ID', 'Amount spent (EUR)', 'Impressions', 'Reach', 'Link clicks', 'Landing page views', 'Leads']
const planOf = (...lines: (string | number)[][]): ImportPlan => planPerformanceImport([SHEET, ...lines.map((l) => l.map(String))], guessMapping(SHEET))

test('a campaign that was already running is recorded as externally live, never as approved; it can be reviewed, paused, archived or adopted', async () => {
  const db = await database()
  const { client, me, director } = await world(db, 'EXT')
  const producer = await staff(db, 'producer')
  const them = as(db, producer)
  await importPerformance(them, client.id, planOf(['2026-11-01', 'Running at Meta', 'ext_1', '', 'Ad', 'ext_ad', '10', 1000, '', 10, '', '']), 'ext.csv')
  const campaign = await one<{ id: string; origin: string; status: string; external_status: string; approved_by: string | null; review_status: string }>(db,
    `select id, origin, status, external_status, approved_by, review_status from public.mkt_campaigns where client_id = $1`, [client.id])
  // A producer could import it: recording reality is not approving anything.
  assert.deepEqual({ ...campaign, id: undefined }, { id: undefined, origin: 'external', status: 'published', external_status: 'unknown', approved_by: null, review_status: 'not_reviewed' })
  const state = () => one<Record<string, unknown>>(db, `select status, approved_by, review_status, reviewed_by, adopted_at is not null as adopted from public.mkt_campaigns where id = $1`, [campaign.id])

  // Nobody approves it as it is: not the status, not the approver column, not a director.
  for (const patch of [{ approved_by: director }, { status: 'approved' }, { status: 'ready' }, { status: 'draft' }]) {
    assert.ok((await me.from('mkt_campaigns').update(patch).eq('id', campaign.id).select()).error, JSON.stringify(patch))
  }
  // Nor can it be turned into a hand-made record to escape the rule.
  assert.equal((await me.from('mkt_campaigns').update({ data_source: 'manual' }).eq('id', campaign.id).select()).error?.code, REFUSED)
  assert.equal((await me.from('mkt_campaigns').update({ origin: 'internal' }).eq('id', campaign.id).select()).error?.code, REFUSED)

  // Reviewed: a person looked at it. It needs the approve permission, records who, and is not approval.
  assert.equal((await them.from('mkt_campaigns').update({ review_status: 'reviewed' }).eq('id', campaign.id).select()).error?.code, DENIED)
  assert.equal((await me.from('mkt_campaigns').update({ review_status: 'reviewed', reviewed_by: producer }).eq('id', campaign.id).select()).error, null)
  assert.deepEqual(await state(), { status: 'published', approved_by: null, review_status: 'reviewed', reviewed_by: director, adopted: false })
  // A made-here campaign has nothing to review in this sense.
  const internal = await one<{ id: string }>(db, `insert into public.mkt_campaigns (client_id, name) values ($1, 'Internal') returning id`, [client.id])
  assert.equal((await me.from('mkt_campaigns').update({ review_status: 'reviewed' }).eq('id', internal.id).select()).error?.code, REFUSED)

  // Our record of it can be paused (and follows the platform back to published) and archived.
  for (const status of ['paused', 'published', 'paused']) assert.equal((await them.from('mkt_campaigns').update({ status }).eq('id', campaign.id).select()).error, null, status)
  // adopted_at is set by adoption only.
  await them.from('mkt_campaigns').update({ adopted_at: '2026-01-01T00:00:00Z' }).eq('id', campaign.id)
  assert.equal((await state()).adopted, false)

  // Adopted: from now on it follows our workflow and is published again only after approval.
  assert.equal((await them.from('mkt_campaigns').update({ status: 'awaiting_approval' }).eq('id', campaign.id).select()).error, null)
  assert.deepEqual(await state(), { status: 'awaiting_approval', approved_by: null, review_status: 'reviewed', reviewed_by: director, adopted: true })
  assert.equal((await them.from('mkt_campaigns').update({ status: 'published' }).eq('id', campaign.id).select()).error?.code, REFUSED)
  assert.equal((await them.from('mkt_campaigns').update({ status: 'approved' }).eq('id', campaign.id).select()).error?.code, DENIED)
  await me.from('mkt_campaigns').update({ status: 'approved' }).eq('id', campaign.id)
  await them.from('mkt_campaigns').update({ status: 'ready' }).eq('id', campaign.id)
  assert.equal((await them.from('mkt_campaigns').update({ status: 'published' }).eq('id', campaign.id).select()).error, null)
  assert.deepEqual(await state(), { status: 'published', approved_by: director, review_status: 'reviewed', reviewed_by: director, adopted: true })

  // What is "active" is never a stored word: it is read from the ads.
  assert.equal(campaignDelivery([]), 'unknown')
  assert.equal(campaignDelivery([{ publication_status: 'published', delivery_status: 'unknown' }]), 'unknown')
  assert.equal(campaignDelivery([{ publication_status: 'published', delivery_status: 'stopped' }, { publication_status: 'paused', delivery_status: 'no_delivery' }]), 'not_delivering')
  assert.equal(campaignDelivery([{ publication_status: 'published', delivery_status: 'stopped' }, { publication_status: 'published', delivery_status: 'delivering' }]), 'delivering')
  assert.equal(campaignDelivery([{ publication_status: 'archived', delivery_status: 'delivering' }]), 'unknown')
})

// ===================================================== 3. imports
type Fig = Pick<Performance, 'spend' | 'impressions' | 'reach' | 'clicks' | 'landing_views' | 'platform_leads'>

async function figures(db: Database, clientId: string): Promise<Record<string, { spend: string; impressions: string; source: string; import_id: string | null }>> {
  const list = await rows<{ key: string; spend: string; impressions: string; source: string; import_id: string | null }>(db,
    `select coalesce(a.external_id, 'campaign') || '@' || p.day::text as key, p.spend::text as spend, p.impressions::text as impressions, p.source, p.import_id
       from public.mkt_performance p left join public.mkt_ads a on a.id = p.ad_id where p.client_id = $1 order by 1`, [clientId])
  return Object.fromEntries(list.map(({ key, ...rest }) => [key, rest]))
}
async function delivery(db: Database, clientId: string) {
  const list = await rows<Fig>(db, `select spend::float8 as spend, impressions::int as impressions, reach::int as reach, clicks::int as clicks, landing_views::int as landing_views, platform_leads::int as platform_leads from public.mkt_performance where client_id = $1`, [clientId])
  const d = sumDelivery(list)
  return [d.spend, d.impressions, d.clicks]
}
const day = (d: string, spend: number, impressions: number, ad = 'ad_1') => [d, 'Leads', 'cmp_1', 'Broad', `Ad ${ad}`, ad, String(spend), impressions, '', Math.round(impressions / 100), '', '']
const status = async (db: Database, id: string) => (await one<{ status: string }>(db, `select status from public.mkt_imports where id = $1`, [id])).status

test('an import is written once: the same file again writes nothing, and a corrected file rolled back restores the first figures exactly', async () => {
  const db = await database()
  const { client, me } = await world(db, 'IMA')
  const file = () => planOf(day('2026-10-01', 10, 1000), day('2026-10-02', 12, 1200), day('2026-10-01', 5, 500, 'ad_2'))
  const a = await importPerformance(me, client.id, file(), 'october.csv')
  assert.deepEqual([a.duplicateOf, a.inserted, a.updated, a.unchanged, a.campaignsCreated, a.adsCreated], [null, 3, 0, 0, 1, 2])
  const stored = await one<{ status: string; content_hash: string; rows_inserted: number }>(db, `select status, content_hash, rows_inserted from public.mkt_imports where id = $1`, [a.importId])
  assert.deepEqual([stored.status, stored.rows_inserted, stored.content_hash.length], ['done', 3, 64])
  assert.equal(await count(db, `public.mkt_performance_changes where import_id = $1 and action = 'insert' and before is null`, [a.importId]), 3)
  const first = await figures(db, client.id)
  assert.deepEqual(await delivery(db, client.id), [27, 2700, 27])

  // The identical file, even with its rows in another order: recognised, and nothing at all is written.
  const writes = async () => [await count(db, `public.mkt_imports where client_id = $1`, [client.id]), await count(db, `public.mkt_performance_changes where client_id = $1`, [client.id]), await count(db, `public.mkt_campaigns where client_id = $1`, [client.id])]
  const before = await writes()
  const again = await importPerformance(me, client.id, planOf(day('2026-10-01', 5, 500, 'ad_2'), day('2026-10-02', 12, 1200), day('2026-10-01', 10, 1000)), 'october (1).csv')
  assert.equal(again.duplicateOf, a.importId)
  assert.equal(again.importId, a.importId)
  assert.deepEqual(await writes(), before)
  assert.deepEqual(await figures(db, client.id), first)

  // The same days with new figures: replaced, and what they replaced is kept.
  const b = await importPerformance(me, client.id, planOf(day('2026-10-01', 11, 1100), day('2026-10-02', 12, 1200), day('2026-10-01', 6, 600, 'ad_2')), 'october-corrected.csv')
  assert.deepEqual([b.duplicateOf, b.inserted, b.updated, b.unchanged], [null, 0, 2, 1])
  assert.deepEqual(await delivery(db, client.id), [29, 2900, 29])
  // Every figure belongs to the newer import now, including the one it repeated unchanged.
  assert.ok(Object.values(await figures(db, client.id)).every((f) => f.import_id === b.importId))
  const kept = await one<{ before: { spend: number; import_id: string; source: string } }>(db, `select before from public.mkt_performance_changes where import_id = $1 and day = '2026-10-01' and ad_id = (select id from public.mkt_ads where external_id = 'ad_1' and client_id = $2)`, [b.importId, client.id])
  assert.deepEqual([Number(kept.before.spend), kept.before.import_id, kept.before.source], [10, a.importId, 'import'])

  await rollbackImport(me, b.importId)
  assert.deepEqual(await figures(db, client.id), first)
  assert.deepEqual(await delivery(db, client.id), [27, 2700, 27])
  assert.equal(await status(db, b.importId), 'rolled_back')
  // Rolled back, the corrected file can be imported again; the first file still cannot.
  assert.equal((await importPerformance(me, client.id, file(), 'october.csv')).duplicateOf, a.importId)
  const b2 = await importPerformance(me, client.id, planOf(day('2026-10-01', 11, 1100), day('2026-10-02', 12, 1200), day('2026-10-01', 6, 600, 'ad_2')), 'october-corrected.csv')
  assert.equal(b2.duplicateOf, null)
  assert.deepEqual(await delivery(db, client.id), [29, 2900, 29])
})

test('overlapping imports roll back in either order without touching the other one\'s figures', async () => {
  const db = await database()
  const { client, me } = await world(db, 'IMO')
  // A covers 1-4 October; B covers 3-6 October with different figures.
  const A = planOf(day('2026-10-01', 1, 100), day('2026-10-02', 2, 200), day('2026-10-03', 3, 300), day('2026-10-04', 4, 400))
  const B = planOf(day('2026-10-03', 30, 3000), day('2026-10-04', 40, 4000), day('2026-10-05', 50, 5000), day('2026-10-06', 60, 6000))
  const spend = async () => Object.fromEntries(Object.entries(await figures(db, client.id)).map(([k, v]) => [k.slice(-2), Number(v.spend)]))

  // Newer first.
  let a = await importPerformance(me, client.id, A, 'a.csv')
  let b = await importPerformance(me, client.id, B, 'b.csv')
  assert.deepEqual(await spend(), { '01': 1, '02': 2, '03': 30, '04': 40, '05': 50, '06': 60 })
  await rollbackImport(me, b.importId)
  // A is intact, including the two days B had replaced.
  assert.deepEqual(await spend(), { '01': 1, '02': 2, '03': 3, '04': 4 })
  assert.ok(Object.values(await figures(db, client.id)).every((f) => f.import_id === a.importId))
  await rollbackImport(me, a.importId)
  assert.deepEqual(await spend(), {})
  assert.deepEqual(await delivery(db, client.id), [0, 0, 0])

  // Older first, while the newer stands: the newer import's days are untouched, A's own days go.
  a = await importPerformance(me, client.id, A, 'a.csv')
  b = await importPerformance(me, client.id, B, 'b.csv')
  await rollbackImport(me, a.importId)
  assert.deepEqual(await spend(), { '03': 30, '04': 40, '05': 50, '06': 60 })
  assert.ok(Object.values(await figures(db, client.id)).every((f) => f.import_id === b.importId))
  assert.deepEqual(await delivery(db, client.id), [180, 18000, 180])
  // ...and B now remembers that before it there was nothing, so rolling it back leaves nothing - not A's figures.
  await rollbackImport(me, b.importId)
  assert.deepEqual(await spend(), {})
  assert.deepEqual([await status(db, a.importId), await status(db, b.importId)], ['rolled_back', 'rolled_back'])
})

test('rollback restores a figure entered by hand that an import replaced, and leaves one a person entered afterwards', async () => {
  const db = await database()
  const { client, me } = await world(db, 'IMM')
  await importPerformance(me, client.id, planOf(day('2026-10-01', 1, 100)), 'seed.csv')
  const adId = (await one<{ id: string }>(db, `select id from public.mkt_ads where client_id = $1 and external_id = 'ad_1'`, [client.id])).id
  // A person corrects 2 October by hand; a sync recorded 3 October.
  await me.from('mkt_performance').insert({ client_id: client.id, campaign_id: (await one<{ id: string }>(db, `select campaign_id as id from public.mkt_ads where id = $1`, [adId])).id, ad_id: adId, day: '2026-10-02', spend: 7, impressions: 700, clicks: 7, source: 'manual' })
  const campaignId = (await one<{ id: string }>(db, `select campaign_id as id from public.mkt_ads where id = $1`, [adId])).id
  await db.query(`insert into public.mkt_performance (client_id, campaign_id, ad_id, day, spend, impressions, clicks, source) values ($1, $2, $3, '2026-10-03', 8, 800, 8, 'sync')`, [client.id, campaignId, adId])

  const x = await importPerformance(me, client.id, planOf(day('2026-10-02', 20, 2000), day('2026-10-03', 30, 3000), day('2026-10-04', 40, 4000)), 'x.csv')
  assert.deepEqual([x.inserted, x.updated], [1, 2])
  // After the import, a person enters 4 October by hand over the import's figure.
  const fourth = await one<{ id: string }>(db, `select id from public.mkt_performance where ad_id = $1 and day = '2026-10-04'`, [adId])
  await me.from('mkt_performance').update({ spend: 44, impressions: 4400, source: 'manual', import_id: null }).eq('id', fourth.id)

  await rollbackImport(me, x.importId)
  const now = await figures(db, client.id)
  assert.deepEqual([now['ad_1@2026-10-02'].spend, now['ad_1@2026-10-02'].source, now['ad_1@2026-10-02'].import_id], ['7.00', 'manual', null])
  assert.deepEqual([now['ad_1@2026-10-03'].spend, now['ad_1@2026-10-03'].source], ['8.00', 'sync'])
  // The person's later figure is theirs: rollback does not delete it.
  assert.deepEqual([now['ad_1@2026-10-04'].spend, now['ad_1@2026-10-04'].source], ['44.00', 'manual'])
  assert.equal(now['ad_1@2026-10-01'].spend, '1.00')
})

test('a write that fails part-way leaves no figure, removes what was made for it, and is recorded as failed with its reason', async () => {
  const db = await database()
  const { client, me } = await world(db, 'IMF')
  await importPerformance(me, client.id, planOf(day('2026-10-01', 1, 100)), 'seed.csv')
  const before = await figures(db, client.id)
  const ads = await count(db, `public.mkt_ads where client_id = $1`, [client.id])
  const campaigns = await count(db, `public.mkt_campaigns where client_id = $1`, [client.id])

  // A row the planner would never produce: negative spend, injected after planning. The database refuses it.
  const plan = planOf(day('2026-10-01', 9, 900), day('2026-10-02', 2, 200, 'new_ad'), [day('2026-10-03', 3, 300, 'other')[0], 'New campaign', 'cmp_new', '', 'Ad other', 'other', '3', 300, '', 3, '', ''])
  plan.rows.push({ ...plan.rows[0], line: 99, day: '2026-10-05', spend: -5 })
  await assert.rejects(importPerformance(me, client.id, plan, 'broken.csv'), (e: Error) => e instanceof MarketingError && /Nothing was imported/.test(e.message) && /recorded as failed/.test(e.message))

  const failed = await one<{ id: string; status: string; error: string; rows_inserted: number }>(db, `select id, status, error, rows_inserted from public.mkt_imports where client_id = $1 and filename = 'broken.csv'`, [client.id])
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /spend/)
  // Nothing of it: not the replaced day, not the new days, not the new ad or campaign, not one change record.
  assert.deepEqual(await figures(db, client.id), before)
  assert.equal(await count(db, `public.mkt_ads where client_id = $1`, [client.id]), ads)
  assert.equal(await count(db, `public.mkt_campaigns where client_id = $1`, [client.id]), campaigns)
  assert.equal(await count(db, `public.mkt_performance_changes where import_id = $1`, [failed.id]), 0)
  // A failed import is not a duplicate of anything: the corrected file goes in.
  plan.rows.pop()
  const fixed = await importPerformance(me, client.id, plan, 'fixed.csv')
  assert.deepEqual([fixed.duplicateOf, fixed.inserted, fixed.updated], [null, 2, 1])
})

test('who may roll back: an approver, or the person who ran the import; not another producer, not a reviewer', async () => {
  const db = await database()
  const { client, director } = await world(db, 'IMR')
  const importer = await staff(db, 'producer')
  const colleague = await staff(db, 'producer')
  const reviewer = await staff(db, 'reviewer')
  const a = await importPerformance(as(db, importer), client.id, planOf(day('2026-10-01', 1, 100)), 'a.csv')
  const b = await importPerformance(as(db, importer), client.id, planOf(day('2026-10-02', 2, 200)), 'b.csv')

  for (const who of [colleague, reviewer]) {
    await assert.rejects(rollbackImport(as(db, who), a.importId), (e: Error) => e instanceof MarketingError && /approve permission, or to be the person who ran it/.test(e.message))
    assert.equal((await as(db, who).rpc('mkt_rollback_import', { p_import: a.importId })).error?.code, DENIED)
  }
  // Nor by writing the history directly.
  assert.equal((await sqlAs(db, colleague, `update public.mkt_performance_changes set before = null`)).error?.code, DENIED)
  assert.equal((await sqlAs(db, colleague, `insert into public.mkt_performance_changes (import_id, performance_id, client_id, day, action, after) values ($1, gen_random_uuid(), $2, '2026-10-01', 'insert', '{}')`, [a.importId, client.id])).error?.code, DENIED)
  assert.equal(await status(db, a.importId), 'done')
  assert.equal(Object.keys(await figures(db, client.id)).length, 2)

  await rollbackImport(as(db, importer), a.importId)
  assert.equal(await status(db, a.importId), 'rolled_back')
  await rollbackImport(as(db, director), b.importId)
  assert.equal(await status(db, b.importId), 'rolled_back')
  assert.deepEqual(await figures(db, client.id), {})
  // Applying an import directly is for writers, and only once.
  assert.equal((await as(db, reviewer).rpc('mkt_apply_performance_import', { p_import: a.importId, p_rows: [] })).error?.code, DENIED)
  assert.match((await as(db, importer).rpc('mkt_apply_performance_import', { p_import: a.importId, p_rows: [] })).error?.message ?? '', /already been applied/)
})

test('two imports for one client issued together both complete, the later figures stand, and both keep their history', async () => {
  // PGlite is a single connection: the two calls below interleave statement by
  // statement on the JavaScript side, but two transactions can never run at the
  // same instant, so pg_advisory_xact_lock cannot be seen to make one wait for
  // the other here. What this shows is that the apply and rollback functions
  // take the lock without error and that the result of two imports issued
  // together is correct and reversible; the serialisation itself is
  // PostgreSQL's documented behaviour on a real server.
  const db = await database()
  const { client, me } = await world(db, 'IMC')
  await importPerformance(me, client.id, planOf(day('2026-10-01', 1, 100), day('2026-10-02', 1, 100)), 'seed.csv')
  const [p, q] = await Promise.all([
    importPerformance(me, client.id, planOf(day('2026-10-01', 2, 200), day('2026-10-02', 2, 200)), 'p.csv'),
    importPerformance(me, client.id, planOf(day('2026-10-01', 3, 300), day('2026-10-02', 3, 300)), 'q.csv'),
  ])
  const order = await rows<{ id: string }>(db, `select id from public.mkt_imports where id in ($1, $2) order by finished_at, created_at`, [p.importId, q.importId])
  const later = order[1].id === p.importId ? 2 : 3
  assert.deepEqual(Object.values(await figures(db, client.id)).map((f) => Number(f.spend)), [later, later])
  assert.equal(await count(db, `public.mkt_performance_changes where import_id in ($1, $2)`, [p.importId, q.importId]), 4)
  // Rolling the later one back gives the earlier one's figures, not the seed's.
  await rollbackImport(me, order[1].id)
  assert.deepEqual(Object.values(await figures(db, client.id)).map((f) => Number(f.spend)), [5 - later, 5 - later])
  // The identical file sent twice at once is written once.
  const [r, s] = await Promise.all([
    importPerformance(me, client.id, planOf(day('2026-10-09', 9, 900)), 'r.csv'),
    importPerformance(me, client.id, planOf(day('2026-10-09', 9, 900)), 'r.csv'),
  ])
  assert.equal([r.duplicateOf, s.duplicateOf].filter(Boolean).length, 1)
  assert.equal(await count(db, `public.mkt_performance where client_id = $1 and day = '2026-10-09'`, [client.id]), 1)
})

// ===================================================== 4. outside the module
test('deleting a clinic leaves its marketing client and all its history, linked to nothing, and readable by no clinic user', async () => {
  const db = await commerceDatabase()
  const exec = async <T = Record<string, unknown>,>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows
  const c = await clinic(db as unknown as Database, { module: false })
  await lead(db as unknown as Database, c.id, { created_at: '2026-11-10T09:00:00Z' })
  const admin = await user(db as unknown as Database, true)
  const lib = await library(db as unknown as Database, 'DEL', admin)
  const director = await staff(db as unknown as Database, 'director')
  const me = as(db as unknown as Database, director)
  const client = await mktClient(db as unknown as Database, { organizationId: c.id, name: 'Leaving Dental' })
  const ct = await assignTreatment(me, client.id, lib.treatmentId, TODAY, { tasks: false })
  const brief = await createBrief(me, briefFor(lib, client, ct.id))
  await recordAsset(me, { clientId: client.id, briefId: brief.id, title: 'Image', kind: 'image', source: 'upload', storagePath: 'del/1.png', rightsConfirmed: true })
  await importPerformance(me, client.id, planOf(day('2026-11-01', 10, 1000)), 'del.csv')
  await exec(`insert into public.mkt_experiments (client_id, title, category) values ($1, 'Leaving test', 'hook')`, [client.id])
  const history = () => Promise.all(['mkt_briefs', 'mkt_assets', 'mkt_campaigns', 'mkt_ads', 'mkt_performance', 'mkt_performance_changes', 'mkt_imports', 'mkt_experiments', 'mkt_client_treatments']
    .map(async (t) => [t, Number((await exec<{ n: number }>(`select count(*)::int n from public.${t} where client_id = $1`, [client.id]))[0].n)] as const))
  const before = await history()
  for (const [t, n] of before) assert.ok(n > 0, `${t} is empty in this test`)

  const tables = await mktTables(db as unknown as Database)
  const clinicUsers = [c.owner, c.reception, c.viewer]
  const nothingFor = async (label: string) => {
    for (const who of clinicUsers) for (const t of tables) {
      const read = await sqlAs<{ n: number }>(db as unknown as Database, who, `select count(*)::int as n from public.${t}`)
      assert.ok(read.error?.code === DENIED || read.rows[0].n === 0, `${label}: a clinic user reads ${t}`)
    }
  }
  await nothingFor('before')
  assert.ok(((await me.rpc('mkt_funnel', { p_org: c.id, p_from: '2026-11-01T00:00:00Z', p_to: '2026-12-01T00:00:00Z' })).data as unknown[]).length > 0)

  await db.exec(`set request.jwt.claim.sub = '${admin}'`)
  await exec(`select * from public.delete_client($1, $2)`, [c.id, c.slug])
  await db.exec(`reset request.jwt.claim.sub`)

  assert.equal(Number((await exec<{ n: number }>(`select count(*)::int n from public.organizations where id = $1`, [c.id]))[0].n), 0)
  const kept = await exec<{ organization_id: string | null; name: string }>(`select organization_id, name from public.mkt_clients where id = $1`, [client.id])
  assert.deepEqual(kept, [{ organization_id: null, name: 'Leaving Dental' }])
  assert.deepEqual(await history(), before)
  assert.deepEqual((await me.rpc('mkt_funnel', { p_org: c.id, p_from: '2020-01-01T00:00:00Z', p_to: '2030-01-01T00:00:00Z' })).data, [])
  // The former clinic's people (their logins are removed by the caller through the Auth API; until then they are just users) see nothing.
  await nothingFor('after')
  // No column of any mkt_ table still holds the deleted organisation's id, whatever it is called.
  for (const t of tables) {
    const cols = await exec<{ column_name: string }>(`select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and data_type = 'uuid'`, [t])
    for (const { column_name } of cols) {
      const n = Number((await exec<{ n: number }>(`select count(*)::int n from public.${t} where "${column_name}" = $1`, [c.id]))[0].n)
      assert.equal(n, 0, `${t}.${column_name} still names the deleted organisation`)
    }
  }
  await db.close()
})

test('marketing data is coupled to tenant data by exactly one link: every foreign key out of a mkt_ table goes to another mkt_ table, auth.users, or mkt_clients.organization_id', async () => {
  const db = await database()
  const keys = await rows<{ tbl: string; col: string; target: string; on_delete: string }>(db,
    `select c.conrelid::regclass::text as tbl, a.attname as col, c.confrelid::regclass::text as target, c.confdeltype::text as on_delete
       from pg_constraint c
       join pg_class r on r.oid = c.conrelid
       join pg_namespace n on n.oid = r.relnamespace
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and n.nspname = 'public' and r.relname like 'mkt\\_%'
      order by 1, 2`)
  assert.ok(keys.length > 50, `only ${keys.length} foreign keys found`)
  const outside = keys.filter((k) => !k.target.startsWith('mkt_') && k.target !== 'auth.users')
  assert.deepEqual(outside, [{ tbl: 'mkt_clients', col: 'organization_id', target: 'organizations', on_delete: 'n' }])
  // And the one link lets go of the clinic rather than holding it or taking marketing history with it.
  assert.equal(outside[0].on_delete, 'n')
})

// ============================================ 5. found by browser QA
test('what the screens required and the database did not: connector runs, a client\'s ad account, and "reviewed"', async () => {
  const db = await database()
  const { lib, client, me } = await world(db, 'QAG')
  const producer = as(db, await staff(db, 'producer'))

  // A producer cannot invent evidence that an integration works.
  assert.equal((await producer.from('mkt_sync_runs').insert({ provider: 'meta', kind: 'verify', mode: 'live', status: 'ok' })).error?.code, DENIED)
  assert.equal((await me.from('mkt_sync_runs').insert({ provider: 'meta', kind: 'verify', mode: 'fixture', status: 'ok' })).error, null)

  // Nor point a client's figures at another ad account, or switch its sync.
  assert.equal((await producer.from('mkt_clients').update({ meta_ad_account: 'act_999' }).eq('id', client.id).select()).error?.code, DENIED)
  assert.equal((await producer.from('mkt_clients').update({ meta_sync_enabled: false }).eq('id', client.id).select()).error?.code, DENIED)
  // Ordinary client work, and the Higgsfield link, stay open to anyone who writes.
  assert.equal((await producer.from('mkt_clients').update({ approved_claims: 'Digital scanning on site.', higgsfield_project_url: 'https://example.test/project' }).eq('id', client.id).select()).error, null)
  assert.equal((await me.from('mkt_clients').update({ meta_ad_account: 'act_123' }).eq('id', client.id).select()).error, null)

  // "Reviewed" is a judgement: a producer cannot give it, by update or on insert.
  const conceptId = lib.concept[`${lib.code}-A01-C01`]
  assert.equal((await producer.from('mkt_concepts').update({ review_state: 'reviewed' }).eq('id', conceptId).select()).error?.code, DENIED)
  assert.equal((await producer.from('mkt_hooks').insert({ concept_id: conceptId, short_code: 'H90', text: 'Нов вариант.', review_state: 'reviewed' })).error?.code, DENIED)
  assert.equal((await producer.from('mkt_hooks').insert({ concept_id: conceptId, short_code: 'H91', text: 'Нов вариант за преглед.' })).error, null)
  assert.equal((await me.from('mkt_concepts').update({ review_state: 'reviewed' }).eq('id', conceptId).select()).error, null)
})

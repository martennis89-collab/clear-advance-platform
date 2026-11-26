import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RESEARCH_FIELDS, SPECS, guessColumns, planAdImport, planCampaignImport, planCreativeImport, planResearchImport, templateRows,
  type CreativeContext,
} from '../lib/marketing/imports.ts'
import { applyRecordImport, loadRecordContext, planRecords, rollbackRecordImport } from '../lib/marketing/import-records.ts'
import { assignTreatment, MarketingError } from '../lib/marketing/service.ts'
import { readXlsx, writeXlsx } from '../lib/marketing/xlsx.ts'
import { database, rows } from './followup-harness.mts'
import { as, library, mktClient, staff, type Database } from './marketing-harness.mts'

/**
 * The record imports: each planner on its own, then each kind applied and
 * rolled back on the real migrations, as a signed-in member of staff under
 * row level security.
 */

const TODAY = '2026-11-25'
const one = async <T = Record<string, unknown>,>(db: Database, sql: string, args: unknown[] = []): Promise<T> => (await rows<T>(db, sql, args))[0]
const count = async (db: Database, sql: string, args: unknown[] = []): Promise<number> => Number((await one<{ n: number }>(db, `select count(*)::int as n from ${sql}`, args)).n)

// ------------------------------------------------------------- planners
test('campaign planner: Ads Manager or Bulgarian headers, statuses kept word for word, every skipped row with its reason', () => {
  const table = [
    ['Име на кампанията', 'ИД на кампанията', 'Платформа', 'Цел', 'Статус', 'Бюджет', 'Вид бюджет', 'Начална дата', 'Something else'],
    ['Лийдове София', 'cmp_1', 'Facebook', 'Leads', 'ACTIVE', '20,00', 'Daily', '05.01.2026', 'x'],
    ['Awareness', 'cmp_2', '', '', 'Paused', '450', 'Monthly', '2026-01-05', ''],
    ['Lifetime one', 'cmp_3', 'Google Ads', 'Sales', 'Неактивна', '1000', 'Lifetime', '', ''],
    ['Repeat', 'cmp_1', '', '', 'ACTIVE', '', '', '', ''],
    ['', 'cmp_4', '', '', '', '', '', '', ''],
    ['Bad budget', 'cmp_5', '', '', '', 'lots', '', '', ''],
    ['Bad date', 'cmp_6', '', '', '', '', '', '31.02.2026', ''],
    ['Known', 'cmp_known', '', '', 'ACTIVE', '', '', '', ''],
  ]
  const plan = planCampaignImport(table, undefined, [{ id: 'x', name: 'Known already', external_id: 'cmp_known' }])
  assert.deepEqual(plan.missing, [])
  assert.deepEqual(plan.unmapped, ['Something else'])
  assert.deepEqual(plan.rows.map((r) => [r.line, r.name, r.externalId, r.platform, r.objective, r.externalStatus, r.state, r.dailyBudget, r.monthlyBudget, r.startDate]), [
    [2, 'Лийдове София', 'cmp_1', 'meta', 'Leads', 'ACTIVE', 'active', 20, null, '2026-01-05'],
    [3, 'Awareness', 'cmp_2', 'meta', 'leads', 'Paused', 'paused', null, 450, '2026-01-05'],
    [4, 'Lifetime one', 'cmp_3', 'google', 'Sales', 'Неактивна', 'paused', null, null, null],
  ])
  assert.deepEqual(plan.skipped.map((s) => [s.line, s.reason]), [[5, 'duplicate'], [6, 'invalid'], [7, 'invalid'], [8, 'invalid'], [9, 'on_file']])
  assert.match(plan.skipped[0].message, /Repeats line 2/)
  assert.match(plan.skipped[4].message, /Already on file/)
  assert.deepEqual(planCampaignImport([['Budget'], ['1']], undefined, []).missing, ['name'])
  // A column re-mapped by hand wins over the header.
  const remapped = planCampaignImport([['Kampagne', 'Status'], ['Eins', 'ACTIVE']], { name: 0, status: 1 }, [])
  assert.equal(remapped.rows[0].name, 'Eins')
})

test('ad planner: publication from the status, campaigns found or to be created, ads on file skipped', () => {
  const table = [
    ['Campaign name', 'Campaign ID', 'Ad set name', 'Ad set ID', 'Ad name', 'Ad ID', 'Delivery'],
    ['Leads', 'cmp_1', 'Broad', 'set_1', 'CA_X_INV_A01_C01_H01_STATIC45_V01', 'ad_1', 'active'],
    ['Leads', 'cmp_1', 'Broad', 'set_1', 'Second', 'ad_2', 'paused'],
    ['New one', 'cmp_9', '', '', 'Third', 'ad_3', 'deleted'],
    ['New one', 'cmp_9', '', '', 'Fourth', 'ad_4', 'In review'],
    ['Leads', 'cmp_1', '', '', 'Known ad', 'ad_known', 'active'],
    ['Leads', 'cmp_1', '', '', 'Again', 'ad_1', 'active'],
    ['', '', '', '', 'Lost', 'ad_5', ''],
  ]
  const plan = planAdImport(table, undefined, { campaigns: [{ id: 'c1', name: 'Leads', external_id: 'cmp_1' }], ads: [{ name: 'Known ad', external_id: 'ad_known', campaign_id: 'c1' }] })
  assert.deepEqual(plan.rows.map((r) => [r.externalId, r.campaignRef, r.publication, r.adset, r.adsetId]), [
    ['ad_1', 'c1', 'published', 'Broad', 'set_1'], ['ad_2', 'c1', 'paused', 'Broad', 'set_1'], ['ad_3', null, 'archived', null, null], ['ad_4', null, 'unknown', null, null],
  ])
  assert.equal(plan.newCampaigns, 1)
  assert.deepEqual(plan.skipped.map((s) => [s.line, s.reason]), [[6, 'on_file'], [7, 'duplicate'], [8, 'invalid']])
  assert.deepEqual(planAdImport([['Ad name'], ['x']], undefined, { campaigns: [], ads: [] }).missing, ['campaign'])
})

const creativeContext = (): CreativeContext => ({
  clients: [{ id: 'c1', code: 'SNAP' }, { id: 'c2', code: 'OTHR' }],
  defaultClientId: 'c1',
  concepts: [
    { clientId: 'c1', id: 'k1', code: 'INV-A01-C01', angleId: 'a1', treatmentId: 't1', ownerClientId: null },
    { clientId: 'c2', id: 'k2', code: 'INV-A01-C02', angleId: 'a1', treatmentId: 't1', ownerClientId: 'c2' },
  ],
  hooks: [{ conceptId: 'k1', id: 'h1', short_code: 'H01' }],
  existing: [{ client_id: 'c1', title: 'On file', external_url: null, provider: null, external_job_id: null }],
})

test('creative planner: concept by code in the client\'s own playbooks, otherwise unlinked and listed; never approved', () => {
  const table = [
    ['Title', 'Client code', 'Kind', 'Format', 'External URL', 'Note', 'Concept code', 'Hook code', 'Provider', 'External job id', 'Tags', 'Rights note'],
    ['Linked', 'snap', '', 'static_4x5', 'https://example.com/a.png', 'n', 'inv-a01-c01', 'INV-A01-C01-H01', '', '', 'a, b; a', 'stock'],
    ['Other client concept', 'SNAP', 'image', '', '', '', 'INV-A01-C02', '', '', '', '', ''],
    ['Higgsfield', '', '', 'Vertical video 9:16', '', '', '', '', 'Higgsfield', 'job-1', '', ''],
    ['Bad hook', 'SNAP', '', '', '', '', 'INV-A01-C01', 'H09', '', '', '', ''],
    ['Same job', '', '', '', '', '', '', '', 'higgsfield', 'job-1', '', ''],
    ['On file', '', '', '', '', '', '', '', '', '', '', ''],
    ['No client', 'NOPE', '', '', '', '', '', '', '', '', '', ''],
    ['Bad kind', '', 'hologram', '', '', '', '', '', '', '', '', ''],
    ['Bad url', '', '', '', 'ftp://x', '', '', '', '', '', '', ''],
    ['', 'SNAP', '', '', '', '', '', '', '', '', '', ''],
  ]
  const plan = planCreativeImport(table, undefined, creativeContext())
  assert.deepEqual(plan.rows.map((r) => [r.title, r.clientId, r.kind, r.format, r.conceptId, r.angleId, r.hookId, r.treatmentId, r.provider, r.externalJobId, r.needsClassification === null]), [
    ['Linked', 'c1', 'image', 'static_4x5', 'k1', 'a1', 'h1', 't1', null, null, true],
    ['Other client concept', 'c1', 'image', null, null, null, null, null, null, null, false],
    ['Higgsfield', 'c1', 'video', 'video_9x16', null, null, null, null, 'higgsfield', 'job-1', false],
    ['Bad hook', 'c1', 'image', null, 'k1', 'a1', null, 't1', null, null, false],
  ])
  assert.deepEqual(plan.rows[0].tags, ['a', 'b'])
  assert.match(plan.rows[1].needsClassification!, /not in this client's playbooks/)
  assert.match(plan.rows[3].needsClassification!, /not one of INV-A01-C01's hooks/)
  assert.equal(plan.needsClassification, 3)
  assert.deepEqual(plan.skipped.map((s) => [s.line, s.reason]), [[6, 'duplicate'], [7, 'on_file'], [8, 'invalid'], [9, 'invalid'], [10, 'invalid'], [11, 'invalid']])
  // Without a client on the form, a row needs its own client code.
  const noDefault = planCreativeImport([['Title'], ['x']], undefined, { ...creativeContext(), defaultClientId: null })
  assert.match(noDefault.skipped[0].message, /No client/)
})

test('research planner: the "Meta Ad Research" style headers in English and Bulgarian, behaviour as before', () => {
  const treatments = [{ id: 't1', code: 'INV', name: 'Invisalign' }]
  const english = [
    ['Page name', 'Country', 'Treatment', 'Ad link', 'Library ID', 'Primary text', 'Headline', 'Hook', 'Offer', 'Angle', 'Format', 'CTA', 'First seen', 'Last seen', 'Active', 'Notes', 'Rating'],
    ['Studio A', 'Bulgaria', 'inv', 'https://example.com/ad/1', 'lib-1', 'Text', 'Head', 'Криете ли усмивката си?', 'Free consult', 'Discretion', 'Static image 4:5 (feed)', 'Book now', '02.01.2026', '2026-01-20', 'да', 'seen twice', '5'],
    ['Studio A', 'Bulgaria', '', '', 'lib-1', 'Repeat', '', '', '', '', '', '', '', '', '', '', ''],
    ['Studio B', '', 'Braces', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['Studio C', '', '', 'not a link', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['Studio D', '', '', '', 'lib-saved', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
  ]
  const plan = planResearchImport(english, treatments, undefined, new Set(['|lib-saved']))
  assert.deepEqual(plan.unmapped, ['Rating'])
  assert.equal(plan.rows.length, 1)
  const [r] = plan.rows
  assert.deepEqual([r.advertiser, r.country, r.treatment_id, r.source_url, r.external_ad_id, r.copy, r.headline, r.offer, r.angle_note, r.format, r.cta, r.first_seen, r.last_seen, r.active, r.kind],
    ['Studio A', 'Bulgaria', 't1', 'https://example.com/ad/1', 'lib-1', 'Text', 'Head', 'Free consult', 'Discretion', 'static_4x5', 'Book now', '2026-01-02', '2026-01-20', true, 'competitor_ad'])
  assert.equal(r.notes, 'seen twice\n\nHook (from the file): Криете ли усмивката си?')
  assert.deepEqual(plan.skipped.map((s) => [s.line, s.reason]), [[3, 'duplicate'], [4, 'invalid'], [5, 'invalid'], [6, 'on_file'], [7, 'invalid']])
  assert.match(plan.skipped[1].message, /Treatment not recognised/)

  const bulgarian = ['Рекламодател', 'Държава', 'Линк към рекламата', 'ИД в библиотеката', 'Основен текст', 'Заглавие', 'Кука', 'Оферта', 'Ъгъл', 'Формат', 'Бутон', 'Видяна за първи път', 'Видяна за последно', 'Активна', 'Бележки']
  const { mapping, unmapped } = guessColumns(RESEARCH_FIELDS, bulgarian)
  assert.deepEqual(unmapped, [])
  assert.deepEqual(Object.keys(mapping).sort(), ['active', 'advertiser', 'copy', 'country', 'cta', 'external_ad_id', 'first_seen', 'format', 'headline', 'hook', 'last_seen', 'notes', 'offer', 'angle', 'source_url'].sort())
  assert.deepEqual(planResearchImport([['Nothing', 'Known'], ['a', 'b']], treatments).missing, ['any recognised column'])
})

test('templates: a header the planner recognises in full, and two rows marked fictional', () => {
  for (const kind of ['campaigns', 'ads', 'creatives', 'research'] as const) {
    const t = templateRows(kind)
    assert.equal(t.length, 3)
    assert.deepEqual(guessColumns(SPECS[kind].fields, t[0].map(String)).unmapped, [], kind)
    for (const row of t.slice(1)) assert.ok(row.some((c) => /EXAMPLE|fictional|example/.test(String(c))), `${kind} example row is marked`)
    assert.deepEqual(readXlsx(writeXlsx(t)), t.map((r) => r.map(String)))
  }
  assert.equal(templateRows('performance')[0][0], 'Day')
})

// ---------------------------------------------------- on the real database
async function setup(db: Database, code: string, role: 'director' | 'producer' = 'director') {
  const lib = await library(db, code)
  const director = await staff(db, 'director')
  const client = await mktClient(db)
  await assignTreatment(as(db, director), client.id, lib.treatmentId, TODAY)
  const actor = role === 'director' ? director : await staff(db, role)
  return { lib, client, me: as(db, actor), director: as(db, director) }
}

async function run(db: Database, me: ReturnType<typeof as>, kind: 'campaigns' | 'ads' | 'creatives' | 'research', clientId: string | null, table: string[][]) {
  const plan = planRecords(kind, table, undefined, await loadRecordContext(me, kind, clientId))
  return { plan, result: await applyRecordImport(me, plan, clientId, `${kind}.xlsx`) }
}

test('campaign records: recorded as external, live is not approved, a second run adds nothing, rollback removes them', async () => {
  const db = await database()
  // A producer may record what is running at Meta: it is a record, not an approval.
  const { client, me } = await setup(db, 'IRC', 'producer')
  const table = [['Campaign name', 'Campaign ID', 'Status', 'Budget'], ['Leads', 'icmp_1', 'ACTIVE', '15'], ['Old', 'icmp_2', 'PAUSED', ''], ['Leads again', 'icmp_1', 'ACTIVE', '']]
  const { plan, result } = await run(db, me, 'campaigns', client.id, table)
  assert.deepEqual([result.created, result.skipped], [2, 1])
  const saved = await rows<Record<string, unknown>>(db, `select name, external_id, origin, external_status, status, data_source, approved_by, daily_budget::text, import_id from public.mkt_campaigns where client_id = $1 order by name`, [client.id])
  assert.deepEqual(saved.map((c) => [c.name, c.origin, c.external_status, c.status, c.data_source, c.approved_by, c.daily_budget, c.import_id]), [
    ['Leads', 'external', 'ACTIVE', 'published', 'import', null, '15.00', result.importId],
    ['Old', 'external', 'PAUSED', 'paused', 'import', null, null, result.importId],
  ])
  const imported = await one<{ kind: string; status: string; rows_total: number; rows_ok: number; rows_error: number; errors: { line: number; message: string }[] }>(db, `select * from public.mkt_imports where id = $1`, [result.importId])
  assert.deepEqual([imported.kind, imported.status, imported.rows_total, imported.rows_ok, imported.rows_error, imported.errors.map((e) => e.line)], ['campaigns', 'done', 3, 2, 1, [4]])
  assert.equal(plan.skipped[0].reason, 'duplicate')

  // The same file again: everything is on file, nothing is written, not even an import row.
  await assert.rejects(run(db, me, 'campaigns', client.id, table), (e: unknown) => e instanceof MarketingError && /nothing new/.test(e.message))
  assert.equal(await count(db, `public.mkt_imports where client_id = $1 and kind = 'campaigns'`, [client.id]), 1)

  await rollbackRecordImport(me, result.importId)
  assert.equal(await count(db, `public.mkt_campaigns where client_id = $1`, [client.id]), 0)
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_imports where id = $1`, [result.importId])).status, 'rolled_back')
  await assert.rejects(rollbackRecordImport(me, result.importId), /already rolled back/)
})

test('advertisement records: linked by the naming convention, campaigns made when missing, rollback keeps what has figures', async () => {
  const db = await database()
  const { lib, client, me } = await setup(db, 'IRA')
  const ours = `CA_${client.code}_IRA_A01_C01_H02_STATIC45_V01`
  const table = [
    ['Campaign name', 'Campaign ID', 'Ad set name', 'Ad name', 'Ad ID', 'Status'],
    ['Leads', 'acmp_1', 'Broad', ours, 'iad_1', 'ACTIVE'],
    ['Leads', 'acmp_1', 'Broad', 'Summer promo', 'iad_2', 'PAUSED'],
    ['Leads', 'acmp_1', 'Broad', 'Summer promo again', 'iad_2', 'PAUSED'],
  ]
  const { result } = await run(db, me, 'ads', client.id, table)
  assert.deepEqual([result.created, result.campaignsCreated, result.skipped], [2, 1, 1])
  const ads = Object.fromEntries((await rows<Record<string, string | null>>(db,
    `select external_id, publication_status, delivery_status, status_source, concept_id, angle_id, hook_id, adset_name, import_id from public.mkt_ads where client_id = $1`, [client.id])).map((a) => [a.external_id, a]))
  assert.deepEqual([ads.iad_1.publication_status, ads.iad_1.delivery_status, ads.iad_1.status_source, ads.iad_1.adset_name], ['published', 'unknown', 'import', 'Broad'])
  assert.deepEqual([ads.iad_1.concept_id, ads.iad_1.angle_id, ads.iad_1.hook_id], [lib.concept['IRA-A01-C01'], lib.angle['IRA-A01'], lib.hook['IRA-A01-C01/H02']])
  assert.deepEqual([ads.iad_2.publication_status, ads.iad_2.concept_id], ['paused', null])
  const campaign = await one<Record<string, unknown>>(db, `select id, origin, status, external_status, import_id from public.mkt_campaigns where client_id = $1`, [client.id])
  assert.deepEqual([campaign.origin, campaign.status, campaign.external_status, campaign.import_id], ['external', 'paused', null, result.importId])

  // A second run adds nothing.
  await assert.rejects(run(db, me, 'ads', client.id, table), /nothing new/)

  // A figure arrives for one ad from a hand entry; rolling the ad import back must not take it, or its ad and campaign, away.
  const adOne = (await one<{ id: string }>(db, `select id from public.mkt_ads where external_id = 'iad_1' and client_id = $1`, [client.id])).id
  await db.query(`insert into public.mkt_performance (client_id, campaign_id, ad_id, day, spend, impressions, clicks, source) values ($1, $2, $3, '2026-01-01', 5, 100, 1, 'manual')`, [client.id, campaign.id, adOne])
  await rollbackRecordImport(me, result.importId)
  assert.deepEqual((await rows<{ external_id: string }>(db, `select external_id from public.mkt_ads where client_id = $1`, [client.id])).map((a) => a.external_id), ['iad_1'])
  assert.equal(await count(db, `public.mkt_campaigns where client_id = $1`, [client.id]), 1)
  assert.equal(await count(db, `public.mkt_performance where client_id = $1`, [client.id]), 1)
})

test('creative metadata: drafts with rights unconfirmed, concept by code or "needs classification", rollback keeps what is used', async () => {
  const db = await database()
  const { lib, client, me } = await setup(db, 'IRK')
  const table = [
    ['Title', 'Client code', 'Kind', 'Format', 'External URL', 'Concept code', 'Hook code', 'Provider', 'External job id', 'Rights note'],
    ['Meeting 4:5', client.code, '', 'static_4x5', 'https://example.com/k/1.png', 'IRK-A01-C01', 'H01', '', '', 'Approved by the clinic, it says'],
    ['Walkthrough', '', 'video', 'video_9x16', '', '', '', 'higgsfield', 'hf-job-1', ''],
    ['Patient smile', '', 'patient', '', 'https://example.com/k/2.png', 'NOT-A-CODE', '', '', '', ''],
  ]
  const { result } = await run(db, me, 'creatives', client.id, table)
  assert.deepEqual([result.created, result.needsClassification], [3, 2])
  const assets: Record<string, Record<string, unknown>> = Object.fromEntries((await rows<Record<string, unknown>>(db,
    `select title, status, rights_confirmed, approved_by, source, provider, external_job_id, concept_id, angle_id, hook_id, treatment_id, contains_patient, rights, import_id from public.mkt_assets where client_id = $1`, [client.id])).map((a) => [a.title, a]))
  for (const a of Object.values(assets)) assert.deepEqual([a.status, a.rights_confirmed, a.approved_by, a.source, a.import_id], ['draft', false, null, 'import', result.importId])
  assert.deepEqual([assets['Meeting 4:5'].concept_id, assets['Meeting 4:5'].angle_id, assets['Meeting 4:5'].hook_id, assets['Meeting 4:5'].treatment_id], [lib.concept['IRK-A01-C01'], lib.angle['IRK-A01'], lib.hook['IRK-A01-C01/H01'], lib.treatmentId])
  assert.equal(assets['Meeting 4:5'].rights, 'Approved by the clinic, it says')
  assert.deepEqual([assets.Walkthrough.provider, assets.Walkthrough.external_job_id, assets.Walkthrough.concept_id], ['higgsfield', 'hf-job-1', null])
  assert.deepEqual([assets['Patient smile'].contains_patient, assets['Patient smile'].concept_id], [true, null])

  await assert.rejects(run(db, me, 'creatives', client.id, table), /nothing new/)

  // One of them is put on an ad since; rolling back keeps that one and removes the others.
  const campaign = (await one<{ id: string }>(db, `insert into public.mkt_campaigns (client_id, name) values ($1, 'Planned') returning id`, [client.id])).id
  const used = (await one<{ id: string }>(db, `select id from public.mkt_assets where title = 'Walkthrough' and client_id = $1`, [client.id])).id
  await db.query(`insert into public.mkt_ads (client_id, campaign_id, name, asset_id) values ($1, $2, 'Uses it', $3)`, [client.id, campaign, used])
  const { kept } = await rollbackRecordImport(me, result.importId)
  assert.equal(kept, 1)
  assert.deepEqual((await rows<{ title: string }>(db, `select title from public.mkt_assets where client_id = $1`, [client.id])).map((a) => a.title), ['Walkthrough'])
  assert.equal((await one<{ status: string }>(db, `select status from public.mkt_imports where id = $1`, [result.importId])).status, 'rolled_back')
})

test('competitor research: saved unreviewed, repeats skipped, rollback keeps what a person reviewed', async () => {
  const db = await database()
  const { me } = await setup(db, 'IRR')
  const lib = `lib-${crypto.randomUUID().slice(0, 8)}`
  const table = [
    ['Рекламодател', 'Държава', 'Линк към рекламата', 'ИД в библиотеката', 'Основен текст', 'Платформа'],
    ['Studio A', 'Bulgaria', 'https://example.com/r/1', `${lib}-1`, 'Текст', 'meta'],
    ['Studio B', 'Bulgaria', '', `${lib}-2`, 'Друг текст', 'meta'],
    ['Studio B', 'Bulgaria', '', `${lib}-2`, 'Repeat', 'meta'],
  ]
  const { result } = await run(db, me, 'research', null, table)
  assert.deepEqual([result.created, result.skipped], [2, 1])
  const saved = await rows<{ advertiser: string; status: string; source: string; import_id: string }>(db, `select advertiser, status, source, import_id from public.mkt_research where external_ad_id like $1 order by advertiser`, [`${lib}-%`])
  assert.deepEqual(saved.map((r) => [r.advertiser, r.status, r.source, r.import_id]), [['Studio A', 'unreviewed', 'import', result.importId], ['Studio B', 'unreviewed', 'import', result.importId]])
  await assert.rejects(run(db, me, 'research', null, table), /nothing new/)

  await db.query(`update public.mkt_research set status = 'reviewed' where external_ad_id = $1`, [`${lib}-1`])
  const { kept } = await rollbackRecordImport(me, result.importId)
  assert.equal(kept, 1)
  assert.deepEqual((await rows<{ advertiser: string }>(db, `select advertiser from public.mkt_research where external_ad_id like $1`, [`${lib}-%`])).map((r) => r.advertiser), ['Studio A'])
})

test('a reviewer cannot import, and nothing is written when the database refuses', async () => {
  const db = await database()
  const { client } = await setup(db, 'IRX')
  const reviewer = as(db, await staff(db, 'reviewer'))
  const plan = planRecords('campaigns', [['Campaign name'], ['Leads']], undefined, await loadRecordContext(reviewer, 'campaigns', client.id))
  await assert.rejects(applyRecordImport(reviewer, plan, client.id, 'x.csv'), /permission/)
  assert.equal(await count(db, `public.mkt_imports where client_id = $1`, [client.id]), 0)
})

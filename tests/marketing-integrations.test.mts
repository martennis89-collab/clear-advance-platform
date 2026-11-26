import assert from 'node:assert/strict'
import test from 'node:test'
import { isoWeek, runAutomations } from '../lib/marketing/automations.ts'
import { adLibraryDescriptor, adLibraryFromEnv, importAdLibrary, researchRowFor } from '../lib/marketing/integrations/adlibrary.ts'
import { FIXTURE_AD_IDS, FixtureAdLibraryProvider, FixtureAdsProvider, graphError, graphFetch, pagedCampaigns } from '../lib/marketing/integrations/fixtures.ts'
import { higgsfieldDescriptor, generationProviderFromEnv } from '../lib/marketing/integrations/higgsfield.ts'
import { MetaAdsProvider, metaConfig, metaDescriptor, metaFromEnv, publicationStatusFor } from '../lib/marketing/integrations/meta.ts'
import { syncMeta } from '../lib/marketing/integrations/meta-sync.ts'
import { INTEGRATIONS, credentialState } from '../lib/marketing/integrations/registry.ts'
import { IntegrationError, normaliseError, statusFromRun, windows, type SyncRun } from '../lib/marketing/integrations/types.ts'
import { assignTreatment } from '../lib/marketing/service.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient } from './marketing-harness.mts'

/**
 * EVERYTHING HERE RUNS AGAINST FIXTURES. No test in this file talks to Meta.
 * The Graph-shaped answers are the engineer's reading of Meta's documentation,
 * so these tests prove what the adapter does with such an answer - paging,
 * retrying, naming errors, never leaking the token - and prove nothing about
 * what Meta actually sends. The adapter has never been run live.
 */

const TOKEN = 'EAAfixturetoken0123456789abcdef'
const noSleep = async () => {}
const live = (fetchImpl: typeof fetch, sleeps: number[] = []) =>
  new MetaAdsProvider({ token: TOKEN, version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: async (ms) => { sleeps.push(ms) }, backoffMs: 10 })

test('paging follows the cursor, sends the token in a header and never requests the ready-made next link', async () => {
  const { fetchImpl, calls } = graphFetch((url) => pagedCampaigns(url))
  const provider = live(fetchImpl)
  const campaigns = await provider.listCampaigns('act_100000000000001')
  assert.deepEqual(campaigns.map((c) => c.id), ['1', '2', '3'])
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.authorization === `Bearer ${TOKEN}`))
  assert.ok(calls.every((c) => !c.url.includes('access_token') && !c.url.includes(TOKEN)), 'the token is in no URL')
  assert.equal(new URL(calls[1].url).searchParams.get('after'), 'cursor-2')
  assert.equal(campaigns[0].dailyBudgetMinor, 2000)
  assert.equal(provider.usagePct(), 41, 'the highest usage figure in the header is exposed')
})

test('a rate limit is retried with backoff and then succeeds', async () => {
  const sleeps: number[] = []
  const { fetchImpl, calls } = graphFetch((url, nth) => (nth === 0 ? graphError(400, 17) : pagedCampaigns(new URL(`${url.origin}${url.pathname}?after=x`))))
  const campaigns = await live(fetchImpl, sleeps).listCampaigns('100000000000001')
  assert.equal(campaigns.length, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(sleeps, [10])
})

test('a rate limit that does not clear fails as rate_limit after bounded retries', async () => {
  const { fetchImpl, calls } = graphFetch(() => ({ status: 429, body: {} }))
  const provider = new MetaAdsProvider({ token: TOKEN, version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: noSleep, retries: 2 })
  await assert.rejects(provider.listAds('act_100000000000001'), (err: unknown) => err instanceof IntegrationError && err.kind === 'rate_limit' && err.retryable)
  assert.equal(calls.length, 3)
})

test('an expired token is named as such, is not retried, and the token is not in the message', async () => {
  const { fetchImpl, calls } = graphFetch(() => graphError(400, 190, 463, `Error validating access token ${TOKEN}: Session has expired`))
  const error = await live(fetchImpl).verify().then(() => null, (err: unknown) => err)
  assert.ok(error instanceof IntegrationError)
  assert.equal(error.kind, 'auth')
  assert.match(error.message, /Token expired/)
  assert.equal(calls.length, 1, 'asking again cannot fix a bad token')
  assert.ok(!normaliseError(error, [TOKEN]).message.includes(TOKEN))
})

test('a rejected token carries Meta\'s sentence without the token in it', async () => {
  const { fetchImpl } = graphFetch(() => graphError(401, 190, undefined, `Malformed access token ${TOKEN}`))
  const error = await live(fetchImpl).verify().then(() => null, (err: unknown) => err)
  assert.ok(error instanceof IntegrationError && error.kind === 'auth')
  assert.ok(!error.message.includes(TOKEN))
  assert.match(error.message, /\[redacted\]/)
})

test('a missing permission is a permission error, not a retry', async () => {
  for (const code of [10, 200, 294]) {
    const { fetchImpl, calls } = graphFetch(() => graphError(403, code))
    await assert.rejects(live(fetchImpl).listCampaigns('act_100000000000001'), (err: unknown) => err instanceof IntegrationError && err.kind === 'permission' && !err.retryable)
    assert.equal(calls.length, 1)
  }
})

test('verify reports which needed permissions are missing', async () => {
  const { fetchImpl } = graphFetch((url) => {
    if (url.pathname.endsWith('/me/permissions')) return { status: 200, body: { data: [{ permission: 'public_profile', status: 'granted' }, { permission: 'ads_read', status: 'declined' }] } }
    if (url.pathname.endsWith('/me')) return { status: 200, body: { id: '1', name: 'Fixture system user' } }
    return { status: 200, body: { id: 'act_100000000000001', name: 'Fixture', account_status: 1, currency: 'EUR' } }
  })
  const result = await live(fetchImpl).verify('act_100000000000001')
  assert.deepEqual(result.permissions.missing, ['ads_read'])
  assert.equal(result.account?.currency, 'EUR')
})

test('an answer that is not the documented shape is an invalid_response, not a crash', async () => {
  const { fetchImpl } = graphFetch(() => ({ status: 200, body: { data: 'nope' } }))
  await assert.rejects(live(fetchImpl).listCampaigns('act_100000000000001'), (err: unknown) => err instanceof IntegrationError && err.kind === 'invalid_response')
})

test('an account id that is not digits never becomes part of a URL', async () => {
  const { fetchImpl, calls } = graphFetch(() => ({ status: 200, body: { data: [] } }))
  await assert.rejects(live(fetchImpl).listCampaigns('act_1/../../me'))
  assert.equal(calls.length, 0)
})

test('with no API version the adapter does not exist and nothing is called', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN }
  const config = metaConfig(env)
  assert.equal(config.ok, false)
  assert.match(config.ok ? '' : config.reason, /API version not configured/)
  assert.equal(metaFromEnv(env).provider, null)
  assert.equal(metaDescriptor.status(env, null).status, 'not_configured')
  assert.ok(metaDescriptor.capabilities(env).every((c) => !c.available))
  assert.equal(metaConfig({ ...env, MARKETING_META_API_VERSION: 'latest' }).ok, false, 'a version that is not vN.N is refused')
})

test('the stand-in Graph base is ignored in production', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN, MARKETING_META_API_VERSION: 'v99.0', META_GRAPH_BASE: 'http://localhost:9999' }
  const dev = metaConfig(env)
  const prod = metaConfig({ ...env, NODE_ENV: 'production' })
  assert.ok(dev.ok && dev.config.base === 'http://localhost:9999')
  assert.ok(prod.ok && prod.config.base === 'https://graph.facebook.com')
})

test('Meta\'s status maps to publication only, and no status means delivering', () => {
  assert.equal(publicationStatusFor('ACTIVE'), 'published')
  for (const s of ['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED']) assert.equal(publicationStatusFor(s), 'paused')
  for (const s of ['ARCHIVED', 'DELETED']) assert.equal(publicationStatusFor(s), 'archived')
  for (const s of ['IN_PROCESS', 'WITH_ISSUES', 'DISAPPROVED', '', null]) assert.equal(publicationStatusFor(s), 'unknown')
  const all = ['ACTIVE', 'PAUSED', 'ARCHIVED', 'WITH_ISSUES'].map((s) => publicationStatusFor(s) as string)
  assert.ok(!all.includes('delivering') && !all.includes('active_delivery'))
})

test('"connected" needs a successful LIVE run; a fixture run never counts', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN, MARKETING_META_API_VERSION: 'v99.0' }
  const run = (over: Partial<SyncRun>): SyncRun => ({ id: '1', provider: 'meta', client_id: null, kind: 'verify', mode: 'live', status: 'ok', stats: {}, error: null, started_by: null, started_at: '2026-11-23T10:00:00Z', finished_at: '2026-11-23T10:00:01Z', ...over })
  assert.equal(metaDescriptor.status(env, null).status, 'configured_unverified')
  assert.equal(metaDescriptor.status(env, run({})).status, 'connected')
  assert.equal(metaDescriptor.status(env, run({ status: 'failed', error: 'Token expired.' })).status, 'error')
  assert.equal(statusFromRun(env, [], run({ mode: 'fixture' })).status, 'configured_unverified')
  assert.equal(metaDescriptor.status({}, run({})).status, 'not_configured', 'a past success does not outlive the credential')
})

test('the registry shows names and booleans only, and is honest about what is not built', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN, HIGGSFIELD_API_KEY: 'hf-secret-value' }
  const seen = JSON.stringify(INTEGRATIONS.map((e) => [credentialState(e, env), e.capabilities(env), e.status(env, null)]))
  assert.ok(!seen.includes(TOKEN) && !seen.includes('hf-secret-value'))
  assert.equal(higgsfieldDescriptor.status(env, null).status, 'not_configured', 'a set key changes nothing')
  assert.equal(generationProviderFromEnv(), null)
  assert.ok(higgsfieldDescriptor.capabilities(env).filter((c) => c.key !== 'manual').every((c) => !c.available && c.reason))
  const meta = INTEGRATIONS.find((e) => e.id === 'meta')!
  for (const key of ['create', 'budget', 'pause', 'conversions']) assert.equal(meta.capabilities(env).find((c) => c.key === key)?.available, false)
  assert.ok(meta.unverifiedNote && adLibraryDescriptor.unverifiedNote)
  assert.equal(INTEGRATIONS.find((e) => e.id === 'webhooks')!.status(env, null).detail, 'Not implemented.')
})

test('the Ad Library does not borrow the ads token', () => {
  const ready = adLibraryFromEnv({ MARKETING_META_ACCESS_TOKEN: TOKEN, MARKETING_META_API_VERSION: 'v99.0' })
  assert.equal(ready.provider, null)
})

test('history is fetched thirty days at a time', () => {
  assert.deepEqual(windows('2026-08-26', '2026-11-23', 30), [
    { since: '2026-08-26', until: '2026-09-24' }, { since: '2026-09-25', until: '2026-10-24' }, { since: '2026-10-25', until: '2026-11-23' },
  ])
  assert.deepEqual(windows('2026-11-17', '2026-11-23', 30), [{ since: '2026-11-17', until: '2026-11-23' }])
})

test('an Ad Library advertisement maps to an unreviewed research row', async () => {
  const [first, , stopped] = await new FixtureAdLibraryProvider().search({ terms: 'x', country: 'BG' })
  const row = researchRowFor(first, { country: 'bg', treatmentId: null }, '2026-11-23T10:00:00Z')
  assert.equal(row.source, 'sync')
  assert.equal(row.platform, 'meta')
  assert.equal(row.external_ad_id, first.id)
  assert.equal(row.advertiser, first.pageName)
  assert.equal(row.copy, first.bodies[0])
  assert.equal(row.headline, first.titles[0])
  assert.equal(row.first_seen, '2026-09-01')
  assert.equal(row.source_url, first.snapshotUrl)
  assert.equal(row.active, null, 'no stop date is "not reported", not "still running"')
  assert.equal(row.status, 'unreviewed')
  assert.equal(researchRowFor(stopped, { country: 'BG', treatmentId: null }, '2026-11-23T10:00:00Z').active, false)
})

// ------------------------------------------------------------ with a database
test('an Ad Library import skips duplicates, within one answer and across runs, and is recorded as a fixture', async () => {
  const db = await database()
  const admin = await user(db, true)
  const first = await importAdLibrary(as(db, admin), new FixtureAdLibraryProvider(), { terms: 'алайнери', country: 'BG', treatmentId: null, startedBy: admin })
  assert.deepEqual([first.status, first.found, first.added, first.duplicates], ['ok', 2, 2, 0])
  const second = await importAdLibrary(as(db, admin), new FixtureAdLibraryProvider(), { terms: 'алайнери', country: 'BG', treatmentId: null, startedBy: admin })
  assert.deepEqual([second.added, second.duplicates], [0, 2])
  const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_research where platform = 'meta' and external_ad_id like '9000000000000%'`)
  assert.equal(n, 2)
  const runs = await rows<{ mode: string }>(db, `select mode from public.mkt_sync_runs where provider = 'meta_ad_library'`)
  assert.ok(runs.length === 2 && runs.every((r) => r.mode === 'fixture'))
})

test('a sync is idempotent, links only by naming convention, and an ACTIVE ad with no impressions is published with no delivery', async () => {
  const db = await database()
  const admin = await user(db, true)
  const lib = await library(db, 'SYN', admin)
  const client = await mktClient(db)
  const today = '2026-11-23'
  await assignTreatment(as(db, admin), client.id, lib.treatmentId, today, { tasks: false })
  await db.query(`update public.mkt_clients set meta_ad_account = 'act_100000000000001' where id = $1`, [client.id])
  // A campaign a person planned, with the same name Meta uses: it must get the id and keep its plan.
  await db.query(`insert into public.mkt_campaigns (client_id, name, objective, monthly_budget, risks) values ($1, 'Fixture campaign A', 'leads', 900, 'Planned by hand')`, [client.id])

  const provider = new FixtureAdsProvider({ namedAd: `CA_${client.code}_SYN_A01_C01_H01_STATIC45_V01` })
  const worker = as(db)
  const target = { id: client.id, meta_ad_account: 'act_100000000000001' }
  // Asked to be recorded as live; a fixture provider is recorded as a fixture regardless.
  const first = await syncMeta(worker, provider, target, { mode: 'live', today })
  assert.equal(first.status, 'ok', first.error ?? '')
  assert.equal(first.mode, 'fixture')

  const count = async () => {
    const one = async (sql: string) => (await rows<{ n: number }>(db, sql, [client.id]))[0].n
    return {
      campaigns: await one(`select count(*)::int as n from public.mkt_campaigns where client_id = $1`),
      ads: await one(`select count(*)::int as n from public.mkt_ads where client_id = $1`),
      figures: await one(`select count(*)::int as n from public.mkt_performance where client_id = $1`),
    }
  }
  const before = await count()
  assert.deepEqual(before, { campaigns: 2, ads: 3, figures: 7 })
  const snapshot = async () => rows(db, `select external_id, publication_status, delivery_status, concept_id, status_source from public.mkt_ads where client_id = $1 order by external_id`, [client.id])
  const adsBefore = await snapshot()

  const second = await syncMeta(worker, provider, target, { mode: 'live', today })
  assert.equal(second.status, 'ok', second.error ?? '')
  assert.deepEqual(await count(), before, 'running twice yields the same rows')
  assert.deepEqual(await snapshot(), adsBefore)

  const ad = Object.fromEntries(adsBefore.map((a) => [a.external_id as string, a]))
  assert.equal(ad[FIXTURE_AD_IDS.named].concept_id, lib.concept['SYN-A01-C01'])
  assert.deepEqual([ad[FIXTURE_AD_IDS.named].publication_status, ad[FIXTURE_AD_IDS.named].delivery_status], ['published', 'delivering'])
  assert.equal(ad[FIXTURE_AD_IDS.unnamed].concept_id, null, 'a name that does not parse is left for a person')
  assert.equal(ad[FIXTURE_AD_IDS.unnamed].publication_status, 'paused')
  assert.deepEqual([ad[FIXTURE_AD_IDS.activeNoDelivery].publication_status, ad[FIXTURE_AD_IDS.activeNoDelivery].delivery_status], ['published', 'no_delivery'])

  const [planned] = await rows<{ external_id: string; data_source: string; monthly_budget: string; risks: string; objective: string }>(db, `select external_id, data_source, monthly_budget, risks, objective from public.mkt_campaigns where client_id = $1 and name = 'Fixture campaign A'`, [client.id])
  assert.equal(planned.external_id, '120000000000001')
  assert.deepEqual([planned.data_source, Number(planned.monthly_budget), planned.risks, planned.objective], ['manual', 900, 'Planned by hand', 'leads'], 'the plan is untouched')
  const figures = await rows<{ source: string }>(db, `select distinct source from public.mkt_performance where client_id = $1`, [client.id])
  assert.deepEqual(figures.map((f) => f.source), ['sync'])
  const runs = await rows<{ mode: string; status: string }>(db, `select mode, status from public.mkt_sync_runs where provider = 'meta' and client_id = $1`, [client.id])
  assert.ok(runs.length === 2 && runs.every((r) => r.mode === 'fixture' && r.status === 'ok'), 'never recorded as live')
})

test('a failed sync is recorded with a normalised error and writes nothing', async () => {
  const db = await database()
  const client = await mktClient(db)
  class Failing extends FixtureAdsProvider {
    override async listAds(): Promise<never> { throw new IntegrationError('auth', `Token expired. (${TOKEN})`) }
  }
  const result = await syncMeta(as(db), new Failing(), { id: client.id, meta_ad_account: 'act_100000000000001' }, { today: '2026-11-23', secrets: [TOKEN] })
  assert.equal(result.status, 'failed')
  assert.ok(result.error && !result.error.includes(TOKEN))
  const [run] = await rows<{ status: string; error: string; stats: { error_kind: string } }>(db, `select status, error, stats from public.mkt_sync_runs where client_id = $1`, [client.id])
  assert.deepEqual([run.status, run.stats.error_kind], ['failed', 'auth'])
  const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_campaigns where client_id = $1`, [client.id])
  assert.equal(n, 0)
})

test('automations are idempotent, use the shared rhythm key, and a dry run writes nothing', async () => {
  const db = await database()
  const admin = await user(db, true)
  const client = await mktClient(db, { status: 'active' })
  // Monday 2 November 2026: a rhythm day, and within the first three days of a month.
  const today = '2026-11-02'
  assert.equal(isoWeek(today), '2026-W45')
  const [experiment] = await rows<{ id: string }>(db, `insert into public.mkt_experiments (client_id, title, category, status, review_date, owner_id) values ($1, 'Fixture experiment', 'concept', 'running', '2026-11-01', $2) returning id`, [client.id, admin])
  await db.query(`update public.mkt_settings set weekly_rhythm = $1::jsonb`, [JSON.stringify([{ day: 'Monday', title: 'Review delivery', body: '' }, { day: 'mon', title: 'Second Monday item', body: '' }, { day: 'someday', title: 'No day', body: '' }])])
  const worker = as(db)
  const tasks = async () => (await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_tasks`))[0].n

  const start = await tasks()
  const dry = await runAutomations(worker, today, { dryRun: true })
  assert.equal(await tasks(), start, 'a dry run creates nothing')
  assert.ok(dry.find((r) => r.code === 'experiment_review_due')!.planned >= 1)
  assert.equal((await rows<{ status: string }>(db, `select status from public.mkt_experiments where id = $1`, [experiment.id]))[0].status, 'running')

  const first = await runAutomations(worker, today)
  assert.deepEqual(first.filter((r) => !r.ok).map((r) => `${r.code}: ${r.error}`), [])
  assert.equal(first.length, 8)
  const after = await tasks()
  assert.ok(after > start)
  const second = await runAutomations(worker, today)
  assert.equal(await tasks(), after, 'running twice makes no second task')
  assert.ok(second.every((r) => r.ok))
  assert.equal(second.find((r) => r.code === 'experiment_review_due')!.applied, 0)

  assert.equal((await rows<{ status: string }>(db, `select status from public.mkt_experiments where id = $1`, [experiment.id]))[0].status, 'in_review')
  const keys = (await rows<{ dedupe_key: string }>(db, `select dedupe_key from public.mkt_tasks where dedupe_key like 'rhythm:2026-W45:%' order by dedupe_key`)).map((t) => t.dedupe_key)
  assert.deepEqual(keys, ['rhythm:2026-W45:monday', 'rhythm:2026-W45:monday:2'])
  const [review] = await rows<{ assignee_id: string }>(db, `select assignee_id from public.mkt_tasks where dedupe_key = $1`, [`exp-review:${experiment.id}:2026-11-01`])
  assert.equal(review.assignee_id, admin)
  const [{ n: reports }] = await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_tasks where dedupe_key = $1`, [`report:${client.id}:2026-10`])
  assert.equal(reports, 1)
  const [switched] = await rows<{ last_result: string }>(db, `select last_result from public.mkt_automations where code = 'weekly_rhythm'`)
  assert.match(switched.last_result, /^ok:/)

  await db.query(`update public.mkt_automations set enabled = false where code = 'report_period_ended'`)
  const off = await runAutomations(worker, today)
  assert.deepEqual([off.find((r) => r.code === 'report_period_ended')!.enabled, off.find((r) => r.code === 'report_period_ended')!.planned], [false, 0])
  await db.query(`update public.mkt_automations set enabled = true where code = 'report_period_ended'`)
})

test('a failed live run notifies marketing admins once', async () => {
  const db = await database()
  const director = await (await import('./marketing-harness.mts')).staff(db, 'director')
  const today = new Date().toISOString().slice(0, 10)
  const [run] = await rows<{ id: string }>(db, `insert into public.mkt_sync_runs (provider, kind, mode, status, error) values ('meta', 'sync', 'live', 'failed', 'Token expired.') returning id`)
  await db.query(`insert into public.mkt_sync_runs (provider, kind, mode, status, error) values ('meta', 'sync', 'fixture', 'failed', 'fixture failure')`)
  const mine = async () => (await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_notifications where user_id = $1 and kind = 'integration'`, [director]))[0].n
  const before = await mine()
  await runAutomations(as(db), today)
  assert.equal(await mine(), before + 1, 'the live failure, not the fixture one')
  await runAutomations(as(db), today)
  assert.equal(await mine(), before + 1)
  const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_activity where action = 'automation.sync_failure_notified' and entity_id = $1`, [run.id])
  assert.equal(n, 1)
})

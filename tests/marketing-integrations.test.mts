import assert from 'node:assert/strict'
import test from 'node:test'
import { isoWeek, runAutomations } from '../lib/marketing/automations.ts'
import { MetaAdLibraryProvider, adLibraryDescriptor, adLibraryFromEnv, importAdLibrary, researchRowFor } from '../lib/marketing/integrations/adlibrary.ts'
import {
  FIXTURE_AD_IDS, FIXTURE_PNG, FIXTURE_PREFIX, FixtureAdLibraryProvider, FixtureAdsProvider, HIGGSFIELD_REQUEST_ID,
  adSetsPage, adsPage, graphError, graphFetch, higgsfieldReply, insightRow, pagedCampaigns, scriptedFetch,
} from '../lib/marketing/integrations/fixtures.ts'
import {
  HiggsfieldProvider, checkGeneration, generatedPath, generationProviderFromEnv, higgsfieldConfig, higgsfieldDescriptor, requestGeneration,
} from '../lib/marketing/integrations/higgsfield.ts'
import {
  EFFECTIVE_STATUSES, MetaAdsProvider, lookbackDays, metaConfig, metaDescriptor, metaFromEnv, normaliseAccountId, publicationStatusFor, toInsight, validAccountId,
} from '../lib/marketing/integrations/meta.ts'
import { adStatusBasis, campaignStatusFor, deliveryFrom, externalTransitionAllowed, syncMeta } from '../lib/marketing/integrations/meta-sync.ts'
import { INTEGRATIONS, credentialState } from '../lib/marketing/integrations/registry.ts'
import { IntegrationError, explainError, fixtureMode, normaliseError, statusFromRun, windows, type SyncRun } from '../lib/marketing/integrations/types.ts'
import { assignTreatment } from '../lib/marketing/service.ts'
import type { Brief } from '../lib/marketing/types.ts'
import { database, rows, user } from './followup-harness.mts'
import { as, library, mktClient } from './marketing-harness.mts'

/**
 * EVERYTHING HERE RUNS AGAINST FIXTURES. No test in this file talks to Meta
 * or Higgsfield. The provider-shaped answers follow the providers' official
 * sources as named above each fixture in lib/marketing/integrations/fixtures.ts
 * (Meta's official SDKs and example code; Higgsfield's official SDK), because
 * the reference pages could not be reached. These tests prove what the
 * adapters do with such answers - paging, retrying, naming errors, never
 * leaking a credential, idempotent writes - and nothing about what the
 * services send today. No adapter has been run live.
 */

const TOKEN = 'EAAfixturetoken0123456789abcdef'
const noSleep = async () => {}
const live = (fetchImpl: typeof fetch, sleeps: number[] = [], leadTypes: string[] = []) =>
  new MetaAdsProvider({ token: TOKEN, version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: async (ms) => { sleeps.push(ms) }, backoffMs: 10, leadTypes })

// ------------------------------------------------------------------ Meta
test('paging follows cursors.after until there is no next, sends the token in a header and never requests the ready-made next link', async () => {
  const { fetchImpl, calls } = graphFetch((url) => pagedCampaigns(url))
  const provider = live(fetchImpl)
  const campaigns = await provider.listCampaigns('act_100000000000001')
  assert.deepEqual(campaigns.map((c) => c.id), ['1', '2', '3'])
  assert.equal(calls.length, 2, 'the last page keeps cursors.after but has no next, and paging stops there')
  assert.ok(calls.every((c) => c.authorization === `Bearer ${TOKEN}` && c.method === 'GET'))
  assert.ok(calls.every((c) => !c.url.includes('access_token') && !c.url.includes(TOKEN)), 'the token is in no URL')
  assert.equal(new URL(calls[1].url).searchParams.get('after'), 'cursor-2')
  assert.equal(new URL(calls[0].url).pathname, '/v99.0/act_100000000000001/campaigns')
  assert.ok(!new URL(calls[0].url).searchParams.get('fields')!.includes('budget'), 'budgets are not requested')
  assert.ok(!('dailyBudgetMinor' in campaigns[0]))
  assert.equal(provider.usagePct(), 41, 'the highest usage figure in the header is exposed')
})

test('ad sets and ads are read from their own edges with the SDK field names', async () => {
  const { fetchImpl, calls } = graphFetch((url) => (url.pathname.endsWith('/adsets') ? adSetsPage : adsPage))
  const provider = live(fetchImpl)
  const sets = await provider.listAdSets('act_100000000000001')
  const ads = await provider.listAds('act_100000000000001')
  assert.deepEqual(sets.map((s) => [s.id, s.campaignId, s.effectiveStatus]), [['130000000000001', '120000000000001', 'ACTIVE'], ['130000000000002', '120000000000002', 'CAMPAIGN_PAUSED']])
  assert.deepEqual(ads.map((a) => [a.id, a.adsetId, a.creativeId]), [[FIXTURE_AD_IDS.named, '130000000000001', '140000000000001'], [FIXTURE_AD_IDS.unnamed, '130000000000002', '140000000000002']])
  assert.equal(new URL(calls[0].url).searchParams.get('fields'), 'id,name,campaign_id,status,effective_status')
  assert.equal(new URL(calls[1].url).searchParams.get('fields'), 'id,name,status,effective_status,adset_id,campaign_id,creative')
})

test('insights ask for one row per day at ad level, read link clicks, and count leads only for configured action types', async () => {
  const { fetchImpl, calls } = graphFetch(() => ({ status: 200, body: { data: [insightRow('2026-11-20', FIXTURE_AD_IDS.named)], paging: { cursors: { before: 'a', after: 'b' } } } }))
  const [row] = await live(fetchImpl, [], ['offsite_conversion.fb_pixel_lead']).insights('act_100000000000001', { since: '2026-11-20', until: '2026-11-20', level: 'ad' })
  const params = new URL(calls[0].url).searchParams
  assert.deepEqual([params.get('level'), params.get('time_increment'), params.get('time_range')], ['ad', '1', '{"since":"2026-11-20","until":"2026-11-20"}'])
  assert.deepEqual([row.spend, row.impressions, row.reach, row.frequency, row.linkClicks, row.allClicks, row.landingViews, row.platformLeads, row.currency], [12.34, 1500, 1200, 1.25, 31, 40, 18, 2, 'EUR'])
  // Without a configured type, the platform's lead count is not guessed.
  assert.equal(toInsight(insightRow('2026-11-20', '1')).platformLeads, null)
  assert.equal(toInsight(insightRow('2026-11-20', '1'), ['lead']).platformLeads, null, 'a type that is absent is "not reported", not zero')
  assert.throws(() => toInsight({ ...insightRow('2026-11-20', '1'), date_stop: '2026-11-26' }), (err: unknown) => err instanceof IntegrationError && err.kind === 'invalid_response')
})

test('a rate limit is retried with backoff and then succeeds', async () => {
  const sleeps: number[] = []
  const { fetchImpl, calls } = graphFetch((url, nth) => (nth === 0 ? graphError(400, 17) : pagedCampaigns(new URL(`${url.origin}${url.pathname}?after=x`))))
  const campaigns = await live(fetchImpl, sleeps).listCampaigns('100000000000001')
  assert.equal(campaigns.length, 1)
  assert.equal(calls.length, 2)
  assert.deepEqual(sleeps, [10])
})

test('a rate limit that does not clear fails as rate_limit after bounded retries, with a sentence a person can act on', async () => {
  const { fetchImpl, calls } = graphFetch(() => ({ status: 429, body: {} }))
  const provider = new MetaAdsProvider({ token: TOKEN, version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: noSleep, retries: 2 })
  const error = await provider.listAds('act_100000000000001').then(() => null, (err: unknown) => err)
  assert.ok(error instanceof IntegrationError && error.kind === 'rate_limit' && error.retryable)
  assert.match(error.message, /^Rate limited/)
  assert.equal(calls.length, 3)
})

test('Meta\'s is_transient flag makes an otherwise unknown error retryable', async () => {
  const { fetchImpl, calls } = graphFetch((url, nth) => (nth === 0 ? { status: 400, body: { error: { message: 'x', type: 'OAuthException', code: 999, is_transient: true } } } : pagedCampaigns(new URL(`${url.origin}${url.pathname}?after=x`))))
  await live(fetchImpl).listCampaigns('act_100000000000001')
  assert.equal(calls.length, 2)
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
  assert.match(error.message, /^Authentication failed/)
})

test('a missing permission is a permission error, not a retry', async () => {
  for (const code of [10, 200, 294]) {
    const { fetchImpl, calls } = graphFetch(() => graphError(403, code))
    await assert.rejects(live(fetchImpl).listCampaigns('act_100000000000001'), (err: unknown) => err instanceof IntegrationError && err.kind === 'permission' && !err.retryable)
    assert.equal(calls.length, 1)
  }
})

test('verify reports which needed permissions are missing, from the permissions edge', async () => {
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

test('an account id that is not act_<digits> never becomes part of a URL', async () => {
  const { fetchImpl, calls } = graphFetch(() => ({ status: 200, body: { data: [] } }))
  await assert.rejects(live(fetchImpl).listCampaigns('act_1/../../me'))
  assert.equal(calls.length, 0)
  assert.equal(normaliseAccountId('1234567890'), 'act_1234567890')
  assert.equal(validAccountId(' act_1234567890 '), 'act_1234567890')
  for (const bad of ['act_12', 'abc', 'act_123x456789', '']) assert.equal(validAccountId(bad), null)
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

test('the stand-in Graph base is ignored in production, and the look-back is bounded', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN, MARKETING_META_API_VERSION: 'v99.0', META_GRAPH_BASE: 'http://localhost:9999' }
  const dev = metaConfig(env)
  const prod = metaConfig({ ...env, NODE_ENV: 'production' })
  assert.ok(dev.ok && dev.config.base === 'http://localhost:9999')
  assert.ok(prod.ok && prod.config.base === 'https://graph.facebook.com')
  assert.equal(lookbackDays({}), 7)
  assert.equal(lookbackDays({ MARKETING_META_LOOKBACK_DAYS: '14' }), 14)
  for (const bad of ['0', '90', 'x', '3.5']) assert.equal(lookbackDays({ MARKETING_META_LOOKBACK_DAYS: bad }), 7)
})

test('every documented effective_status maps to a publication status, and none of them means delivering', () => {
  assert.equal(publicationStatusFor('ACTIVE'), 'published')
  for (const s of ['PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED']) assert.equal(publicationStatusFor(s), 'paused')
  for (const s of ['ARCHIVED', 'DELETED']) assert.equal(publicationStatusFor(s), 'archived')
  for (const s of ['PENDING_REVIEW', 'DISAPPROVED']) assert.equal(publicationStatusFor(s), 'not_published')
  for (const s of ['IN_PROCESS', 'WITH_ISSUES', 'PREAPPROVED', 'PENDING_BILLING_INFO', '', null]) assert.equal(publicationStatusFor(s), 'unknown')
  const all = [...EFFECTIVE_STATUSES.ad, ...EFFECTIVE_STATUSES.adset, ...EFFECTIVE_STATUSES.campaign].map((s) => publicationStatusFor(s) as string)
  assert.ok(!all.includes('delivering') && !all.includes('active_delivery'))
  assert.deepEqual(['ACTIVE', 'PAUSED', 'ARCHIVED', 'IN_PROCESS'].map(campaignStatusFor), ['published', 'paused', 'archived', null])
  assert.ok(externalTransitionAllowed('published', 'paused') && externalTransitionAllowed('paused', 'published') && externalTransitionAllowed('published', 'archived'))
  assert.ok(!externalTransitionAllowed('archived', 'published') && !externalTransitionAllowed('paused', 'paused'))
})

test('delivery is read from impressions only; the newer of a confirmation and Meta\'s report decides the status', () => {
  assert.deepEqual(deliveryFrom(['2026-11-20', '2026-11-22'], '2026-11-23', null), { delivery_status: 'delivering', first_delivery_on: '2026-11-20', last_delivery_on: '2026-11-22' })
  assert.deepEqual(deliveryFrom(['2026-11-01'], '2026-11-23', '2026-10-01'), { delivery_status: 'stopped', first_delivery_on: '2026-10-01', last_delivery_on: '2026-11-01' })
  assert.equal(deliveryFrom([], '2026-11-23', null).delivery_status, 'no_delivery')
  assert.equal(deliveryFrom([], '2026-11-23', '2026-10-01').delivery_status, 'stopped')
  assert.deepEqual(adStatusBasis({ status_confirmed_at: '2026-11-23T10:00:00Z', external_status: 'ACTIVE', external_status_at: '2026-11-22T10:00:00Z' }), { basis: 'manual', at: '2026-11-23T10:00:00Z' })
  assert.deepEqual(adStatusBasis({ status_confirmed_at: '2026-11-21T10:00:00Z', external_status: 'PAUSED', external_status_at: '2026-11-22T10:00:00Z' }), { basis: 'platform', at: '2026-11-22T10:00:00Z' })
  assert.equal(adStatusBasis({ status_confirmed_at: null, external_status: null, external_status_at: null }).basis, 'none')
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

test('fixture mode needs both variables, and is refused on the production deployment whatever they say', () => {
  const on = { MARKETING_INTEGRATION_FIXTURES: 'true', MARKETING_FIXTURES_ACK: 'not-live' }
  assert.equal(fixtureMode(on).on, true)
  assert.equal(fixtureMode({ ...on, NODE_ENV: 'production' }).on, true, 'local QA runs next start, so NODE_ENV is not the guard')
  assert.equal(fixtureMode({ ...on, VERCEL_ENV: 'production' }).on, false)
  assert.equal(fixtureMode({ MARKETING_INTEGRATION_FIXTURES: 'true' }).on, false)
  assert.equal(fixtureMode({ ...on, MARKETING_FIXTURES_ACK: 'yes' }).on, false)
  assert.equal(fixtureMode({ ...on, MARKETING_INTEGRATION_FIXTURES: '1' }).on, false)
  assert.equal(fixtureMode({}).on, false)
})

test('each fixture failure scenario fails the way the live adapter would, with a readable sentence', async () => {
  const kinds: Record<string, string> = { expired_token: 'auth', rate_limited: 'rate_limit', network_error: 'network', missing_permission: 'permission' }
  for (const [scenario, kind] of Object.entries(kinds)) {
    const provider = new FixtureAdsProvider({ scenario: scenario as 'expired_token' })
    const error = await provider.listCampaigns().then(() => null, (err: unknown) => err)
    assert.ok(error instanceof IntegrationError && error.kind === kind, scenario)
    assert.ok(!/at .*\.ts:\d+/.test(explainError(normaliseError(error))), 'no stack trace')
  }
  const verify = await new FixtureAdsProvider({ scenario: 'missing_permission' }).verify()
  assert.deepEqual(verify.permissions.missing, ['ads_read'])
  const ok = new FixtureAdsProvider()
  assert.ok((await ok.listCampaigns()).every((c) => c.name.startsWith(FIXTURE_PREFIX)), 'fixture data is marked in the data itself')
  assert.ok((await ok.listAdSets()).every((s) => s.name.startsWith(FIXTURE_PREFIX)))
})

test('the registry shows names and booleans only, and is honest about what is not built', () => {
  const env = { MARKETING_META_ACCESS_TOKEN: TOKEN, HIGGSFIELD_CREDENTIALS: 'hfkey:hf-secret-value' }
  const seen = JSON.stringify(INTEGRATIONS.map((e) => [credentialState(e, env), e.capabilities(env), e.status(env, null)]))
  assert.ok(!seen.includes(TOKEN) && !seen.includes('hf-secret-value'))
  assert.equal(higgsfieldDescriptor.status(env, null).status, 'not_configured', 'credentials without a model endpoint are not enough')
  assert.equal(generationProviderFromEnv(env).provider, null)
  const meta = INTEGRATIONS.find((e) => e.id === 'meta')!
  for (const key of ['create', 'budget', 'pause', 'conversions', 'budgets']) assert.equal(meta.capabilities(env).find((c) => c.key === key)?.available, false)
  assert.ok(meta.unverifiedNote && adLibraryDescriptor.unverifiedNote)
  for (const e of [metaDescriptor, adLibraryDescriptor, higgsfieldDescriptor]) {
    assert.ok(e.facts?.length, `${e.id} says what is known`)
    assert.ok(e.facts!.every((f) => f.source.length > 10), `${e.id}: every statement has a source or a reason`)
    assert.ok(e.facts!.some((f) => f.state === 'fixtures_only'))
  }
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

// ------------------------------------------------------------ Ad Library
test('the Ad Library adapter sends Meta\'s example parameters, pages by next without its token, and maps the documented fields', async () => {
  // Shape: data[] of archived ads with the fields in Meta's example code's valid list; paging.next as that code follows it.
  const row = (id: string) => ({
    id, page_id: '100000000000009', page_name: `${FIXTURE_PREFIX} Clinic`, ad_creative_bodies: ['Текст'], ad_creative_link_titles: ['Заглавие'], ad_creative_link_captions: ['example.test'],
    ad_delivery_start_time: '2026-09-01', ad_snapshot_url: `https://www.facebook.com/ads/archive/render_ad/?id=${id}&access_token=SNAPSHOT-TOKEN`, publisher_platforms: ['facebook'], languages: ['bg'],
  })
  const { fetchImpl, calls } = scriptedFetch((url) => (url.searchParams.get('after')
    ? { status: 200, body: { data: [row('2')] } }
    : { status: 200, body: { data: [row('1')], paging: { cursors: { after: 'c2' }, next: `https://elsewhere.test/v99.0/ads_archive?access_token=${TOKEN}&after=c2&search_terms=x` } } }))
  const provider = new MetaAdLibraryProvider({ token: TOKEN, version: 'v99.0', base: 'https://graph.fixture.test', fetchImpl, sleep: noSleep })
  const ads = await provider.search({ terms: 'алайнери', country: 'bg' })
  assert.deepEqual(ads.map((a) => a.id), ['1', '2'])
  const first = new URL(calls[0].url).searchParams
  assert.deepEqual([first.get('ad_reached_countries'), first.get('ad_active_status'), first.get('search_terms')], ['BG', 'ALL', 'алайнери'])
  assert.equal(new URL(calls[1].url).host, 'graph.fixture.test', 'a paging link cannot send the request elsewhere')
  assert.ok(calls.every((c) => !c.url.includes('access_token') && c.authorization === `Bearer ${TOKEN}`))
  assert.equal(ads[0].startTime, '2026-09-01')
  assert.equal(researchRowFor(ads[0], { country: 'BG', treatmentId: null }, '2026-11-23T10:00:00Z').first_seen, '2026-09-01')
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

// ------------------------------------------------------------ Higgsfield
const HF = { keyId: 'hfkeyid', keySecret: 'hf-secret-0123456789', imageEndpoint: 'flux-pro/kontext/max/text-to-image', base: 'https://api.higgsfield.fixture.test' }

test('Higgsfield configuration needs KEY_ID:KEY_SECRET and a model endpoint; the stand-in base is ignored in production', () => {
  assert.equal(higgsfieldConfig({}).ok, false)
  assert.equal(higgsfieldConfig({ HIGGSFIELD_CREDENTIALS: 'only-one-part' }).ok, false)
  const ok = higgsfieldConfig({ HIGGSFIELD_CREDENTIALS: 'a:b', HIGGSFIELD_IMAGE_ENDPOINT: '/flux-pro/kontext/max/text-to-image', HIGGSFIELD_API_BASE: 'http://localhost:1', NODE_ENV: 'production' })
  assert.ok(ok.ok && ok.config.imageEndpoint === 'flux-pro/kontext/max/text-to-image' && ok.config.base === 'https://api.higgsfield.ai')
  const bad = higgsfieldConfig({ HIGGSFIELD_CREDENTIALS: 'a:b', HIGGSFIELD_IMAGE_ENDPOINT: '../../requests' })
  assert.ok(bad.ok && bad.config.imageEndpoint === null, 'an endpoint that could walk the URL path is refused')
  assert.ok(generationProviderFromEnv({ HIGGSFIELD_CREDENTIALS: 'a:b', HIGGSFIELD_IMAGE_ENDPOINT: 'm/x' }).provider)
  assert.equal(higgsfieldDescriptor.capabilities({ HIGGSFIELD_CREDENTIALS: 'a:b', HIGGSFIELD_IMAGE_ENDPOINT: 'm/x' }).find((c) => c.key === 'submit_video')?.available, false)
})

test('Higgsfield: submit once with the documented header and body, poll the documented status path, map every documented status', async () => {
  const { fetchImpl, calls } = scriptedFetch((url) => (url.pathname.endsWith('/status') ? higgsfieldReply('in_progress') : higgsfieldReply('queued')))
  const provider = new HiggsfieldProvider({ ...HF, fetchImpl, sleep: noSleep })
  const job = await provider.submitImage({ briefId: 'b', prompt: 'A calm, natural photograph of a dental consultation.', format: 'static_1x1' })
  assert.deepEqual([job.externalJobId, job.status], [HIGGSFIELD_REQUEST_ID, 'queued'])
  assert.equal(calls[0].method, 'POST')
  assert.equal(new URL(calls[0].url).pathname, '/flux-pro/kontext/max/text-to-image')
  assert.equal(calls[0].authorization, `Key ${HF.keyId}:${HF.keySecret}`)
  assert.deepEqual(JSON.parse(calls[0].body!), { prompt: 'A calm, natural photograph of a dental consultation.', aspect_ratio: '1:1' })
  assert.equal((await provider.status(HIGGSFIELD_REQUEST_ID)).status, 'running')
  assert.equal(new URL(calls[1].url).pathname, `/requests/${HIGGSFIELD_REQUEST_ID}/status`)
  for (const [raw, ours] of [['completed', 'succeeded'], ['failed', 'failed'], ['nsfw', 'failed']] as const) {
    const { fetchImpl: f } = scriptedFetch(() => higgsfieldReply(raw))
    assert.equal((await new HiggsfieldProvider({ ...HF, fetchImpl: f }).status(HIGGSFIELD_REQUEST_ID)).status, ours)
  }
  // A 4:5 format has no ratio in the SDK's documentation, so none is sent.
  const { fetchImpl: f2, calls: c2 } = scriptedFetch(() => higgsfieldReply('queued'))
  await new HiggsfieldProvider({ ...HF, fetchImpl: f2 }).submitImage({ briefId: 'b', prompt: 'A calm, natural photograph of a dental consultation.', format: 'static_4x5' })
  assert.deepEqual(Object.keys(JSON.parse(c2[0].body!)), ['prompt'])
})

test('Higgsfield errors are named, a billable submission is never retried, and the secret never appears', async () => {
  for (const [status, kind] of [[401, 'auth'], [403, 'permission'], [422, 'unknown'], [503, 'unknown']] as const) {
    const { fetchImpl, calls } = scriptedFetch(() => ({ status, body: { detail: `bad ${HF.keySecret}` } }))
    const error = await new HiggsfieldProvider({ ...HF, fetchImpl, sleep: noSleep }).submitImage({ briefId: 'b', prompt: 'A long enough prompt for the test.', format: 'static_1x1' }).then(() => null, (e: unknown) => e)
    assert.ok(error instanceof IntegrationError && error.kind === kind, String(status))
    assert.equal(calls.length, 1, 'a POST is sent once, even on a server error')
    assert.ok(!normaliseError(error, [HF.keySecret]).message.includes(HF.keySecret))
  }
  const { fetchImpl } = scriptedFetch(() => ({ status: 403, body: {} }))
  const credits = await new HiggsfieldProvider({ ...HF, fetchImpl }).submitImage({ briefId: 'b', prompt: 'A long enough prompt for the test.', format: 'static_1x1' }).then(() => null, (e: unknown) => e)
  assert.match((credits as Error).message, /Not enough credits/)
})

test('Higgsfield: the finished file is downloaded without our credentials and only as an accepted type', async () => {
  const { fetchImpl, calls } = scriptedFetch((url) => (url.host.startsWith('cdn.')
    ? new Response(FIXTURE_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
    : higgsfieldReply('completed')))
  const file = await new HiggsfieldProvider({ ...HF, fetchImpl }).fetchAsset(HIGGSFIELD_REQUEST_ID)
  assert.deepEqual([file.mime, file.bytes.byteLength], ['image/png', FIXTURE_PNG.byteLength])
  const download = calls.find((c) => c.url.includes('cdn.'))!
  assert.equal(download.authorization, null, 'the API key is not sent to the media host')
  const { fetchImpl: html } = scriptedFetch((url) => (url.host.startsWith('cdn.') ? new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }) : higgsfieldReply('completed')))
  await assert.rejects(new HiggsfieldProvider({ ...HF, fetchImpl: html }).fetchAsset(HIGGSFIELD_REQUEST_ID), (e: unknown) => e instanceof IntegrationError && e.kind === 'invalid_response')
  assert.match(generatedPath('ABC', 'image/jpeg', '00000000-0000-4000-8000-000000000000'), /^ABC\/00000000-0000-4000-8000-000000000000-higgsfield\.jpg$/)
})

test('a Higgsfield job becomes a draft generated asset linked to its brief, once, through the same records as an upload', async () => {
  const db = await database()
  const admin = await user(db, true)
  const client = await mktClient(db)
  const [brief] = await rows<Brief>(db, `insert into public.mkt_briefs (client_id, code, title, format, prompt) values ($1, $2, 'Fixture brief', 'static_1x1', 'A calm, natural photograph of a dental consultation.') returning *`, [client.id, `CA_${client.code}_BRIEF`])
  let polls = 0
  const { fetchImpl } = scriptedFetch((url) => {
    if (url.host.startsWith('cdn.')) return new Response(FIXTURE_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
    if (url.pathname.endsWith('/status')) return higgsfieldReply(polls++ === 0 ? 'in_progress' : 'completed')
    return higgsfieldReply('queued')
  })
  const provider = new HiggsfieldProvider({ ...HF, fetchImpl })
  const stored: string[] = []
  const store = async (path: string) => { stored.push(path) }
  const staff = as(db, admin)

  const job = await requestGeneration(staff, provider, brief)
  assert.deepEqual([job.status, job.external_job_id, job.model, job.kind], ['queued', HIGGSFIELD_REQUEST_ID, HF.imageEndpoint, 'image'])
  const running = await checkGeneration(staff, provider, job.id, store)
  assert.deepEqual([running.job.status, running.asset, stored.length], ['running', null, 0])
  const done = await checkGeneration(staff, provider, job.id, store)
  assert.ok(done.asset)
  assert.deepEqual(
    [done.asset.source, done.asset.provider, done.asset.model, done.asset.external_job_id, done.asset.brief_id, done.asset.status, done.asset.prompt, done.asset.mime],
    ['generated', 'higgsfield', HF.imageEndpoint, HIGGSFIELD_REQUEST_ID, brief.id, 'draft', brief.prompt, 'image/png'],
  )
  assert.equal(stored.length, 1)
  assert.ok(stored[0].startsWith(`${client.code}/`))
  assert.equal(done.job.asset_id, done.asset.id)
  const again = await checkGeneration(staff, provider, job.id, store)
  assert.deepEqual([again.asset, stored.length], [null, 1], 'checking a finished job again stores nothing twice')
  // Nothing in this flow touches ads.
  const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from public.mkt_ads where client_id = $1`, [client.id])
  assert.equal(n, 0)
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

test('a sync is idempotent, records external campaigns as external, links only by naming convention, and an ACTIVE ad with no impressions is published with no delivery', async () => {
  const db = await database()
  const admin = await user(db, true)
  const lib = await library(db, 'SYN', admin)
  const client = await mktClient(db)
  const today = '2026-11-23'
  await assignTreatment(as(db, admin), client.id, lib.treatmentId, today, { tasks: false })
  await db.query(`update public.mkt_clients set meta_ad_account = 'act_100000000000001' where id = $1`, [client.id])
  // A campaign a person planned, with the same name Meta uses: it must get the id and keep its plan.
  await db.query(`insert into public.mkt_campaigns (client_id, name, objective, monthly_budget, risks) values ($1, $2, 'leads', 900, 'Planned by hand')`, [client.id, `${FIXTURE_PREFIX} Campaign A`])

  const provider = new FixtureAdsProvider({ namedAd: `CA_${client.code}_SYN_A01_C01_H01_STATIC45_V01` })
  const worker = as(db)
  const target = { id: client.id, meta_ad_account: 'act_100000000000001' }
  // Asked to be recorded as live; a fixture provider is recorded as a fixture regardless.
  const first = await syncMeta(worker, provider, target, { mode: 'live', today })
  assert.equal(first.status, 'ok', first.error ?? '')
  assert.equal(first.mode, 'fixture')
  assert.equal(first.stats?.adsets_seen, 2)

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
  const snapshot = async () => rows(db, `select external_id, publication_status, delivery_status, concept_id, status_source, adset_name, adset_external_id, external_status, first_delivery_on::text, last_delivery_on::text from public.mkt_ads where client_id = $1 order by external_id`, [client.id])
  const adsBefore = await snapshot()

  const second = await syncMeta(worker, provider, target, { mode: 'live', today })
  assert.equal(second.status, 'ok', second.error ?? '')
  assert.deepEqual(await count(), before, 'running twice yields the same rows')
  assert.deepEqual(await snapshot(), adsBefore)

  const ad = Object.fromEntries(adsBefore.map((a) => [a.external_id as string, a]))
  const named = ad[FIXTURE_AD_IDS.named]
  assert.equal(named.concept_id, lib.concept['SYN-A01-C01'])
  assert.deepEqual([named.publication_status, named.delivery_status, named.external_status], ['published', 'delivering', 'ACTIVE'])
  assert.deepEqual([named.adset_name, named.adset_external_id], [`${FIXTURE_PREFIX} Ad set 1`, '130000000000001'], 'the ad set is read onto the ad')
  assert.deepEqual([named.first_delivery_on, named.last_delivery_on], ['2026-11-17', '2026-11-23'])
  assert.equal(ad[FIXTURE_AD_IDS.unnamed].concept_id, null, 'a name that does not parse is left for a person')
  assert.deepEqual([ad[FIXTURE_AD_IDS.unnamed].publication_status, ad[FIXTURE_AD_IDS.unnamed].external_status], ['paused', 'CAMPAIGN_PAUSED'])
  assert.deepEqual([ad[FIXTURE_AD_IDS.activeNoDelivery].publication_status, ad[FIXTURE_AD_IDS.activeNoDelivery].delivery_status], ['published', 'no_delivery'])

  const [planned] = await rows<{ external_id: string; data_source: string; monthly_budget: string; risks: string; objective: string; origin: string; status: string; external_status: string }>(db, `select external_id, data_source, monthly_budget, risks, objective, origin, status, external_status from public.mkt_campaigns where client_id = $1 and name = $2`, [client.id, `${FIXTURE_PREFIX} Campaign A`])
  assert.equal(planned.external_id, '120000000000001')
  assert.deepEqual([planned.data_source, Number(planned.monthly_budget), planned.risks, planned.objective, planned.origin, planned.status], ['manual', 900, 'Planned by hand', 'leads', 'internal', 'draft'], 'the plan keeps its fields and its workflow status')
  assert.equal(planned.external_status, 'ACTIVE', 'Meta\'s word is recorded beside it')
  const [synced] = await rows<{ origin: string; data_source: string; status: string; approved_by: string | null; external_status: string; daily_budget: string | null }>(db, `select origin, data_source, status, approved_by, external_status, daily_budget from public.mkt_campaigns where client_id = $1 and external_id = '120000000000002'`, [client.id])
  assert.deepEqual([synced.origin, synced.data_source, synced.status, synced.approved_by, synced.external_status, synced.daily_budget], ['external', 'sync', 'paused', null, 'PAUSED', null])
  const figures = await rows<{ source: string }>(db, `select distinct source from public.mkt_performance where client_id = $1`, [client.id])
  assert.deepEqual(figures.map((f) => f.source), ['sync'])
  const runs = await rows<{ mode: string; status: string }>(db, `select mode, status from public.mkt_sync_runs where provider = 'meta' and client_id = $1`, [client.id])
  assert.ok(runs.length === 2 && runs.every((r) => r.mode === 'fixture' && r.status === 'ok'), 'never recorded as live')

  // A history import over a wider window is idempotent too, and adds only the older days.
  const history = await syncMeta(worker, provider, target, { since: '2026-10-25', until: today, kind: 'history', today })
  assert.equal(history.status, 'ok', history.error ?? '')
  const afterHistory = await count()
  assert.equal(afterHistory.figures, 30)
  await syncMeta(worker, provider, target, { since: '2026-10-25', until: today, kind: 'history', today })
  assert.deepEqual(await count(), afterHistory)
  const [{ first_delivery_on }] = await rows<{ first_delivery_on: string }>(db, `select first_delivery_on::text from public.mkt_ads where client_id = $1 and external_id = $2`, [client.id, FIXTURE_AD_IDS.named])
  assert.equal(first_delivery_on, '2026-10-25')
})

test('a manual confirmation is kept with its date; the next sync is newer and its status is used, with Meta\'s word beside it', async () => {
  const db = await database()
  const admin = await user(db, true)
  const client = await mktClient(db)
  const target = { id: client.id, meta_ad_account: 'act_100000000000001' }
  const provider = new FixtureAdsProvider()
  await syncMeta(as(db), provider, target, { today: '2026-11-23' })
  // A person confirms the no-delivery ad as paused.
  await as(db, admin).from('mkt_ads').update({ publication_status: 'paused', status_source: 'manual', status_confirmed_by: admin, status_confirmed_at: new Date().toISOString() }).eq('client_id', client.id).eq('external_id', FIXTURE_AD_IDS.activeNoDelivery)
  const [confirmed] = await rows<{ publication_status: string; status_confirmed_at: string; status_confirmed_by: string; external_status: string; external_status_at: string }>(db, `select publication_status, status_confirmed_at, status_confirmed_by, external_status, external_status_at from public.mkt_ads where client_id = $1 and external_id = $2`, [client.id, FIXTURE_AD_IDS.activeNoDelivery])
  assert.equal(confirmed.publication_status, 'paused')
  assert.equal(adStatusBasis({ status_confirmed_at: new Date(confirmed.status_confirmed_at).toISOString(), external_status: confirmed.external_status, external_status_at: new Date(confirmed.external_status_at).toISOString() }).basis, 'manual')

  await syncMeta(as(db), provider, target, { today: '2026-11-23' })
  const [after] = await rows<{ publication_status: string; status_source: string; status_confirmed_at: string | null; status_confirmed_by: string | null; external_status: string }>(db, `select publication_status, status_source, status_confirmed_at, status_confirmed_by, external_status from public.mkt_ads where client_id = $1 and external_id = $2`, [client.id, FIXTURE_AD_IDS.activeNoDelivery])
  assert.deepEqual([after.publication_status, after.status_source, after.external_status], ['published', 'sync', 'ACTIVE'], 'the newer report decides')
  assert.ok(after.status_confirmed_at && after.status_confirmed_by === admin, 'the confirmation itself is kept, with its date and person')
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
  assert.match(result.error!, /^Authentication failed/)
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

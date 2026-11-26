import type { AdLibraryProvider, LibraryAd, LibraryQuery } from './adlibrary'
import { classifyGraphError, type AdsProvider, type InsightQuery, type MetaAd, type MetaAdSet, type MetaCampaign, type MetaInsight, type VerifyResult } from './meta'
import { IntegrationError, addDays, type FixtureScenario } from './types'

/**
 * TEST FIXTURES. Nothing in this file talks to Meta or Higgsfield, and nothing
 * in it is data about a real account, advertiser, advertisement or job.
 *
 * Two kinds of stand-in live here:
 *
 *   providers (FixtureAdsProvider, FixtureAdLibraryProvider) that return
 *   deterministic rows, for testing what the application does with an answer
 *   and for browser QA in fixture mode. Their `mode` is 'fixture', which every
 *   run writes to mkt_sync_runs, so a run against one can never be shown as a
 *   live connection. Every name they return starts with "[FIXTURE]", so a row
 *   a fixture sync wrote is recognisable wherever it is shown.
 *
 *   fetch stand-ins (graphFetch, higgsfieldFetch) that answer in the shapes
 *   the providers' official sources describe, for testing the real adapters'
 *   paging, retry and error handling. Each fixture names the source its shape
 *   was taken from. Passing these tests proves the adapters' logic, not that
 *   the services answer this way today.
 */

export const FIXTURE_ACCOUNT = 'act_100000000000001'
export const FIXTURE_PREFIX = '[FIXTURE]'

/** Three ads: one named by our convention, one that is not, and one switched on that nobody has been shown. */
export const FIXTURE_AD_IDS = { named: '23850000000000001', unnamed: '23850000000000002', activeNoDelivery: '23850000000000003' }

/** Graph's error envelope; keys as [SDK-PY] facebook_business/exceptions.py reads them. */
export const graphErrorBody = (code: number, subcode?: number, message = 'Fixture error') => ({
  error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'fixture' },
})

export class FixtureAdsProvider implements AdsProvider {
  readonly mode = 'fixture' as const
  calls = { verify: 0, campaigns: 0, adsets: 0, ads: 0, insights: 0 }

  /** `namedAd` lets a test give the first ad a name that matches a concept it created. `scenario` picks a failure for QA. */
  constructor(private readonly options: { namedAd?: string; scenario?: FixtureScenario } = {}) {}

  usagePct(): number | null {
    return this.options.scenario === 'rate_limited' ? 100 : 12
  }

  /** The failure the chosen scenario stands for, built the way the live adapter builds it. */
  private fail(): void {
    switch (this.options.scenario ?? 'ok') {
      case 'expired_token': throw classifyGraphError(400, graphErrorBody(190, 463, 'Error validating access token: Session has expired (fixture)'))
      case 'rate_limited': throw classifyGraphError(400, graphErrorBody(17, undefined, 'User request limit reached (fixture)'))
      case 'network_error': throw new IntegrationError('network', 'The provider could not be reached. (fixture)', { retryable: true })
      case 'missing_permission': throw classifyGraphError(403, graphErrorBody(200, undefined, 'Permissions error (fixture)'))
      default:
    }
  }

  async verify(accountId?: string | null): Promise<VerifyResult> {
    this.calls.verify++
    // A missing permission is not an error at /me: the token answers, and lacks ads_read.
    if (this.options.scenario !== 'missing_permission') this.fail()
    const missing = this.options.scenario === 'missing_permission'
    return {
      user: { id: 'fixture-system-user', name: `${FIXTURE_PREFIX} system user` },
      account: accountId ? { id: FIXTURE_ACCOUNT, name: `${FIXTURE_PREFIX} ad account`, accountStatus: 1, currency: 'EUR' } : null,
      permissions: { granted: missing ? ['public_profile'] : ['ads_read'], missing: missing ? ['ads_read'] : [] },
      usagePct: this.usagePct(),
    }
  }

  async listCampaigns(): Promise<MetaCampaign[]> {
    this.calls.campaigns++
    this.fail()
    return [
      { id: '120000000000001', name: `${FIXTURE_PREFIX} Campaign A`, objective: 'OUTCOME_LEADS', status: 'ACTIVE', effectiveStatus: 'ACTIVE', startTime: '2026-10-01T00:00:00+0000', stopTime: null },
      { id: '120000000000002', name: `${FIXTURE_PREFIX} Campaign B`, objective: 'OUTCOME_LEADS', status: 'PAUSED', effectiveStatus: 'PAUSED', startTime: null, stopTime: null },
    ]
  }

  async listAdSets(): Promise<MetaAdSet[]> {
    this.calls.adsets++
    this.fail()
    return [
      { id: '130000000000001', name: `${FIXTURE_PREFIX} Ad set 1`, campaignId: '120000000000001', status: 'ACTIVE', effectiveStatus: 'ACTIVE' },
      { id: '130000000000002', name: `${FIXTURE_PREFIX} Ad set 2`, campaignId: '120000000000002', status: 'ACTIVE', effectiveStatus: 'CAMPAIGN_PAUSED' },
    ]
  }

  async listAds(): Promise<MetaAd[]> {
    this.calls.ads++
    this.fail()
    return [
      // The named ad keeps our naming convention unprefixed: the convention is what links it to a concept.
      { id: FIXTURE_AD_IDS.named, name: this.options.namedAd ?? 'CA_FIX_INV_A01_C01_H01_STATIC45_V01', status: 'ACTIVE', effectiveStatus: 'ACTIVE', adsetId: '130000000000001', campaignId: '120000000000001', creativeId: '140000000000001' },
      { id: FIXTURE_AD_IDS.unnamed, name: `${FIXTURE_PREFIX} summer promo final v2`, status: 'ACTIVE', effectiveStatus: 'CAMPAIGN_PAUSED', adsetId: '130000000000002', campaignId: '120000000000002', creativeId: '140000000000002' },
      // Switched on, never shown to anyone: published is not delivering.
      { id: FIXTURE_AD_IDS.activeNoDelivery, name: `${FIXTURE_PREFIX} ad with no delivery`, status: 'ACTIVE', effectiveStatus: 'ACTIVE', adsetId: '130000000000001', campaignId: '120000000000001', creativeId: '140000000000003' },
    ]
  }

  /** The named ad delivers every day of the window; the other two report nothing. Same window in, same rows out. */
  async insights(_accountId: string, query: InsightQuery): Promise<MetaInsight[]> {
    this.calls.insights++
    this.fail()
    const rows: MetaInsight[] = []
    for (let day = query.since; day <= query.until; day = addDays(day, 1)) {
      const n = Number(day.slice(8, 10))
      rows.push({
        day, adId: query.level === 'ad' ? FIXTURE_AD_IDS.named : null, adsetId: '130000000000001', campaignId: '120000000000001', currency: 'EUR',
        spend: 10 + n / 10, impressions: 1000 + n * 10, reach: 800 + n, frequency: Math.round(((1000 + n * 10) / (800 + n)) * 100) / 100,
        linkClicks: 20 + n, allClicks: 30 + n, landingViews: 12, platformLeads: 1,
      })
    }
    return rows
  }
}

export class FixtureAdLibraryProvider implements AdLibraryProvider {
  readonly mode = 'fixture' as const
  /** Invented advertisers and copy. The second row repeats the first id, as a paged answer can. */
  async search(_query: LibraryQuery): Promise<LibraryAd[]> {
    const ad = (id: string, page: string, body: string, title: string, stop: string | null): LibraryAd => ({
      id, pageId: `9${id.slice(-5)}`, pageName: page, bodies: [body, `${body} (вариант)`], titles: [title], captions: ['example.test'],
      startTime: '2026-09-01', stopTime: stop, snapshotUrl: `https://www.facebook.com/ads/archive/render_ad/?id=${id}`, platforms: ['facebook', 'instagram'], languages: ['bg'],
    })
    return [
      ad('900000000000001', `${FIXTURE_PREFIX} Примерна клиника`, 'Усмивка без брекети. Запазете безплатна консултация.', 'Прозрачни алайнери', null),
      ad('900000000000001', `${FIXTURE_PREFIX} Примерна клиника`, 'Усмивка без брекети. Запазете безплатна консултация.', 'Прозрачни алайнери', null),
      ad('900000000000002', `${FIXTURE_PREFIX} Друга клиника`, 'Импланти с разсрочено плащане.', 'Зъбни импланти', '2026-10-15'),
    ]
  }
}

// ------------------------------------------------------- scripted fetches
export interface FetchCall { url: string; method: string; authorization: string | null; body: string | null }
/** Kept for the older tests' name. */
export type GraphCall = FetchCall

type Reply = { status: number; body: unknown; headers?: Record<string, string> }

const json = (reply: Reply): Response => new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json', ...(reply.headers ?? {}) } })

/**
 * A fetch that answers from a script. `route` is given the URL, how many times
 * that path has been asked before and the request, and returns the reply (or a
 * ready Response, for a file download). Every call is recorded, so a test can
 * assert what was (and was not) requested.
 */
export function scriptedFetch(route: (url: URL, nth: number, init: RequestInit | undefined) => Reply | Response): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = []
  const seen = new Map<string, number>()
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const nth = seen.get(url.pathname) ?? 0
    seen.set(url.pathname, nth + 1)
    calls.push({ url: url.toString(), method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization'), body: typeof init?.body === 'string' ? init.body : null })
    const reply = route(url, nth, init)
    return reply instanceof Response ? reply : json(reply)
  }) as typeof fetch
  return { fetchImpl, calls }
}

export function graphFetch(route: (url: URL, nth: number) => Reply): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  return scriptedFetch((url, nth) => route(url, nth))
}

/** Graph's error envelope as a reply. Shape: [SDK-PY] facebook_business/exceptions.py (message, type, code, error_subcode, fbtrace_id). */
export const graphError = (status: number, code: number, subcode?: number, message = 'Fixture error'): Reply => ({ status, body: graphErrorBody(code, subcode, message) })

/**
 * Two pages of campaigns.
 * Shape: { data: [...], paging: { cursors: { before, after }, next } }, the
 * structure [SDK-PY] facebook_business/api.py Cursor.load_next_page reads; the
 * last page keeps `cursors.after` and has no `next`, as that code says it
 * does. Row fields from [SDK-JS] src/objects/campaign.js. The "next" link
 * carries a token in its query string to prove it is never followed as given.
 */
export function pagedCampaigns(url: URL): Reply {
  const after = url.searchParams.get('after')
  const row = (id: string) => ({ id, name: `${FIXTURE_PREFIX} Campaign ${id}`, objective: 'OUTCOME_LEADS', status: 'ACTIVE', effective_status: 'ACTIVE', start_time: '2026-10-01T00:00:00+0000' })
  if (!after) {
    return {
      status: 200,
      body: { data: [row('1'), row('2')], paging: { cursors: { before: 'b1', after: 'cursor-2' }, next: `${url.origin}${url.pathname}?access_token=LEAKED-IN-NEXT-LINK&after=cursor-2` } },
      // Header name and keys NOT VERIFIED (search excerpt of Meta's "Rate limiting" page only).
      headers: { 'x-business-use-case-usage': JSON.stringify({ '100000000000001': [{ type: 'ads_insights', call_count: 41, total_cputime: 7, total_time: 19, estimated_time_to_regain_access: 0 }] }) },
    }
  }
  return { status: 200, body: { data: [row('3')], paging: { cursors: { before: 'cursor-2', after: 'cursor-3' } } } }
}

/** Ad sets. Fields from [SDK-JS] src/objects/ad-set.js; CAMPAIGN_PAUSED is in AdSet.EffectiveStatus there. */
export const adSetsPage: Reply = {
  status: 200,
  body: { data: [
    { id: '130000000000001', name: `${FIXTURE_PREFIX} Ad set 1`, campaign_id: '120000000000001', status: 'ACTIVE', effective_status: 'ACTIVE' },
    { id: '130000000000002', name: `${FIXTURE_PREFIX} Ad set 2`, campaign_id: '120000000000002', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED' },
  ], paging: { cursors: { before: 'a', after: 'b' } } },
}

/** Ads. Fields from [SDK-JS] src/objects/ad.js; `creative` is an AdCreative node, of which only `id` is read. */
export const adsPage: Reply = {
  status: 200,
  body: { data: [
    { id: FIXTURE_AD_IDS.named, name: 'CA_FIX_INV_A01_C01_H01_STATIC45_V01', status: 'ACTIVE', effective_status: 'ACTIVE', adset_id: '130000000000001', campaign_id: '120000000000001', creative: { id: '140000000000001' } },
    { id: FIXTURE_AD_IDS.unnamed, name: `${FIXTURE_PREFIX} pending ad`, status: 'ACTIVE', effective_status: 'PENDING_REVIEW', adset_id: '130000000000002', campaign_id: '120000000000002', creative: { id: '140000000000002' } },
  ], paging: { cursors: { before: 'a', after: 'b' } } },
}

/**
 * One day of insights for one ad. Fields from [SDK-JS] src/objects/ads-insights.js;
 * numbers are strings, as [SDK-PY] adobjects/adsinsights.py types spend,
 * impressions, reach, frequency and inline_link_clicks; `actions` items are
 * AdsActionStats {action_type, value} ([SDK-JS] ads-action-stats.js). The
 * action type names are NOT VERIFIED.
 */
export function insightRow(day: string, adId: string, o: { impressions?: string; spend?: string } = {}) {
  return {
    ad_id: adId, adset_id: '130000000000001', campaign_id: '120000000000001', date_start: day, date_stop: day, account_currency: 'EUR',
    spend: o.spend ?? '12.34', impressions: o.impressions ?? '1500', reach: '1200', frequency: '1.25', clicks: '40', inline_link_clicks: '31',
    actions: [{ action_type: 'link_click', value: '31' }, { action_type: 'landing_page_view', value: '18' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '2' }],
  }
}

// --------------------------------------------------------- Higgsfield shapes
/**
 * Answers in the shape the official Higgsfield SDK documents
 * (@higgsfield/client 0.2.6, README.md "Polling & Status Lifecycle" and
 * dist/v2/types.d.ts V2Response, read 2026-11-26). The request_id is the
 * README's own example value.
 */
export const HIGGSFIELD_REQUEST_ID = 'd7e6c0f3-6699-4f6c-bb45-2ad7fd9158ff'
export function higgsfieldReply(status: 'queued' | 'in_progress' | 'completed' | 'failed' | 'nsfw', base = 'https://api.higgsfield.fixture.test'): Reply {
  return {
    status: 200,
    body: {
      status, request_id: HIGGSFIELD_REQUEST_ID,
      status_url: `${base}/requests/${HIGGSFIELD_REQUEST_ID}/status`, cancel_url: `${base}/requests/${HIGGSFIELD_REQUEST_ID}/cancel`,
      ...(status === 'completed' ? { images: [{ url: 'https://cdn.higgsfield.fixture.test/example.png' }] } : {}),
    },
  }
}

/** A PNG's first bytes: enough for a download to be a file with a type. */
export const FIXTURE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

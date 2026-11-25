import type { AdLibraryProvider, LibraryAd, LibraryQuery } from './adlibrary'
import type { AdsProvider, InsightQuery, MetaAd, MetaCampaign, MetaInsight, VerifyResult } from './meta'
import { addDays } from './types'

/**
 * TEST FIXTURES. Nothing in this file talks to Meta and nothing in it is data
 * about a real account, advertiser or advertisement.
 *
 * Two kinds of stand-in live here:
 *
 *   providers (FixtureAdsProvider, FixtureAdLibraryProvider) that return
 *   deterministic rows, for testing what the application does with an answer.
 *   Their `mode` is 'fixture', which the sync writes to mkt_sync_runs, so a run
 *   against one can never be shown as a live connection.
 *
 *   fetch stand-ins (graphFetch) that answer like the Graph API is documented
 *   to, for testing the real adapter's paging, retry and error handling. The
 *   shapes are the engineer's reading of the documentation: passing these
 *   tests proves the adapter's logic, not that Meta behaves this way.
 */

export const FIXTURE_ACCOUNT = 'act_100000000000001'

/** Three ads: one named by our convention, one that is not, and one switched on that nobody has been shown. */
export const FIXTURE_AD_IDS = { named: '23850000000000001', unnamed: '23850000000000002', activeNoDelivery: '23850000000000003' }

export class FixtureAdsProvider implements AdsProvider {
  readonly mode = 'fixture' as const
  calls = { verify: 0, campaigns: 0, ads: 0, insights: 0 }

  /** `namedAd` lets a test give the first ad a name that matches a concept it created. */
  constructor(private readonly options: { namedAd?: string } = {}) {}

  usagePct(): number | null {
    return 12
  }

  async verify(accountId?: string | null): Promise<VerifyResult> {
    this.calls.verify++
    return {
      user: { id: 'fixture-system-user', name: 'Fixture system user' },
      account: accountId ? { id: FIXTURE_ACCOUNT, name: 'Fixture ad account', accountStatus: 1, currency: 'EUR' } : null,
      permissions: { granted: ['ads_read'], missing: [] },
      usagePct: 12,
    }
  }

  async listCampaigns(): Promise<MetaCampaign[]> {
    this.calls.campaigns++
    return [
      { id: '120000000000001', name: 'Fixture campaign A', objective: 'OUTCOME_LEADS', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudgetMinor: 2000, lifetimeBudgetMinor: null, startTime: '2026-10-01T00:00:00+0000', stopTime: null },
      { id: '120000000000002', name: 'Fixture campaign B', objective: 'OUTCOME_LEADS', status: 'PAUSED', effectiveStatus: 'PAUSED', dailyBudgetMinor: null, lifetimeBudgetMinor: null, startTime: null, stopTime: null },
    ]
  }

  async listAds(): Promise<MetaAd[]> {
    this.calls.ads++
    return [
      { id: FIXTURE_AD_IDS.named, name: this.options.namedAd ?? 'CA_FIX_INV_A01_C01_H01_STATIC45_V01', status: 'ACTIVE', effectiveStatus: 'ACTIVE', adsetId: '130000000000001', adsetName: 'Fixture ad set', campaignId: '120000000000001', creativeId: '140000000000001' },
      { id: FIXTURE_AD_IDS.unnamed, name: 'summer promo final v2', status: 'PAUSED', effectiveStatus: 'ADSET_PAUSED', adsetId: '130000000000002', adsetName: 'Fixture ad set 2', campaignId: '120000000000002', creativeId: '140000000000002' },
      // Switched on, never shown to anyone: published is not delivering.
      { id: FIXTURE_AD_IDS.activeNoDelivery, name: 'Fixture ad with no delivery', status: 'ACTIVE', effectiveStatus: 'ACTIVE', adsetId: '130000000000001', adsetName: 'Fixture ad set', campaignId: '120000000000001', creativeId: '140000000000003' },
    ]
  }

  /** The named ad delivers every day of the window; the other two report nothing. Same window in, same rows out. */
  async insights(_accountId: string, query: InsightQuery): Promise<MetaInsight[]> {
    this.calls.insights++
    const rows: MetaInsight[] = []
    for (let day = query.since; day <= query.until; day = addDays(day, 1)) {
      const n = Number(day.slice(8, 10))
      rows.push({ day, adId: query.level === 'ad' ? FIXTURE_AD_IDS.named : null, campaignId: '120000000000001', spend: 10 + n / 10, impressions: 1000 + n * 10, reach: 800 + n, clicks: 20 + n, landingViews: 12, platformLeads: 1 })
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
      startTime: '2026-09-01T00:00:00+0000', stopTime: stop, snapshotUrl: `https://www.facebook.com/ads/archive/render_ad/?id=${id}`, platforms: ['facebook', 'instagram'], languages: ['bg'],
    })
    return [
      ad('900000000000001', 'Примерна клиника (fixture)', 'Усмивка без брекети. Запазете безплатна консултация.', 'Прозрачни алайнери', null),
      ad('900000000000001', 'Примерна клиника (fixture)', 'Усмивка без брекети. Запазете безплатна консултация.', 'Прозрачни алайнери', null),
      ad('900000000000002', 'Друга клиника (fixture)', 'Импланти с разсрочено плащане.', 'Зъбни импланти', '2026-10-15T00:00:00+0000'),
    ]
  }
}

// ------------------------------------------------------- Graph-shaped fetch
export interface GraphCall { url: string; authorization: string | null }

type Reply = { status: number; body: unknown; headers?: Record<string, string> }

const json = (reply: Reply): Response => new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json', ...(reply.headers ?? {}) } })

/**
 * A fetch that answers from a script. `route` is given the URL and how many
 * times that path has been asked before, and returns the reply. Every call is
 * recorded, so a test can assert what was (and was not) requested.
 */
export function graphFetch(route: (url: URL, nth: number) => Reply): { fetchImpl: typeof fetch; calls: GraphCall[] } {
  const calls: GraphCall[] = []
  const seen = new Map<string, number>()
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const nth = seen.get(url.pathname) ?? 0
    seen.set(url.pathname, nth + 1)
    calls.push({ url: url.toString(), authorization: new Headers(init?.headers).get('authorization') })
    return json(route(url, nth))
  }) as typeof fetch
  return { fetchImpl, calls }
}

/** Graph's documented error envelope. */
export const graphError = (status: number, code: number, subcode?: number, message = 'Fixture error'): Reply => ({
  status, body: { error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: 'fixture' } },
})

/** Two pages of campaigns. The "next" link carries a token in its query string, as Meta's does, to prove it is never followed as given. */
export function pagedCampaigns(url: URL): Reply {
  const after = url.searchParams.get('after')
  const row = (id: string) => ({ id, name: `Fixture campaign ${id}`, objective: 'OUTCOME_LEADS', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '2000' })
  if (!after) {
    return { status: 200, body: { data: [row('1'), row('2')], paging: { cursors: { before: 'b1', after: 'cursor-2' }, next: `${url.origin}${url.pathname}?access_token=LEAKED-IN-NEXT-LINK&after=cursor-2` } }, headers: { 'x-business-use-case-usage': JSON.stringify({ '100000000000001': [{ type: 'ads_insights', call_count: 41, total_cputime: 7, total_time: 19, estimated_time_to_regain_access: 0 }] }) } }
  }
  return { status: 200, body: { data: [row('3')], paging: { cursors: { before: 'cursor-2', after: 'cursor-3' } } } }
}

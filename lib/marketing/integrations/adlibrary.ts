import { list, log, must, type Db } from '../service'
import { META_VERSION_ENV, classifyGraphError } from './meta'
import {
  IntegrationError, array, explainError, fetchJson, isRecord, isSet, normaliseError, optionalString, record, requiredString, statusFromRun,
  type Capability, type Env, type Fact, type IntegrationDescriptor,
} from './types'

/**
 * Meta Ad Library: competitors' advertisements as Meta publishes them.
 *
 * How it is known (read 26 November 2026). Meta's Ad Library API pages
 * (facebook.com/ads/library/api, developers.facebook.com ads_archive
 * reference) could NOT be reached from the environment this was written in.
 * What is verified comes from Meta's own example code,
 * github.com/facebookresearch/Ad-Library-API-Script-Repository
 * (python/fb_ads_library_api.py and fb_ads_library_api_utils.py, read through
 * raw.githubusercontent.com): the endpoint `<version>/ads_archive`; the
 * parameters search_terms, ad_reached_countries, search_page_ids,
 * ad_active_status (default "ALL"), limit and fields; every field requested
 * below is in its list of valid fields; ad_delivery_start_time is a date
 * (YYYY-MM-DD); paging follows `paging.next`. That repository is old (it
 * defaults to v14.0) and written for political advertisements.
 *
 * NOT VERIFIED, and said so on the Integration Centre:
 *
 *   which advertisements are returned. Search excerpts of Meta's pages say that
 *   ordinary commercial (non-political) advertisements are returned only when
 *   they were delivered in the EU or the UK (and for the UK only those that ran
 *   after 1 July 2025), and that outside those, only political and issue
 *   advertisements are; a test search for the country is the only way to know;
 *
 *   access: an app, and a confirmed identity and location on the Meta account
 *   that owns it (search excerpts of Meta's pages; "up to a few weeks");
 *
 *   what is returned for commercial advertisements: no spend and no
 *   impressions (those fields exist in the field list but, per the excerpts,
 *   are populated for political and issue advertisements). How long an
 *   advertisement has run is all this shows, and that says nothing about
 *   whether it is profitable.
 *
 * This file calls the API and nothing else. It does not open the snapshot URL,
 * read its HTML or scrape the Ad Library website.
 *
 * Its own token, on purpose: the ads token belongs to client ad accounts, and
 * a research tool has no business holding it. With no Ad Library token set
 * there is no fallback to the other one.
 */

export const ADLIBRARY_TOKEN_ENV = 'MARKETING_META_ADLIBRARY_TOKEN'

export const ADLIBRARY_FIELDS = 'id,page_id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_captions,ad_delivery_start_time,ad_delivery_stop_time,ad_snapshot_url,publisher_platforms,languages'

export interface LibraryAd {
  id: string; pageId: string | null; pageName: string | null
  bodies: string[]; titles: string[]; captions: string[]
  startTime: string | null; stopTime: string | null; snapshotUrl: string | null
  platforms: string[]; languages: string[]
}

export interface LibraryQuery {
  terms: string
  /** ISO 3166-1 alpha-2. */
  country: string
  activeStatus?: 'ALL' | 'ACTIVE' | 'INACTIVE'
  pageIds?: string[]
  /** Upper bound on rows fetched across pages. */
  limit?: number
}

export interface AdLibraryProvider {
  readonly mode: 'live' | 'fixture'
  search(query: LibraryQuery): Promise<LibraryAd[]>
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && x.length > 0) : [])

export function toLibraryAd(r: Record<string, unknown>): LibraryAd {
  return {
    id: requiredString(r.id, 'library ad id'), pageId: optionalString(r.page_id), pageName: optionalString(r.page_name),
    bodies: strings(r.ad_creative_bodies), titles: strings(r.ad_creative_link_titles), captions: strings(r.ad_creative_link_captions),
    startTime: optionalString(r.ad_delivery_start_time), stopTime: optionalString(r.ad_delivery_stop_time),
    snapshotUrl: optionalString(r.ad_snapshot_url), platforms: strings(r.publisher_platforms), languages: strings(r.languages),
  }
}

export class MetaAdLibraryProvider implements AdLibraryProvider {
  readonly mode = 'live' as const
  constructor(private readonly options: { token: string; version: string; base: string; fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> }) {}

  async search(query: LibraryQuery): Promise<LibraryAd[]> {
    const country = query.country.trim().toUpperCase()
    if (!/^[A-Z]{2}$/.test(country)) throw new IntegrationError('unknown', 'Give the country as a two-letter code, for example BG.')
    const terms = query.terms.trim()
    if (!terms && !query.pageIds?.length) throw new IntegrationError('unknown', 'Give search terms or a page id.')
    const max = Math.max(1, Math.min(query.limit ?? 100, 500))
    // As Meta's example code sends them: the country code as given, ALL by default, the field list comma-separated.
    const params: Record<string, string> = {
      ad_reached_countries: country, ad_active_status: query.activeStatus ?? 'ALL', fields: ADLIBRARY_FIELDS, limit: String(Math.min(max, 100)),
    }
    if (terms) params.search_terms = terms
    if (query.pageIds?.length) params.search_page_ids = query.pageIds.filter((id) => /^\d+$/.test(id)).join(',')

    const first = new URL(`${this.options.base}/${this.options.version}/ads_archive`)
    for (const [key, value] of Object.entries(params)) first.searchParams.set(key, value)
    const out: LibraryAd[] = []
    let url: URL | null = first
    const seen = new Set<string>()
    // Ten pages at most: a research import is a sample, not a crawl.
    for (let page = 0; url && page < 10 && out.length < max; page++) {
      const { json } = await fetchJson(url.toString(), {
        headers: { Authorization: `Bearer ${this.options.token}`, Accept: 'application/json' },
        fetchImpl: this.options.fetchImpl, sleep: this.options.sleep, timeoutMs: 30_000, retries: 2, secrets: [this.options.token],
        classify: (status, body) => classifyGraphError(status, body, [this.options.token]),
      })
      const body = record(json, 'the response')
      for (const row of array(body.data, 'ads_archive data')) out.push(toLibraryAd(record(row, 'library ad')))
      url = nextPage(body, first, seen)
    }
    return out.slice(0, max)
  }
}

/**
 * The next page, from `paging.next`, which is how Meta's example code pages
 * the Ad Library. That link carries the access token in its query string, so
 * it is not requested as given: it must point at the same endpoint, the token
 * is removed, and the request goes out with the token in the header again.
 */
export function nextPage(body: Record<string, unknown>, first: URL, seen: Set<string>): URL | null {
  const paging = isRecord(body.paging) ? body.paging : null
  const next = optionalString(paging?.next)
  if (!next) return null
  let url: URL
  try {
    url = new URL(next)
  } catch {
    return null
  }
  if (url.pathname !== first.pathname) return null
  url.searchParams.delete('access_token')
  // Rebuilt on our own base: a paging link cannot send the request somewhere else.
  const rebuilt = new URL(first.toString())
  rebuilt.search = url.search
  const key = rebuilt.search
  if (seen.has(key)) return null
  seen.add(key)
  return rebuilt
}

export function adLibraryFromEnv(env: Env = process.env): { provider: MetaAdLibraryProvider; token: string } | { provider: null; reason: string } {
  if (!isSet(env, ADLIBRARY_TOKEN_ENV)) return { provider: null, reason: `Not set: ${ADLIBRARY_TOKEN_ENV}. The ads token is deliberately not used in its place.` }
  if (!isSet(env, META_VERSION_ENV)) return { provider: null, reason: `API version not configured: set ${META_VERSION_ENV}. No request is made without it.` }
  const version = env[META_VERSION_ENV]!.trim()
  if (!/^v\d{1,3}\.\d{1,2}$/.test(version)) return { provider: null, reason: `${META_VERSION_ENV} must look like "v<major>.<minor>".` }
  const standIn = env.NODE_ENV !== 'production' && isSet(env, 'META_GRAPH_BASE') ? env.META_GRAPH_BASE!.trim().replace(/\/$/, '') : null
  const token = env[ADLIBRARY_TOKEN_ENV]!.trim()
  return { provider: new MetaAdLibraryProvider({ token, version, base: standIn ?? 'https://graph.facebook.com' }), token }
}

const day = (iso: string | null): string | null => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString().slice(0, 10) : null)

/** One library advertisement as a research row. Pure, so the mapping can be tested without a database. */
export function researchRowFor(ad: LibraryAd, input: { country: string; treatmentId: string | null }, now: string): Record<string, unknown> {
  const stopped = day(ad.stopTime)
  return {
    kind: 'competitor_ad', source: 'sync', platform: 'meta', external_ad_id: ad.id,
    advertiser: ad.pageName, country: input.country.toUpperCase(), treatment_id: input.treatmentId,
    copy: ad.bodies[0] ?? null, headline: ad.titles[0] ?? null,
    first_seen: day(ad.startTime), last_seen: stopped ?? now.slice(0, 10),
    // Only a stop date in the past is a fact. Without one the library did not say, and "still running" is not assumed.
    active: stopped ? stopped >= now.slice(0, 10) : null,
    source_url: ad.snapshotUrl,
    format: ad.platforms.length ? ad.platforms.join(', ').slice(0, 120) : null,
    status: 'unreviewed',
  }
}

export interface LibraryImport {
  runId: string; status: 'ok' | 'failed'; mode: 'live' | 'fixture'
  found: number; added: number; duplicates: number; error: string | null
}

/**
 * Save what a search returns as unreviewed research. An advertisement already
 * on file (same platform, same library id) is skipped, so searching twice adds
 * nothing twice and never overwrites what a person wrote about it since.
 */
export async function importAdLibrary(
  db: Db,
  provider: AdLibraryProvider,
  input: { terms: string; country: string; treatmentId: string | null; startedBy?: string | null; secrets?: string[]; now?: string },
): Promise<LibraryImport> {
  const now = input.now ?? new Date().toISOString()
  const run = (await must(db.from('mkt_sync_runs').insert({
    provider: 'meta_ad_library', kind: 'import', mode: provider.mode, status: 'running', started_by: input.startedBy ?? null,
    // The search is the agency's own words about a market; no person is in it.
    stats: { country: input.country.toUpperCase(), terms_length: input.terms.trim().length },
  }).select().single(), 'sync run')) as { id: string }

  try {
    const ads = await provider.search({ terms: input.terms, country: input.country })
    // Twice in one answer is still once.
    const unique = [...new Map(ads.map((a) => [a.id, a])).values()]
    const known = unique.length
      ? new Set((await list<{ external_ad_id: string | null; platform: string | null }>(db.from('mkt_research').select('external_ad_id, platform').in('external_ad_id', unique.map((a) => a.id)), 'research')).filter((r) => r.platform === 'meta').map((r) => r.external_ad_id))
      : new Set<string | null>()
    let added = 0
    let duplicates = 0
    for (const ad of unique) {
      if (known.has(ad.id)) { duplicates++; continue }
      const { error } = await db.from('mkt_research').insert(researchRowFor(ad, input, now))
      // Someone else's import landed between the check and the insert: the unique index is the real guard.
      if (error?.code === '23505') { duplicates++; continue }
      if (error) throw new Error(`research row: ${error.message}`)
      added++
    }
    const stats = { country: input.country.toUpperCase(), terms_length: input.terms.trim().length, found: unique.length, added, duplicates }
    await must(db.from('mkt_sync_runs').update({ status: 'ok', stats, finished_at: new Date().toISOString() }).eq('id', run.id).select(), 'sync run')
    await log(db, 'research.library_imported', { type: 'sync_run', id: run.id }, { ...stats, mode: provider.mode }, 'sync')
    return { runId: run.id, status: 'ok', mode: provider.mode, found: unique.length, added, duplicates, error: null }
  } catch (err) {
    const normal = normaliseError(err, input.secrets)
    await db.from('mkt_sync_runs').update({ status: 'failed', error: explainError(normal), stats: { error_kind: normal.kind }, finished_at: new Date().toISOString() }).eq('id', run.id)
    return { runId: run.id, status: 'failed', mode: provider.mode, found: 0, added: 0, duplicates: 0, error: explainError(normal) }
  }
}

const EXAMPLE_REPO = 'Meta\'s facebookresearch/Ad-Library-API-Script-Repository, python/fb_ads_library_api.py and fb_ads_library_api_utils.py (raw.githubusercontent.com), read 2026-11-26'
const UNREACHABLE = 'NOT VERIFIED - could not reach facebook.com/ads/library/api or developers.facebook.com from this environment (2026-11-26)'

export const ADLIBRARY_FACTS: Fact[] = [
  { statement: 'Endpoint <version>/ads_archive on graph.facebook.com; parameters search_terms, ad_reached_countries, search_page_ids, ad_active_status (ALL by default), limit, fields.', state: 'verified_docs', source: EXAMPLE_REPO },
  { statement: 'Every field this adapter requests (page_name, ad_creative_bodies, ad_creative_link_titles, ad_creative_link_captions, ad_delivery_start_time/stop_time, ad_snapshot_url, publisher_platforms, languages) is a valid ads_archive field; delivery times are dates.', state: 'verified_docs', source: EXAMPLE_REPO },
  { statement: 'Paging follows paging.next.', state: 'verified_docs', source: EXAMPLE_REPO },
  { statement: 'Commercial (non-political) advertisements are returned only for delivery in the EU and the UK (UK: those that ran after 1 July 2025); elsewhere only political and issue advertisements.', state: 'awaiting_permission', source: `${UNREACHABLE}; seen only in search excerpts. A test search per country settles it` },
  { statement: 'Access needs a Meta app and a confirmed identity and location on the owning account.', state: 'awaiting_permission', source: `${UNREACHABLE}; seen only in search excerpts` },
  { statement: 'Spend, impressions and reach are not returned for commercial advertisements.', state: 'awaiting_credentials', source: `${UNREACHABLE}; search excerpts say reach and targeting fields are populated for EU/UK and spend for political advertisements` },
  { statement: 'ad_type values (ALL default; POLITICAL_AND_ISSUE_ADS and others).', state: 'awaiting_credentials', source: `${UNREACHABLE}; seen only in a search excerpt of the ads_archive reference. Not sent: the default is used` },
  { statement: 'Downloading the image or video, or reading the snapshot page.', state: 'unsupported', source: 'Not built, by design: no scraping, no fetching snapshot pages.' },
  { statement: 'Import with de-duplication into mkt_research; paging and token handling.', state: 'fixtures_only', source: 'tests/marketing-integrations.test.mts' },
]

const UNVERIFIED = 'The endpoint, parameters and fields are verified only against Meta\'s official example code; which countries return commercial advertisements, and the access requirements, could not be read from Meta\'s pages. Never run with a real token.'

export const adLibraryDescriptor: IntegrationDescriptor = {
  id: 'meta_ad_library',
  name: 'Meta Ad Library',
  purpose: 'Imports competitors\' advertisements (advertiser, copy, headline, when it ran, a link to Meta\'s snapshot) into Competitor intelligence as unreviewed research. It returns no spend or performance for commercial advertisements, and how long an ad has run says nothing about whether it works.',
  requiredEnv: [ADLIBRARY_TOKEN_ENV, META_VERSION_ENV],
  requiredPermissions: ['A Meta app with Ad Library API access, and a confirmed identity and location on the Meta account that owns it (NOT VERIFIED against Meta\'s pages)'],
  setup: [
    'On the Meta account that will own the app, confirm your identity and location with Meta. Meta says this can take up to a few weeks (search excerpt; check the Ad Library API page).',
    'Create or choose a Meta app and accept the Ad Library API terms on the Ad Library API page.',
    `Generate a user access token for that app and set it as ${ADLIBRARY_TOKEN_ENV} in the deployment environment. Note its expiry date; an expired token shows here as an authentication error.`,
    `Set ${META_VERSION_ENV} (shared with the Marketing API adapter).`,
    'Redeploy and use "Test connection" with the country you need. Whether commercial advertisements are returned for that country is found out only this way.',
  ],
  links: [
    { label: 'Ad Library API', url: 'https://www.facebook.com/ads/library/api' },
    { label: 'ads_archive reference', url: 'https://developers.facebook.com/docs/graph-api/reference/ads_archive/' },
    { label: 'Meta\'s example code (source read for this adapter)', url: 'https://github.com/facebookresearch/Ad-Library-API-Script-Repository' },
  ],
  docsNote: 'The Meta pages linked here could not be opened from the environment the adapter was written in. What is available and what is not is listed under "What is known".',
  unverifiedNote: UNVERIFIED,
  facts: ADLIBRARY_FACTS,
  capabilities(env: Env): Capability[] {
    const ready = adLibraryFromEnv(env)
    const reason = ready.provider ? undefined : ready.reason
    return [
      { key: 'search', label: 'Search advertisements by words and country', available: Boolean(ready.provider), reason },
      { key: 'import', label: 'Save results as unreviewed research, without duplicates', available: Boolean(ready.provider), reason },
      { key: 'coverage', label: 'Commercial advertisements for any country', available: false, reason: 'Not available from Meta: commercial advertisements are reported to be returned for the EU and the UK only (not verified). Bulgaria is in the EU; test it.' },
      { key: 'performance', label: 'Spend, impressions or results of a competitor\'s advertisement', available: false, reason: 'Not returned for commercial advertisements (not verified), and not imported.' },
      { key: 'creative', label: 'Download the image or video', available: false, reason: 'Not built. The snapshot URL is stored as a link; nothing is scraped or fetched from it.' },
    ]
  },
  status: (env, lastLiveRun) => {
    const ready = adLibraryFromEnv(env)
    if (!ready.provider) return { status: 'not_configured', detail: ready.reason }
    return statusFromRun(env, [ADLIBRARY_TOKEN_ENV, META_VERSION_ENV], lastLiveRun)
  },
}

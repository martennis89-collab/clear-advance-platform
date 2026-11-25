import { list, log, must, type Db } from '../service'
import { META_VERSION_ENV, classifyGraphError } from './meta'
import {
  IntegrationError, array, fetchJson, isRecord, isSet, normaliseError, optionalString, record, requiredString, statusFromRun,
  type Capability, type Env, type IntegrationDescriptor,
} from './types'

/**
 * Meta Ad Library: competitors' advertisements as Meta publishes them.
 *
 * UNVERIFIED AGAINST THE LIVE API, and limited in ways that matter:
 *
 *   coverage of ordinary commercial (non-political) advertisements is limited
 *   to certain regions - the EU and the UK at the time of writing - and whether
 *   a given country is served has to be found out with the token;
 *
 *   access requires identity confirmation and an app on Meta's side, and may
 *   require app review;
 *
 *   for commercial advertisements it returns no spend, no impressions and no
 *   results. How long an advertisement has run is all it shows, and that says
 *   nothing about whether it is profitable.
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
  dateMin?: string | null
  dateMax?: string | null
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
    const params: Record<string, string> = {
      ad_reached_countries: JSON.stringify([country]), ad_active_status: query.activeStatus ?? 'ALL', fields: ADLIBRARY_FIELDS, limit: String(Math.min(max, 100)),
    }
    if (terms) params.search_terms = terms
    if (query.pageIds?.length) params.search_page_ids = query.pageIds.filter((id) => /^\d+$/.test(id)).join(',')
    if (query.dateMin) params.ad_delivery_date_min = query.dateMin
    if (query.dateMax) params.ad_delivery_date_max = query.dateMax

    const out: LibraryAd[] = []
    let after: string | null = null
    // Ten pages at most: a research import is a sample, not a crawl.
    for (let page = 0; page < 10 && out.length < max; page++) {
      const url = new URL(`${this.options.base}/${this.options.version}/ads_archive`)
      for (const [key, value] of Object.entries(after ? { ...params, after } : params)) url.searchParams.set(key, value)
      const { json } = await fetchJson(url.toString(), {
        headers: { Authorization: `Bearer ${this.options.token}`, Accept: 'application/json' },
        fetchImpl: this.options.fetchImpl, sleep: this.options.sleep, timeoutMs: 30_000, retries: 2, secrets: [this.options.token],
        classify: (status, body) => classifyGraphError(status, body, [this.options.token]),
      })
      const body = record(json, 'the response')
      for (const row of array(body.data, 'ads_archive data')) out.push(toLibraryAd(record(row, 'library ad')))
      const paging = isRecord(body.paging) ? body.paging : null
      const cursor: string | null = isRecord(paging?.cursors) ? optionalString(paging.cursors.after) : null
      // As in the ads adapter: the ready-made "next" link carries the token, so only the cursor is used.
      if (!optionalString(paging?.next) || !cursor || cursor === after) break
      after = cursor
    }
    return out.slice(0, max)
  }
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
    await db.from('mkt_sync_runs').update({ status: 'failed', error: normal.message, stats: { error_kind: normal.kind }, finished_at: new Date().toISOString() }).eq('id', run.id)
    return { runId: run.id, status: 'failed', mode: provider.mode, found: 0, added: 0, duplicates: 0, error: normal.message }
  }
}

const UNVERIFIED = 'Unverified against the live API: the endpoint, parameters and fields were written from knowledge of the Ad Library API and have not been run with a real token.'

export const adLibraryDescriptor: IntegrationDescriptor = {
  id: 'meta_ad_library',
  name: 'Meta Ad Library',
  purpose: 'Imports competitors\' advertisements (advertiser, copy, headline, when it ran, a link to Meta\'s snapshot) into Competitor intelligence as unreviewed research.',
  requiredEnv: [ADLIBRARY_TOKEN_ENV, META_VERSION_ENV],
  requiredPermissions: ['An app with Ad Library API access, and a confirmed identity on the Meta account that owns it (Meta\'s requirement; verify the current process in Meta\'s documentation)'],
  setup: [
    'Confirm your identity and location with Meta for the account that will own the app (facebook.com/ID). Verify the current requirement in Meta\'s documentation.',
    'Create or choose a Meta app and accept the Ad Library API terms. App review may be required for some access; check Meta\'s Ad Library API page.',
    `Generate a user access token for that app and set it as ${ADLIBRARY_TOKEN_ENV} in the deployment environment. Tokens of this kind usually expire; note the date.`,
    `Set ${META_VERSION_ENV} (shared with the Marketing API adapter).`,
    'Redeploy and use "Test connection" with the country you need. Whether commercial advertisements are returned for that country can only be found out this way.',
  ],
  docsNote: 'Meta Ad Library API reference (ads_archive). Known limits: commercial (non-political) advertisements are covered for certain regions only (EU and UK at the time of writing); no spend, impressions or performance is returned for them.',
  unverifiedNote: UNVERIFIED,
  capabilities(env: Env): Capability[] {
    const ready = adLibraryFromEnv(env)
    const reason = ready.provider ? undefined : ready.reason
    return [
      { key: 'search', label: 'Search advertisements by words and country', available: Boolean(ready.provider), reason },
      { key: 'import', label: 'Save results as unreviewed research, without duplicates', available: Boolean(ready.provider), reason },
      { key: 'coverage', label: 'Commercial advertisements for any country', available: false, reason: 'Meta limits coverage of non-political advertisements to certain regions (EU and UK at the time of writing). Test the country you need.' },
      { key: 'performance', label: 'Spend, impressions or results of a competitor\'s advertisement', available: false, reason: 'Meta does not publish these for commercial advertisements.' },
      { key: 'creative', label: 'Download the image or video', available: false, reason: 'Not implemented. The snapshot URL is stored as a link; nothing is scraped or fetched from it.' },
    ]
  },
  status: (env, lastLiveRun) => {
    const ready = adLibraryFromEnv(env)
    if (!ready.provider) return { status: 'not_configured', detail: ready.reason }
    return statusFromRun(env, [ADLIBRARY_TOKEN_ENV, META_VERSION_ENV], lastLiveRun)
  },
}

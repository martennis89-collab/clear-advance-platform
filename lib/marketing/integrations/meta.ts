import {
  IntegrationError, array, fetchJson, isRecord, isSet, optionalNumber, optionalString, record, redact, requiredString, statusFromRun,
  type Capability, type Env, type IntegrationDescriptor,
} from './types'

/**
 * A READ-ONLY adapter for Meta's Marketing API.
 *
 * It lists campaigns and ads and reads daily insights. It creates nothing,
 * changes no budget and pauses nothing: there is no method here that sends a
 * POST, and the only HTTP verb this file uses is GET.
 *
 * UNVERIFIED AGAINST THE LIVE API. Every endpoint, field name, permission name
 * and error code below was written from the engineer's knowledge of the
 * Marketing API, without a token to try it with. Before the first live use,
 * each must be checked against Meta's current documentation for the version
 * the operator configures. The descriptor repeats this where an operator sees
 * it, and the tests run against fixtures shaped like the documented answers,
 * which proves the adapter's logic and nothing about Meta.
 *
 * The API version has no default in code on purpose. A pinned default ages
 * silently until the day Meta retires it; an unset variable is a visible
 * "not configured" instead.
 */

export const META_TOKEN_ENV = 'MARKETING_META_ACCESS_TOKEN'
export const META_VERSION_ENV = 'MARKETING_META_API_VERSION'

export const CAMPAIGN_FIELDS = 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,start_time,stop_time'
export const AD_FIELDS = 'id,name,status,effective_status,adset_id,campaign_id,adset{name},creative{id}'
export const INSIGHT_FIELDS = 'spend,impressions,reach,clicks,inline_link_clicks,actions,date_start,date_stop,ad_id,campaign_id'

/** What the adapter needs to read. Anything else the token holds is not used. */
export const NEEDED_PERMISSIONS = ['ads_read']

export type PublicationStatus = 'not_published' | 'published' | 'paused' | 'archived' | 'unknown'

/**
 * Meta's effective_status in our words. This says whether the ad is switched
 * on, and NOTHING about whether anyone has seen it: an ACTIVE ad can sit with
 * no impressions for days. Delivery is read from insights and from nowhere
 * else.
 */
export function publicationStatusFor(effectiveStatus: string | null | undefined): PublicationStatus {
  switch ((effectiveStatus ?? '').toUpperCase()) {
    case 'ACTIVE': return 'published'
    case 'PAUSED':
    case 'CAMPAIGN_PAUSED':
    case 'ADSET_PAUSED': return 'paused'
    case 'ARCHIVED':
    case 'DELETED': return 'archived'
    default: return 'unknown'
  }
}

export interface MetaCampaign {
  id: string; name: string; objective: string | null; status: string | null; effectiveStatus: string | null
  /** In the account currency's minor units, as Meta reports budgets. Null when the budget sits on the ad sets. */
  dailyBudgetMinor: number | null; lifetimeBudgetMinor: number | null
  startTime: string | null; stopTime: string | null
}

export interface MetaAd {
  id: string; name: string; status: string | null; effectiveStatus: string | null
  adsetId: string | null; adsetName: string | null; campaignId: string | null; creativeId: string | null
}

export interface MetaInsight {
  day: string; adId: string | null; campaignId: string | null
  spend: number; impressions: number; reach: number | null
  /** Link clicks where Meta reports them, otherwise all clicks. */
  clicks: number
  landingViews: number | null
  /** Meta's own count of "lead" actions. A platform lead is not an enquiry in the CRM. */
  platformLeads: number | null
}

export interface VerifyResult {
  user: { id: string; name: string | null }
  account: { id: string; name: string | null; accountStatus: number | null; currency: string | null } | null
  permissions: { granted: string[]; missing: string[] }
  usagePct: number | null
}

export interface InsightQuery { since: string; until: string; level: 'ad' | 'campaign' }

export interface AdsProvider {
  /** 'fixture' for a test double. Carried into mkt_sync_runs so a fixture run is never read as live. */
  readonly mode: 'live' | 'fixture'
  verify(accountId?: string | null): Promise<VerifyResult>
  listCampaigns(accountId: string): Promise<MetaCampaign[]>
  listAds(accountId: string): Promise<MetaAd[]>
  insights(accountId: string, query: InsightQuery): Promise<MetaInsight[]>
  /** Highest usage percentage Meta reported on any answer so far, or null if it reported none. */
  usagePct(): number | null
}

// ------------------------------------------------------------ configuration
export interface MetaConfig { token: string; version: string; base: string }

/**
 * Read the configuration, or say exactly what is missing. The stand-in base
 * URL is honoured outside production only, as lib/delivery/meta.ts does, so a
 * left-over variable cannot divert a live read.
 */
export function metaConfig(env: Env = process.env): { ok: true; config: MetaConfig } | { ok: false; missing: string[]; reason: string } {
  const missing = [META_TOKEN_ENV, META_VERSION_ENV].filter((name) => !isSet(env, name))
  if (missing.includes(META_VERSION_ENV)) {
    return { ok: false, missing, reason: `API version not configured: set ${META_VERSION_ENV} to the current Marketing API version (for example "v00.0" in Meta's notation). No request is made without it.` }
  }
  if (missing.length) return { ok: false, missing, reason: `Not set: ${missing.join(', ')}.` }
  const version = env[META_VERSION_ENV]!.trim()
  if (!/^v\d{1,3}\.\d{1,2}$/.test(version)) {
    return { ok: false, missing: [], reason: `${META_VERSION_ENV} must look like "v<major>.<minor>". No request is made until it does.` }
  }
  const standIn = env.NODE_ENV !== 'production' && isSet(env, 'META_GRAPH_BASE') ? env.META_GRAPH_BASE!.trim().replace(/\/$/, '') : null
  return { ok: true, config: { token: env[META_TOKEN_ENV]!.trim(), version, base: standIn ?? 'https://graph.facebook.com' } }
}

/** 'act_123' from '123' or 'act_123'. Anything else is refused, because it becomes part of a URL path. */
export function normaliseAccountId(raw: string): string {
  const digits = /^(?:act_)?(\d{5,20})$/.exec(raw.trim())?.[1]
  if (!digits) throw new IntegrationError('unknown', 'The Meta ad account id must be digits, optionally prefixed with "act_".')
  return `act_${digits}`
}

// ------------------------------------------------------------------- errors
/**
 * Graph error codes, as documented at the time of writing (verify):
 *   190            access token invalid; subcode 463 expired, 460/467 invalidated
 *   4, 17, 32, 613 application, user, page and custom rate limits
 *   80000-80014    business-use-case rate limits (80004 is ads management)
 *   10, 200-299    permission denied or not granted
 *   1, 2           temporary failure on Meta's side
 *   100 / sub 33   object does not exist or is not visible to this token
 */
export function classifyGraphError(status: number, body: unknown, secrets: string[] = []): IntegrationError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null
  const code = optionalNumber(error?.code)
  const subcode = optionalNumber(error?.error_subcode)
  // Meta's own sentence helps an operator, but it is Meta's text: bounded, and with any credential removed.
  const said = optionalString(error?.message)
  const detail = said ? ` Meta said: "${redact(said, secrets).slice(0, 200)}"` : ''
  const tag = ` (HTTP ${status}${code !== null ? `, code ${code}` : ''}${subcode !== null ? `, subcode ${subcode}` : ''})`
  const options = { httpStatus: status, code, subcode }

  if (code === 190 || status === 401) {
    if (subcode === 463) return new IntegrationError('auth', `Token expired. Generate a new system-user token and replace ${META_TOKEN_ENV}.${tag}`, options)
    if (subcode === 460 || subcode === 467) return new IntegrationError('auth', `Token invalidated (password change, log-out or revoked). Replace ${META_TOKEN_ENV}.${tag}`, options)
    return new IntegrationError('auth', `Meta rejected the access token.${detail}${tag}`, options)
  }
  if (status === 429 || code === 4 || code === 17 || code === 32 || code === 613 || (code !== null && code >= 80000 && code <= 80014)) {
    return new IntegrationError('rate_limit', `Meta is rate limiting this app or ad account.${tag}`, { ...options, retryable: true })
  }
  if (code === 10 || (code !== null && code >= 200 && code <= 299)) {
    return new IntegrationError('permission', `The token lacks a permission this call needs.${detail}${tag}`, options)
  }
  if (status === 404 || (code === 100 && subcode === 33)) {
    return new IntegrationError('not_found', `Meta does not know that object, or this token cannot see it.${tag}`, options)
  }
  if (code === 1 || code === 2 || status >= 500) {
    return new IntegrationError('unknown', `Meta reported a temporary failure.${tag}`, { ...options, retryable: true })
  }
  return new IntegrationError('unknown', `Meta refused the request.${detail}${tag}`, options)
}

/**
 * The highest "percent of limit used" in Meta's usage headers, or null when
 * none is present. Header names and shapes from memory (verify):
 *   x-business-use-case-usage  {"<id>": [{"call_count": 28, "total_cputime": 5, "total_time": 25, ...}]}
 *   x-app-usage                {"call_count": 4, "total_cputime": 1, "total_time": 2}
 *   x-ad-account-usage         {"acc_id_util_pct": 9.67}
 */
export function usageFromHeaders(headers: Headers): number | null {
  const values: number[] = []
  const collect = (value: unknown) => {
    if (!isRecord(value)) return
    for (const key of ['call_count', 'total_cputime', 'total_time', 'acc_id_util_pct']) {
      const n = optionalNumber(value[key])
      if (n !== null) values.push(n)
    }
  }
  for (const name of ['x-business-use-case-usage', 'x-app-usage', 'x-ad-account-usage']) {
    const raw = headers.get(name)
    if (!raw) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    collect(parsed)
    if (isRecord(parsed)) for (const entry of Object.values(parsed)) if (Array.isArray(entry)) entry.forEach(collect)
  }
  return values.length ? Math.max(...values) : null
}

// ------------------------------------------------------------------ adapter
/** A ceiling on pages per listing, so a paging loop that never ends cannot run for ever. */
const MAX_PAGES = 200

export interface MetaProviderOptions extends MetaConfig {
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  retries?: number
  backoffMs?: number
}

export class MetaAdsProvider implements AdsProvider {
  readonly mode = 'live' as const
  private highestUsage: number | null = null

  constructor(private readonly options: MetaProviderOptions) {}

  usagePct(): number | null {
    return this.highestUsage
  }

  private async get(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    const url = new URL(`${this.options.base}/${this.options.version}/${path.replace(/^\//, '')}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    const { json } = await fetchJson(url.toString(), {
      // In a header, not the query string, so the token is in no URL that could be logged.
      headers: { Authorization: `Bearer ${this.options.token}`, Accept: 'application/json' },
      fetchImpl: this.options.fetchImpl, sleep: this.options.sleep,
      timeoutMs: this.options.timeoutMs ?? 30_000, retries: this.options.retries ?? 3, backoffMs: this.options.backoffMs ?? 2000,
      secrets: [this.options.token],
      classify: (status, body) => classifyGraphError(status, body, [this.options.token]),
      onResponse: (headers) => {
        const usage = usageFromHeaders(headers)
        if (usage !== null) this.highestUsage = Math.max(this.highestUsage ?? 0, usage)
      },
    })
    return record(json, 'the response')
  }

  /**
   * Every page of a listing. Meta hands back a ready-made `paging.next` URL,
   * but that URL carries the access token in its query string, so it is never
   * requested as given: only the cursor is taken from it and the next request
   * is built here, with the token back in the header.
   */
  private async all(path: string, params: Record<string, string>): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const body: Record<string, unknown> = await this.get(path, after ? { ...params, after } : params)
      for (const row of array(body.data, `${path} data`)) rows.push(record(row, `${path} row`))
      const paging = isRecord(body.paging) ? body.paging : null
      const next = optionalString(paging?.next)
      if (!next) return rows
      const cursor: string | null = (isRecord(paging?.cursors) ? optionalString(paging.cursors.after) : null) ?? afterFrom(next)
      // A "next" with no cursor, or the same cursor again, would repeat the page for ever.
      if (!cursor || cursor === after) throw new IntegrationError('invalid_response', `Meta's paging for ${path} could not be followed.`)
      after = cursor
    }
    throw new IntegrationError('invalid_response', `${path} has more than ${MAX_PAGES} pages; refusing to continue.`)
  }

  async verify(accountId?: string | null): Promise<VerifyResult> {
    const me = await this.get('me', { fields: 'id,name' })
    const perms = await this.get('me/permissions', {})
    const granted = array(perms.data, 'permissions')
      .map((p) => record(p, 'permission'))
      .filter((p) => p.status === 'granted')
      .map((p) => requiredString(p.permission, 'permission name'))
    let account: VerifyResult['account'] = null
    if (accountId) {
      const id = normaliseAccountId(accountId)
      const a = await this.get(id, { fields: 'id,name,account_status,currency' })
      account = { id: requiredString(a.id, 'account id'), name: optionalString(a.name), accountStatus: optionalNumber(a.account_status), currency: optionalString(a.currency) }
    }
    return {
      user: { id: requiredString(me.id, 'user id'), name: optionalString(me.name) },
      account,
      permissions: { granted: granted.sort(), missing: NEEDED_PERMISSIONS.filter((p) => !granted.includes(p)) },
      usagePct: this.highestUsage,
    }
  }

  async listCampaigns(accountId: string): Promise<MetaCampaign[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/campaigns`, { fields: CAMPAIGN_FIELDS, limit: '100' })
    return rows.map((r) => ({
      id: requiredString(r.id, 'campaign id'), name: optionalString(r.name) ?? `Campaign ${String(r.id)}`,
      objective: optionalString(r.objective), status: optionalString(r.status), effectiveStatus: optionalString(r.effective_status),
      dailyBudgetMinor: optionalNumber(r.daily_budget), lifetimeBudgetMinor: optionalNumber(r.lifetime_budget),
      startTime: optionalString(r.start_time), stopTime: optionalString(r.stop_time),
    }))
  }

  async listAds(accountId: string): Promise<MetaAd[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/ads`, { fields: AD_FIELDS, limit: '100' })
    return rows.map((r) => ({
      id: requiredString(r.id, 'ad id'), name: optionalString(r.name) ?? `Ad ${String(r.id)}`,
      status: optionalString(r.status), effectiveStatus: optionalString(r.effective_status),
      adsetId: optionalString(r.adset_id), adsetName: isRecord(r.adset) ? optionalString(r.adset.name) : null,
      campaignId: optionalString(r.campaign_id), creativeId: isRecord(r.creative) ? optionalString(r.creative.id) : null,
    }))
  }

  async insights(accountId: string, query: InsightQuery): Promise<MetaInsight[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/insights`, {
      fields: INSIGHT_FIELDS, level: query.level, time_increment: '1', limit: '500',
      time_range: JSON.stringify({ since: query.since, until: query.until }),
    })
    return rows.map(toInsight)
  }
}

function afterFrom(next: string): string | null {
  try {
    return new URL(next).searchParams.get('after')
  } catch {
    return null
  }
}

/** One day of one ad (or campaign). The action type names are Meta's, from memory (verify). */
export function toInsight(r: Record<string, unknown>): MetaInsight {
  const actions = Array.isArray(r.actions) ? r.actions.filter(isRecord) : []
  const action = (type: string): number | null => {
    const hit = actions.find((a) => a.action_type === type)
    return hit ? optionalNumber(hit.value) : null
  }
  const day = requiredString(r.date_start, 'insight date_start')
  return {
    day, adId: optionalString(r.ad_id), campaignId: optionalString(r.campaign_id),
    spend: optionalNumber(r.spend) ?? 0, impressions: Math.round(optionalNumber(r.impressions) ?? 0),
    reach: optionalNumber(r.reach),
    clicks: Math.round(optionalNumber(r.inline_link_clicks) ?? optionalNumber(r.clicks) ?? 0),
    landingViews: action('landing_page_view'), platformLeads: action('lead'),
  }
}

/** The live adapter, or null with the reason when the environment does not have what it needs. */
export function metaFromEnv(env: Env = process.env): { provider: MetaAdsProvider; token: string } | { provider: null; reason: string } {
  const config = metaConfig(env)
  if (!config.ok) return { provider: null, reason: config.reason }
  return { provider: new MetaAdsProvider(config.config), token: config.config.token }
}

// --------------------------------------------------------------- descriptor
const UNVERIFIED = 'Unverified against the live API: endpoints, field names, permission names and error codes were written from knowledge of the Marketing API and have not been run with a real token. Check each against Meta\'s current documentation before the first live sync.'

export const metaDescriptor: IntegrationDescriptor = {
  id: 'meta',
  name: 'Meta Marketing API',
  purpose: 'Reads campaigns, ads and daily delivery figures (spend, impressions, clicks) from a client\'s Meta ad account into the Marketing OS. Read only.',
  requiredEnv: [META_TOKEN_ENV, META_VERSION_ENV],
  optionalEnv: ['META_GRAPH_BASE'],
  requiredPermissions: ['ads_read (on a system-user token with access to each client\'s ad account)'],
  setup: [
    'In Meta Business Settings, create a system user for ClearAdvance (Users > System users). Verify the current steps in Meta\'s documentation.',
    'Give that system user access to each client ad account with the lowest role that can view performance.',
    'Generate a token for the system user with the ads_read permission only. Do not grant ads_management: this module never writes to Meta.',
    `In the deployment environment (Vercel > Project > Settings > Environment Variables), set ${META_TOKEN_ENV} to the token. It is never stored in the database or shown here.`,
    `Set ${META_VERSION_ENV} to the current Marketing API version, in Meta's "v<major>.<minor>" notation. Look it up in Meta's changelog; there is deliberately no default, and it must be raised when Meta retires a version.`,
    'Redeploy, then use "Test connection" below. Only a successful live test makes this integration read as connected.',
    'On each client\'s profile, enter the Meta ad account id. "Sync now" appears here for every client that has one.',
  ],
  docsNote: 'Meta Marketing API: Insights, Ad Account, Campaign and Ad reference pages; "Rate limiting" and "Error codes"; Business Settings > System users.',
  unverifiedNote: UNVERIFIED,
  capabilities(env: Env): Capability[] {
    const config = metaConfig(env)
    const reason = config.ok ? undefined : config.reason
    const read = (key: string, label: string): Capability => ({ key, label, available: config.ok, reason })
    const never = (key: string, label: string): Capability => ({ key, label, available: false, reason: 'Not implemented. This module does not write to Meta.' })
    return [
      read('verify', 'Verify the token, its permissions and an ad account'),
      read('campaigns', 'Read campaigns'),
      read('ads', 'Read ads and their on/off status'),
      read('insights', 'Read daily spend, impressions, reach and clicks per ad'),
      read('history', 'Import history (a wider window, fetched 30 days at a time)'),
      never('create', 'Create campaigns, ad sets or ads'),
      never('budget', 'Change budgets or bids'),
      never('pause', 'Pause or resume anything'),
      { key: 'conversions', label: 'Send patient outcomes to Meta', available: false, reason: 'Not part of the Marketing OS. Nothing about a patient leaves through this module.' },
    ]
  },
  status: (env, lastLiveRun) => {
    const config = metaConfig(env)
    if (!config.ok) return { status: 'not_configured', detail: config.reason }
    return statusFromRun(env, [META_TOKEN_ENV, META_VERSION_ENV], lastLiveRun)
  },
}

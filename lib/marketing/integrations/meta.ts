import {
  ERROR_ADVICE, IntegrationError, array, fetchJson, isRecord, isSet, optionalNumber, optionalString, record, redact, requiredString, statusFromRun,
  type Capability, type Env, type Fact, type IntegrationDescriptor,
} from './types'

/**
 * A READ-ONLY adapter for Meta's Marketing API.
 *
 * It lists campaigns, ad sets and ads and reads daily insights. It creates
 * nothing, changes no budget and pauses nothing: there is no method here that
 * sends a POST, and the only HTTP verb this file uses is GET.
 *
 * How each part is known (read 26 November 2026; full table in
 * docs/marketing/INTEGRATIONS.md, "Sources"). developers.facebook.com could
 * not be reached from the environment this was written in, so the reference
 * pages themselves were NOT read. What is marked [SDK] was read in Meta's own
 * generated SDKs, which are built from the same API specification:
 *   [SDK-JS] facebook-nodejs-business-sdk 27.0.0 (npm, 19 Nov 2026), src/api.js
 *            and src/objects/{campaign,ad-set,ad,ad-account,ads-insights,
 *            ads-action-stats,permission,user}.js
 *   [SDK-PY] facebook-business 27.0.1 (PyPI), facebook_business/api.py,
 *            exceptions.py, adobjects/adaccount.py
 * What is marked NOT VERIFIED was seen only in a search engine's excerpt of a
 * Meta page, or comes from earlier knowledge; it is kept because the adapter
 * cannot work without it, and it says so on the Integration Centre.
 *
 * The API version has no default in code on purpose. A pinned default ages
 * silently until the day Meta retires it; an unset variable is a visible "not
 * configured" instead. [SDK-JS] src/api.js pins v27.0 for SDK 27.0.0.
 */

export const META_TOKEN_ENV = 'MARKETING_META_ACCESS_TOKEN'
export const META_VERSION_ENV = 'MARKETING_META_API_VERSION'
/** Comma-separated action_type names counted as the platform's leads. No default: see platformLeadTypes. */
export const META_LEAD_TYPES_ENV = 'MARKETING_META_LEAD_ACTION_TYPES'
/** Days the incremental sync re-reads. Our setting, not Meta's: see lookbackDays. */
export const META_LOOKBACK_ENV = 'MARKETING_META_LOOKBACK_DAYS'

// Field names: each is in the Fields list of the object in [SDK-JS] src/objects/.
// Budgets are deliberately not requested; see the note on MetaCampaign.
export const CAMPAIGN_FIELDS = 'id,name,objective,status,effective_status,start_time,stop_time'
export const ADSET_FIELDS = 'id,name,campaign_id,status,effective_status'
export const AD_FIELDS = 'id,name,status,effective_status,adset_id,campaign_id,creative'
export const ACCOUNT_FIELDS = 'id,name,account_status,currency'
// ads-insights.js Fields. `frequency` and `reach` are Meta's own de-duplicated figures; they are not summed across days here.
export const INSIGHT_FIELDS = 'ad_id,adset_id,campaign_id,date_start,date_stop,account_currency,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions'

/** NOT VERIFIED (permission reference unreachable): the read permission the adapter asks the token to hold. */
export const NEEDED_PERMISSIONS = ['ads_read']

/** effective_status per level, exactly as [SDK-JS] Campaign/AdSet/Ad.EffectiveStatus list them. */
export const EFFECTIVE_STATUSES = {
  campaign: ['ACTIVE', 'ARCHIVED', 'DELETED', 'IN_PROCESS', 'PAUSED', 'WITH_ISSUES'],
  adset: ['ACTIVE', 'ARCHIVED', 'CAMPAIGN_PAUSED', 'DELETED', 'IN_PROCESS', 'PAUSED', 'WITH_ISSUES'],
  ad: ['ACTIVE', 'ADSET_PAUSED', 'ARCHIVED', 'CAMPAIGN_PAUSED', 'DELETED', 'DISAPPROVED', 'IN_PROCESS', 'PAUSED', 'PENDING_BILLING_INFO', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES'],
} as const
/** `status` (what was configured) is the same four values at every level. [SDK-JS] *.Status. */
export const CONFIGURED_STATUSES = ['ACTIVE', 'ARCHIVED', 'DELETED', 'PAUSED'] as const

export type PublicationStatus = 'not_published' | 'published' | 'paused' | 'archived' | 'unknown'

/**
 * Meta's effective_status in our words. This says whether the ad is switched
 * on, and NOTHING about whether anyone has seen it: an ACTIVE ad can sit with
 * no impressions for days. Delivery is read from impressions and from nowhere
 * else.
 *
 * Only the values whose meaning is plain from the name are translated. The
 * rest (IN_PROCESS, WITH_ISSUES, PREAPPROVED, PENDING_BILLING_INFO) are
 * "unknown" here, and the exact word is stored beside it as external_status so
 * a person reads Meta's term rather than our guess at it.
 */
export function publicationStatusFor(effectiveStatus: string | null | undefined): PublicationStatus {
  switch ((effectiveStatus ?? '').toUpperCase()) {
    case 'ACTIVE': return 'published'
    case 'PAUSED':
    case 'CAMPAIGN_PAUSED':
    case 'ADSET_PAUSED': return 'paused'
    case 'ARCHIVED':
    case 'DELETED': return 'archived'
    // Not yet shown to anyone because Meta has not let it run.
    case 'PENDING_REVIEW':
    case 'DISAPPROVED': return 'not_published'
    default: return 'unknown'
  }
}

export interface MetaCampaign {
  id: string; name: string; objective: string | null; status: string | null; effectiveStatus: string | null
  startTime: string | null; stopTime: string | null
  // No budget. Meta's budget figures are in the account currency's smallest
  // unit, and the factor for each currency is on a "Currencies" page that
  // could not be read (NOT VERIFIED). Dividing by 100 is wrong for currencies
  // without minor units, and a wrong budget on a screen is worse than none, so
  // budgets are not imported; a person enters them on the campaign.
}

export interface MetaAdSet { id: string; name: string; campaignId: string | null; status: string | null; effectiveStatus: string | null }

export interface MetaAd {
  id: string; name: string; status: string | null; effectiveStatus: string | null
  adsetId: string | null; campaignId: string | null; creativeId: string | null
}

export interface MetaInsight {
  day: string; adId: string | null; adsetId: string | null; campaignId: string | null; currency: string | null
  spend: number; impressions: number; reach: number | null; frequency: number | null
  /** inline_link_clicks: Meta's link-click count. Null when Meta did not report it. */
  linkClicks: number | null
  /** clicks: all clicks, including ones that are not on a link. */
  allClicks: number | null
  /** The `landing_page_view` action, where Meta reports one. */
  landingViews: number | null
  /** Meta's own count of the configured lead action types. A platform lead is not an enquiry in the CRM. Null when no type is configured. */
  platformLeads: number | null
}

export interface VerifyResult {
  user: { id: string; name: string | null }
  account: { id: string; name: string | null; accountStatus: number | null; currency: string | null } | null
  permissions: { granted: string[]; missing: string[] }
  usagePct: number | null
}

export interface InsightQuery { since: string; until: string; level: 'ad' | 'adset' | 'campaign' }

export interface AdsProvider {
  /** 'fixture' for a test double. Carried into mkt_sync_runs so a fixture run is never read as live. */
  readonly mode: 'live' | 'fixture'
  verify(accountId?: string | null): Promise<VerifyResult>
  listCampaigns(accountId: string): Promise<MetaCampaign[]>
  listAdSets(accountId: string): Promise<MetaAdSet[]>
  listAds(accountId: string): Promise<MetaAd[]>
  insights(accountId: string, query: InsightQuery): Promise<MetaInsight[]>
  /** Highest usage percentage Meta reported on any answer so far, or null if it reported none. */
  usagePct(): number | null
}

// ------------------------------------------------------------ configuration
export interface MetaConfig { token: string; version: string; base: string; leadTypes: string[] }

/** The action types the operator says are leads for this setup, or none. */
export function platformLeadTypes(env: Env): string[] {
  return (env[META_LEAD_TYPES_ENV] ?? '').split(',').map((t) => t.trim()).filter((t) => /^[a-z0-9_.]{2,80}$/i.test(t))
}

/**
 * How many days the incremental sync re-reads. Meta revises recent days after
 * the fact (late conversions, invalid-click corrections), so the last days are
 * read again every time. How long that revision lasts is in Meta's Insights
 * documentation, which could not be read (NOT VERIFIED); 7 is our default and
 * the variable allows 1 to 37.
 */
export function lookbackDays(env: Env): number {
  const n = Number(env[META_LOOKBACK_ENV])
  return Number.isInteger(n) && n >= 1 && n <= 37 ? n : 7
}

/**
 * Read the configuration, or say exactly what is missing. The stand-in base
 * URL is honoured outside production only, as lib/delivery/meta.ts does, so a
 * left-over variable cannot divert a live read.
 */
export function metaConfig(env: Env = process.env): { ok: true; config: MetaConfig } | { ok: false; missing: string[]; reason: string } {
  const missing = [META_TOKEN_ENV, META_VERSION_ENV].filter((name) => !isSet(env, name))
  if (missing.includes(META_VERSION_ENV)) {
    return { ok: false, missing, reason: `API version not configured: set ${META_VERSION_ENV} to a Marketing API version Meta currently supports, in Meta's "v<major>.<minor>" form. No request is made without it.` }
  }
  if (missing.length) return { ok: false, missing, reason: `Not set: ${missing.join(', ')}.` }
  const version = env[META_VERSION_ENV]!.trim()
  if (!/^v\d{1,3}\.\d{1,2}$/.test(version)) {
    return { ok: false, missing: [], reason: `${META_VERSION_ENV} must look like "v<major>.<minor>". No request is made until it does.` }
  }
  const standIn = env.NODE_ENV !== 'production' && isSet(env, 'META_GRAPH_BASE') ? env.META_GRAPH_BASE!.trim().replace(/\/$/, '') : null
  // https://graph.facebook.com is FacebookAdsApi.GRAPH in [SDK-JS] src/api.js.
  return { ok: true, config: { token: env[META_TOKEN_ENV]!.trim(), version, base: standIn ?? 'https://graph.facebook.com', leadTypes: platformLeadTypes(env) } }
}

/**
 * 'act_123' from '123' or 'act_123'. Anything else is refused, because it
 * becomes part of a URL path. The act_ prefix is how [SDK-JS] addresses an
 * AdAccount node (its `id` field carries it).
 */
export function normaliseAccountId(raw: string): string {
  const digits = /^(?:act_)?(\d{5,20})$/.exec(raw.trim())?.[1]
  if (!digits) throw new IntegrationError('not_configured', 'The Meta ad account id must be "act_" followed by digits, for example act_1234567890.')
  return `act_${digits}`
}

/** The form the Integration Centre stores, or null when the input is not an ad account id. */
export function validAccountId(raw: string): string | null {
  try {
    return normaliseAccountId(raw)
  } catch {
    return null
  }
}

// ------------------------------------------------------------------- errors
/**
 * Graph's error object. Its keys - message, type, code, error_subcode,
 * is_transient, fbtrace_id - are the ones [SDK-PY] exceptions.py reads.
 *
 * The meaning of individual codes is NOT VERIFIED: Meta's error reference
 * could not be read. The list below is what search excerpts of Meta's pages
 * showed and earlier knowledge, and it only chooses the sentence shown to a
 * person and whether a retry is worth it. Meta's own `is_transient` flag,
 * which the SDK reads, decides retry when it is present.
 *   190            access token invalid; subcode 463 expired, 460/467 invalidated
 *   4, 17, 32, 613 application, user, page and custom rate limits
 *   80000-80014    business-use-case rate limits
 *   10, 200-299    permission denied or not granted
 *   1, 2           temporary failure on Meta's side
 *   100 / sub 33   object does not exist or is not visible to this token
 */
export function classifyGraphError(status: number, body: unknown, secrets: string[] = []): IntegrationError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null
  const code = optionalNumber(error?.code)
  const subcode = optionalNumber(error?.error_subcode)
  const transient = error?.is_transient === true
  // Meta's own sentence helps an operator, but it is Meta's text: bounded, and with any credential removed.
  const said = optionalString(error?.message)
  const detail = said ? ` Meta said: "${redact(said, secrets).slice(0, 200)}"` : ''
  const tag = ` (HTTP ${status}${code !== null ? `, code ${code}` : ''}${subcode !== null ? `, subcode ${subcode}` : ''})`
  const options = { httpStatus: status, code, subcode }

  if (code === 190 || status === 401) {
    if (subcode === 463) return new IntegrationError('auth', `Token expired. Generate a new system-user token and replace ${META_TOKEN_ENV}.${tag}`, options)
    if (subcode === 460 || subcode === 467) return new IntegrationError('auth', `Token invalidated (password change, log-out or revoked). Replace ${META_TOKEN_ENV}.${tag}`, options)
    return new IntegrationError('auth', `${ERROR_ADVICE.auth}${detail}${tag}`, options)
  }
  if (status === 429 || code === 4 || code === 17 || code === 32 || code === 613 || (code !== null && code >= 80000 && code <= 80014)) {
    return new IntegrationError('rate_limit', `${ERROR_ADVICE.rate_limit}${tag}`, { ...options, retryable: true })
  }
  if (code === 10 || (code !== null && code >= 200 && code <= 299) || status === 403) {
    return new IntegrationError('permission', `${ERROR_ADVICE.permission}${detail}${tag}`, options)
  }
  if (status === 404 || (code === 100 && subcode === 33)) {
    return new IntegrationError('not_found', `${ERROR_ADVICE.not_found}${tag}`, options)
  }
  if (transient || code === 1 || code === 2 || status >= 500) {
    return new IntegrationError('unknown', `Meta reported a temporary failure.${tag}`, { ...options, retryable: true })
  }
  return new IntegrationError('unknown', `Meta refused the request.${detail}${tag}`, options)
}

/**
 * The highest "percent of limit used" in Meta's usage headers, or null when
 * none is present. NOT VERIFIED: the header names and keys are from search
 * excerpts of Meta's "Rate limiting" page (which names X-Business-Use-Case
 * with call_count, total_cputime, total_time and
 * estimated_time_to_regain_access) and earlier knowledge for the other two.
 * Reading a header that is absent costs nothing; this never decides anything
 * except what the page shows.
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

export interface MetaProviderOptions extends Omit<MetaConfig, 'leadTypes'> {
  leadTypes?: string[]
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
      // In a header, not the query string, so the token is in no URL that could be logged. NOT VERIFIED:
      // the SDKs send `access_token` as a parameter instead; Graph accepting the header is from earlier
      // knowledge. If Meta refuses it, the first live test fails as an authentication error, visibly.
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
   * Every page of a listing. Paging is by `paging.cursors.after`, and the last
   * page is the one without `paging.next` ([SDK-PY] api.py Cursor.load_next_page:
   * "'after' will always exist even if no more pages are available"). Meta's
   * ready-made `next` URL is never requested as given, because it can carry an
   * access token in its query string: only the cursor is taken, and the next
   * request is built here with the token back in the header.
   */
  private async all(path: string, params: Record<string, string>): Promise<Record<string, unknown>[]> {
    const rows: Record<string, unknown>[] = []
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const body: Record<string, unknown> = await this.get(path, after ? { ...params, after } : params)
      for (const row of array(body.data, `${path} data`)) rows.push(record(row, `${path} row`))
      const paging = isRecord(body.paging) ? body.paging : null
      if (!optionalString(paging?.next)) return rows
      const cursor: string | null = isRecord(paging?.cursors) ? optionalString(paging.cursors.after) : null
      // A "next" with no cursor, or the same cursor again, would repeat the page for ever.
      if (!cursor || cursor === after) throw new IntegrationError('invalid_response', `Meta's paging for ${path} could not be followed.`)
      after = cursor
    }
    throw new IntegrationError('invalid_response', `${path} has more than ${MAX_PAGES} pages; refusing to continue.`)
  }

  async verify(accountId?: string | null): Promise<VerifyResult> {
    const me = await this.get('me', { fields: 'id,name' })
    // The permissions edge of User and its fields (permission, status: granted | declined | expired): [SDK-JS] user.js, permission.js.
    const perms = await this.get('me/permissions', {})
    const granted = array(perms.data, 'permissions')
      .map((p) => record(p, 'permission'))
      .filter((p) => p.status === 'granted')
      .map((p) => requiredString(p.permission, 'permission name'))
    let account: VerifyResult['account'] = null
    if (accountId) {
      const a = await this.get(normaliseAccountId(accountId), { fields: ACCOUNT_FIELDS })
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
      startTime: optionalString(r.start_time), stopTime: optionalString(r.stop_time),
    }))
  }

  async listAdSets(accountId: string): Promise<MetaAdSet[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/adsets`, { fields: ADSET_FIELDS, limit: '100' })
    return rows.map((r) => ({
      id: requiredString(r.id, 'ad set id'), name: optionalString(r.name) ?? `Ad set ${String(r.id)}`,
      campaignId: optionalString(r.campaign_id), status: optionalString(r.status), effectiveStatus: optionalString(r.effective_status),
    }))
  }

  async listAds(accountId: string): Promise<MetaAd[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/ads`, { fields: AD_FIELDS, limit: '100' })
    return rows.map((r) => ({
      id: requiredString(r.id, 'ad id'), name: optionalString(r.name) ?? `Ad ${String(r.id)}`,
      status: optionalString(r.status), effectiveStatus: optionalString(r.effective_status),
      adsetId: optionalString(r.adset_id), campaignId: optionalString(r.campaign_id),
      // `creative` is an AdCreative node; only its id is used, to keep the link to what ran.
      creativeId: isRecord(r.creative) ? optionalString(r.creative.id) : null,
    }))
  }

  /**
   * One row per object per day. `level`, `time_range` (a map of since and
   * until) and `time_increment` are parameters of the insights edge in
   * [SDK-PY] adaccount.py get_insights; `time_increment=1` asking for one row
   * per day is NOT VERIFIED (the parameter's documentation was unreachable).
   * Rows are checked: one whose date_start and date_stop differ is refused
   * rather than stored as a day.
   */
  async insights(accountId: string, query: InsightQuery): Promise<MetaInsight[]> {
    const rows = await this.all(`${normaliseAccountId(accountId)}/insights`, {
      fields: INSIGHT_FIELDS, level: query.level, time_increment: '1', limit: '500',
      time_range: JSON.stringify({ since: query.since, until: query.until }),
    })
    return rows.map((r) => toInsight(r, this.options.leadTypes ?? []))
  }
}

/**
 * One day of one ad (or ad set, or campaign). `actions` is a list of
 * AdsActionStats, each with `action_type` and `value` ([SDK-JS]
 * ads-action-stats.js). The action type names themselves are NOT VERIFIED:
 * `landing_page_view` appeared in a search excerpt of Meta's AdsActionStats
 * reference; which type is "a lead" depends on how the client collects them
 * (instant form, pixel event), so it is configured, not assumed.
 */
export function toInsight(r: Record<string, unknown>, leadTypes: string[] = []): MetaInsight {
  const actions = Array.isArray(r.actions) ? r.actions.filter(isRecord) : []
  const sum = (types: string[]): number | null => {
    const hits = actions.filter((a) => typeof a.action_type === 'string' && types.includes(a.action_type))
    // Absent is "not reported", not zero: a misspelt type would otherwise read as a run of zero-lead days.
    if (!hits.length) return null
    return hits.reduce((total, a) => total + (optionalNumber(a.value) ?? 0), 0)
  }
  const day = requiredString(r.date_start, 'insight date_start')
  const stop = optionalString(r.date_stop)
  if (stop && stop !== day) throw new IntegrationError('invalid_response', `Meta returned a row for ${day} to ${stop}; a daily row was asked for.`)
  const landing = actions.find((a) => a.action_type === 'landing_page_view')
  return {
    day, adId: optionalString(r.ad_id), adsetId: optionalString(r.adset_id), campaignId: optionalString(r.campaign_id), currency: optionalString(r.account_currency),
    spend: optionalNumber(r.spend) ?? 0, impressions: Math.round(optionalNumber(r.impressions) ?? 0),
    reach: optionalNumber(r.reach), frequency: optionalNumber(r.frequency),
    linkClicks: optionalNumber(r.inline_link_clicks), allClicks: optionalNumber(r.clicks),
    landingViews: landing ? optionalNumber(landing.value) : null,
    platformLeads: leadTypes.length ? sum(leadTypes) : null,
  }
}

/** The live adapter, or null with the reason when the environment does not have what it needs. */
export function metaFromEnv(env: Env = process.env): { provider: MetaAdsProvider; token: string } | { provider: null; reason: string } {
  const config = metaConfig(env)
  if (!config.ok) return { provider: null, reason: config.reason }
  return { provider: new MetaAdsProvider(config.config), token: config.config.token }
}

// --------------------------------------------------------------- descriptor
const SDK_JS = 'facebook-nodejs-business-sdk 27.0.0 (Meta, npm registry, published 2026-11-19), read 2026-11-26'
const SDK_PY = 'facebook-business 27.0.1 (Meta, PyPI), read 2026-11-26'
const UNREACHABLE = 'NOT VERIFIED - could not reach developers.facebook.com from this environment (2026-11-26)'

export const META_FACTS: Fact[] = [
  { statement: 'Graph base URL https://graph.facebook.com; the version is the first path segment (/v27.0/...). SDK 27.0.0 pins v27.0.', state: 'verified_docs', source: `${SDK_JS}: src/api.js` },
  { statement: 'Campaign, ad set, ad, ad account and insights field names requested by this adapter.', state: 'verified_docs', source: `${SDK_JS}: src/objects/{campaign,ad-set,ad,ad-account,ads-insights}.js Fields` },
  { statement: 'status is ACTIVE | PAUSED | ARCHIVED | DELETED at every level; effective_status lists differ per level (ads add PENDING_REVIEW, DISAPPROVED, PREAPPROVED, PENDING_BILLING_INFO, ADSET_PAUSED, CAMPAIGN_PAUSED, IN_PROCESS, WITH_ISSUES).', state: 'verified_docs', source: `${SDK_JS}: Campaign/AdSet/Ad .Status and .EffectiveStatus` },
  { statement: 'Insights: level is account | campaign | adset | ad; time_range (since/until), time_increment and date_preset are parameters; actions is a list of {action_type, value}.', state: 'verified_docs', source: `${SDK_PY}: adobjects/adaccount.py get_insights; ${SDK_JS}: ads-insights.js Level, ads-action-stats.js` },
  { statement: 'Cursor paging: paging.cursors.after always present; the last page has no paging.next.', state: 'verified_docs', source: `${SDK_PY}: api.py Cursor.load_next_page` },
  { statement: 'Error object keys: message, type, code, error_subcode, is_transient, fbtrace_id.', state: 'verified_docs', source: `${SDK_PY}: exceptions.py` },
  { statement: 'me/permissions returns {permission, status} with status granted | declined | expired.', state: 'verified_docs', source: `${SDK_JS}: src/objects/user.js, permission.js` },
  { statement: 'ads_read is enough to read campaigns, ad sets, ads and insights; system-user token setup steps.', state: 'awaiting_credentials', source: UNREACHABLE },
  { statement: 'Token sent in an Authorization: Bearer header (the SDKs send access_token as a parameter).', state: 'awaiting_credentials', source: `${UNREACHABLE}; the first live test settles it` },
  { statement: 'Meaning of error codes 190/463/460/467, 4/17/32/613, 80000-80014, 10/200-299, 100/33.', state: 'awaiting_credentials', source: `${UNREACHABLE}; codes 80000/80003/80004/80014, 17 and 613 seen only in search excerpts of Meta's Insights error-code page` },
  { statement: 'Usage headers x-business-use-case-usage, x-app-usage, x-ad-account-usage and their keys.', state: 'awaiting_credentials', source: `${UNREACHABLE}; X-Business-Use-Case and its keys seen only in a search excerpt of Meta's "Rate limiting" page` },
  { statement: 'time_increment=1 gives one row per day; which action_type names exist (landing_page_view; lead types).', state: 'awaiting_credentials', source: `${UNREACHABLE}; landing_page_view seen only in a search excerpt of the AdsActionStats reference. Lead types are set in ${META_LEAD_TYPES_ENV}` },
  { statement: 'How many recent days Meta restates. The 7-day default re-read is our choice.', state: 'awaiting_credentials', source: UNREACHABLE },
  { statement: 'Budgets: minor-unit factor per currency.', state: 'unsupported', source: `${UNREACHABLE}. Budgets are not imported rather than shown wrong` },
  { statement: 'Token expiry date.', state: 'unsupported', source: 'Not implemented: the debug_token fields that report expiry were not verified. Expiry shows only as an authentication error.' },
  { statement: 'Paging, retry, error naming, token redaction, idempotent sync, delivery reconciliation.', state: 'fixtures_only', source: 'tests/marketing-integrations.test.mts' },
]

const UNVERIFIED = 'Parts of this adapter are verified only against Meta\'s official SDK source, not the reference pages (which could not be reached). It has never been run with a real token. See "What is known" below.'

export const metaDescriptor: IntegrationDescriptor = {
  id: 'meta',
  name: 'Meta Marketing API',
  purpose: 'Reads campaigns, ad sets, ads and daily delivery figures (spend, impressions, reach, link clicks) from a client\'s Meta ad account into the Marketing OS. Read only: it creates, edits, publishes, pauses and budgets nothing.',
  requiredEnv: [META_TOKEN_ENV, META_VERSION_ENV],
  optionalEnv: [META_LEAD_TYPES_ENV, META_LOOKBACK_ENV, 'META_GRAPH_BASE'],
  requiredPermissions: ['ads_read on a system-user token, with access to each client\'s ad account (NOT VERIFIED against Meta\'s permission reference)'],
  clientSettings: ['Meta ad account id (act_<digits>)', 'Meta page id (digits)', 'Sync on or off'],
  setup: [
    'In Meta Business Settings, open Users > System users and create a system user for ClearAdvance.',
    'Assign that system user each client ad account, with the lowest role that can view performance.',
    'Generate a token for the system user with ads_read. Do not grant ads_management: this module never writes to Meta.',
    `In the deployment environment (Vercel > Project > Settings > Environment Variables), set ${META_TOKEN_ENV} to the token. It is never stored in the database or shown here.`,
    `Set ${META_VERSION_ENV} to a version Meta currently supports (Meta's official SDK 27.0.0 uses v27.0). There is deliberately no default; raise it when Meta retires the version.`,
    `Optionally set ${META_LEAD_TYPES_ENV} to the action_type names that count as leads for these accounts (comma-separated). Without it the platform's lead count is not imported.`,
    'Redeploy, then use "Test connection" below. Only a successful live test makes this integration read as connected.',
    'In "Client configuration" below, enter each client\'s ad account id and switch sync on. "Sync now" appears for each such client.',
  ],
  links: [
    { label: 'Marketing API (overview)', url: 'https://developers.facebook.com/docs/marketing-api/' },
    { label: 'Graph API versions', url: 'https://developers.facebook.com/docs/graph-api/changelog/versions' },
    { label: 'Insights API', url: 'https://developers.facebook.com/docs/marketing-api/insights' },
    { label: 'Marketing API rate limiting', url: 'https://developers.facebook.com/docs/marketing-api/overview/rate-limiting' },
    { label: 'Official Node.js SDK (source read for this adapter)', url: 'https://github.com/facebook/facebook-nodejs-business-sdk' },
  ],
  docsNote: 'The developers.facebook.com links are the pages these steps rest on; they could not be opened from the environment the adapter was written in, so check them before the first live sync.',
  unverifiedNote: UNVERIFIED,
  facts: META_FACTS,
  capabilities(env: Env): Capability[] {
    const config = metaConfig(env)
    const reason = config.ok ? undefined : config.reason
    const read = (key: string, label: string): Capability => ({ key, label, available: config.ok, reason })
    const never = (key: string, label: string): Capability => ({ key, label, available: false, reason: 'Not built. This module does not write to Meta.' })
    const leadTypes = platformLeadTypes(env)
    return [
      read('verify', 'Verify the token, its permissions and an ad account'),
      read('campaigns', 'Read campaigns (name, objective, status, effective status)'),
      read('adsets', 'Read ad sets (name, campaign, status) onto each ad'),
      read('ads', 'Read ads and Meta\'s status for each'),
      read('insights', 'Read daily spend, impressions, reach and link clicks per ad'),
      read('history', 'Import history (a wider window, fetched 30 days at a time)'),
      { key: 'platform_leads', label: 'Read the platform\'s own lead count', available: config.ok && leadTypes.length > 0, reason: !config.ok ? reason : leadTypes.length ? undefined : `Set ${META_LEAD_TYPES_ENV}: which action_type is a lead depends on the account's setup and is not guessed.` },
      { key: 'budgets', label: 'Import campaign budgets', available: false, reason: 'Not imported: the minor-unit factor per currency could not be verified, and a wrong budget is worse than none.' },
      { key: 'expiry', label: 'Report when the token expires', available: false, reason: 'Not built: an expired token shows as an authentication error on the next call.' },
      never('create', 'Create campaigns, ad sets or ads'),
      never('budget', 'Change budgets or bids'),
      never('pause', 'Pause, resume or publish anything'),
      { key: 'conversions', label: 'Send patient outcomes to Meta', available: false, reason: 'Not part of the Marketing OS. Nothing about a patient leaves through this module.' },
    ]
  },
  status: (env, lastLiveRun) => {
    const config = metaConfig(env)
    if (!config.ok) return { status: 'not_configured', detail: config.reason }
    return statusFromRun(env, [META_TOKEN_ENV, META_VERSION_ENV], lastLiveRun)
  },
}

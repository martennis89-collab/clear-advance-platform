import { funnelMetrics, sumDelivery, sumOutcomes, type Delivery, type Fees, type Outcomes } from './metrics'
import { list, type Db } from './service'
import type { Ad, Campaign, Client, DataSource, FunnelRow, Performance } from './types'

/**
 * One client's delivery and outcomes for one window, joined honestly.
 *
 * Delivery comes from mkt_performance (what the platform reported for each
 * day). Outcomes come from the CRM through the count-only function mkt_funnel
 * (what became of the enquiries created in the window). The two meet on an
 * identifier and on nothing else:
 *
 *   the lead's ad identifier       === mkt_ads.external_id, or failing that
 *   the lead's campaign identifier === mkt_campaigns.external_id
 *
 * An enquiry that matches neither is NOT given to a campaign by its date, its
 * name or its likelihood. It is counted in "Unattributed enquiries", split
 * into the two reasons a person can do something about: the landing page sent
 * no identifier at all, or it sent one this workspace has no ad or campaign
 * for (usually an ad that was never imported).
 *
 * Totals count every enquiry in the CRM for the window, attributed or not,
 * because that is what the clinic received. The per-campaign and per-ad lines
 * count matched enquiries only. The screens say which is which.
 *
 * A client with no linked organisation has no outcomes: `hasCrm` is false and
 * every outcome figure is null ("not available"), never zero.
 */

export type PerfRow = Pick<Performance, 'campaign_id' | 'ad_id' | 'day' | 'spend' | 'impressions' | 'reach' | 'clicks' | 'landing_views' | 'platform_leads' | 'source'>

export interface Line {
  delivery: Delivery
  /** Null when there is no CRM to count from. */
  outcomes: Outcomes | null
  metrics: Record<string, number | null>
  /** Where the delivery rows behind this line came from. */
  sources: DataSource[]
  rows: PerfRow[]
  funnel: FunnelRow[]
  hasData: boolean
}

export interface CampaignLine extends Line { campaign: Campaign; adCount: number }
export interface AdLine extends Line { ad: Ad }

export interface Unattributed {
  /** The landing page reported no campaign and no ad. */
  noIdentifier: Outcomes
  /** An identifier was reported and matches no ad or campaign on file. */
  unknownIdentifier: Outcomes
  /** How many distinct unknown identifier pairs there were. A count; the identifiers themselves are ad ids, not people. */
  unknownRefs: number
  total: Outcomes
}

export interface ClientPerformance extends Line {
  client: Client
  from: string
  to: string
  /** 'not_linked': no organisation. 'unavailable': linked, but the count could not be read. */
  crm: 'linked' | 'not_linked' | 'unavailable'
  hasCrm: boolean
  fees: Fees | null
  /** Outcomes that matched a known ad or campaign. Null without a CRM. */
  attributed: Outcomes | null
  unattributed: Unattributed | null
  campaigns: CampaignLine[]
  ads: AdLine[]
  sourceCounts: Record<DataSource, number>
  /** The most recent day with a delivery row in the window. */
  latestDay: string | null
  /** Campaign-level rows left out because ad-level rows cover the same campaign and day. */
  superseded: number
}

// --------------------------------------------------------------- periods
const DAY = 86_400_000
const isDay = (s: string | undefined | null): s is string => Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)))

export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10)
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY)

export const PERIOD_PRESETS: [string, string][] = [
  ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom'],
]

export interface Period { key: string; label: string; from: string; to: string }

/** A window from the URL. Anything not understood falls back to the last 30 days rather than to an error page. */
export function resolvePeriod(q: { range?: string; from?: string; to?: string }, today: string): Period {
  const key = q.range ?? (isDay(q.from) && isDay(q.to) ? 'custom' : '30')
  const monthStart = `${today.slice(0, 7)}-01`
  if (key === 'custom' && isDay(q.from) && isDay(q.to) && q.from <= q.to) return { key, label: 'Custom', from: q.from, to: q.to }
  if (key === 'month') return { key, label: 'This month', from: monthStart, to: today }
  if (key === 'last_month') {
    const end = addDays(monthStart, -1)
    return { key, label: 'Last month', from: `${end.slice(0, 7)}-01`, to: end }
  }
  const n = key === '7' ? 7 : key === '90' ? 90 : 30
  return { key: String(n), label: `Last ${n} days`, from: addDays(today, -(n - 1)), to: today }
}

/**
 * How many months of retainer a window carries. Counted month by month, so a
 * whole calendar month is exactly 1 and a week in February is 7/28.
 */
export function retainerShare(from: string, to: string): number {
  let share = 0
  let cursor = from
  while (cursor <= to) {
    const [y, m] = cursor.split('-').map(Number)
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const monthEnd = `${cursor.slice(0, 7)}-${String(daysInMonth).padStart(2, '0')}`
    const end = monthEnd < to ? monthEnd : to
    share += (daysBetween(cursor, end) + 1) / daysInMonth
    cursor = addDays(monthEnd, 1)
  }
  return share
}

/** The agency's own charges for a window, or null when no commercial terms are on file. */
export function feesFor(client: Pick<Client, 'retainer' | 'fee_per_booking'>, from: string, to: string): Fees | null {
  if (client.retainer === null && client.fee_per_booking === null) return null
  return { retainer: Number(client.retainer ?? 0) * retainerShare(from, to), feePerBooking: Number(client.fee_per_booking ?? 0), other: 0 }
}

// ------------------------------------------------------------------ lines
const ZERO: Outcomes = sumOutcomes([])
const OUTCOME_KEYS = [
  'lp_conversion', 'leads', 'cpl', 'contact_rate', 'qualification_rate', 'cpql', 'booked', 'booking_rate', 'cpb', 'attended', 'attendance_rate',
  'cpa', 'won', 'acceptance_rate', 'start_rate', 'cps_ads', 'total_cost', 'cps_total', 'contracted',
]

/** funnelMetrics, except that without outcomes every outcome figure is null instead of a zero nobody counted. */
export function lineMetrics(delivery: Delivery, outcomes: Outcomes | null, fees?: Fees | null): Record<string, number | null> {
  const m = funnelMetrics(delivery, outcomes ?? ZERO, fees)
  if (!outcomes) for (const key of OUTCOME_KEYS) m[key] = null
  return m
}

export function makeLine(rows: PerfRow[], funnel: FunnelRow[], withOutcomes: boolean, fees?: Fees | null): Line {
  const delivery = sumDelivery(rows)
  const outcomes = withOutcomes ? sumOutcomes(funnel) : null
  return {
    delivery, outcomes, metrics: lineMetrics(delivery, outcomes, fees), rows, funnel,
    sources: [...new Set(rows.map((r) => r.source))].sort(),
    hasData: rows.length > 0 || funnel.length > 0,
  }
}

/**
 * Ad lines added together under a key the caller chooses (angle, concept,
 * hook, format). Lines the key function answers null for are gathered under
 * `unclassified` rather than dropped, so the parts still add up to the whole.
 */
export function groupLines<T extends Line>(lines: T[], keyOf: (line: T) => string | null): { groups: Map<string, Line & { members: T[] }>; unclassified: (Line & { members: T[] }) | null } {
  const buckets = new Map<string, T[]>()
  const loose: T[] = []
  for (const line of lines) {
    const key = keyOf(line)
    if (key === null) loose.push(line)
    else buckets.set(key, [...(buckets.get(key) ?? []), line])
  }
  const merge = (members: T[]) => ({
    ...makeLine(members.flatMap((m) => m.rows), members.flatMap((m) => m.funnel), members.some((m) => m.outcomes !== null)),
    members,
  })
  return {
    groups: new Map([...buckets].map(([key, members]) => [key, merge(members)])),
    unclassified: loose.length ? merge(loose) : null,
  }
}

export interface PerformanceInput {
  client: Client
  from: string
  to: string
  performance: PerfRow[]
  campaigns: Campaign[]
  ads: Ad[]
  /** Null when there is no CRM, or it could not be read. */
  funnel: FunnelRow[] | null
  crm: ClientPerformance['crm']
}

/** The join itself. No database, so the attribution rule can be tested on its own. */
export function buildClientPerformance(input: PerformanceInput): ClientPerformance {
  const { client, from, to, campaigns, ads } = input
  const hasCrm = input.crm === 'linked' && input.funnel !== null
  const funnel = hasCrm ? input.funnel! : []
  const fees = feesFor(client, from, to)
  const adById = new Map(ads.map((a) => [a.id, a]))
  const campaignOf = (r: PerfRow): string | null => r.campaign_id ?? (r.ad_id ? adById.get(r.ad_id)?.campaign_id ?? null : null)

  // A campaign-level row and ad-level rows for the same campaign and day are the same money reported twice. The finer one is kept.
  const adLevelDays = new Set(input.performance.filter((r) => r.ad_id).map((r) => `${campaignOf(r)}|${r.day}`))
  const rows = input.performance.filter((r) => r.ad_id || !adLevelDays.has(`${r.campaign_id}|${r.day}`))

  // Exact identifiers only. An ad's identifier wins over a campaign's because it is the finer fact.
  const adByRef = new Map(ads.filter((a) => a.external_id).map((a) => [a.external_id!, a]))
  const campaignByRef = new Map(campaigns.filter((c) => c.external_id).map((c) => [c.external_id!, c]))
  const forAd = new Map<string, FunnelRow[]>()
  const forCampaign = new Map<string, FunnelRow[]>()
  const none: FunnelRow[] = []
  const unknown: FunnelRow[] = []
  const push = (map: Map<string, FunnelRow[]>, key: string, row: FunnelRow) => map.set(key, [...(map.get(key) ?? []), row])
  for (const row of funnel) {
    const ad = row.ad_ref ? adByRef.get(row.ad_ref) : undefined
    const campaign = row.campaign_ref ? campaignByRef.get(row.campaign_ref) : undefined
    if (ad) push(forAd, ad.id, row)
    else if (campaign) push(forCampaign, campaign.id, row)
    else if (!row.ad_ref && !row.campaign_ref) none.push(row)
    else unknown.push(row)
  }

  const adLines: AdLine[] = ads.map((ad) => ({ ...makeLine(rows.filter((r) => r.ad_id === ad.id), forAd.get(ad.id) ?? [], hasCrm), ad }))
  const campaignLines: CampaignLine[] = campaigns.map((campaign) => {
    const own = ads.filter((a) => a.campaign_id === campaign.id)
    const matched = [...own.flatMap((a) => forAd.get(a.id) ?? []), ...(forCampaign.get(campaign.id) ?? [])]
    return { ...makeLine(rows.filter((r) => campaignOf(r) === campaign.id), matched, hasCrm), campaign, adCount: own.length }
  })

  const sourceCounts: Record<DataSource, number> = { manual: 0, import: 0, sync: 0 }
  for (const r of rows) sourceCounts[r.source]++
  const attributedRows = [...forAd.values(), ...forCampaign.values()].flat()

  return {
    ...makeLine(rows, funnel, hasCrm, fees),
    client, from, to, crm: input.crm, hasCrm, fees,
    attributed: hasCrm ? sumOutcomes(attributedRows) : null,
    unattributed: hasCrm
      ? { noIdentifier: sumOutcomes(none), unknownIdentifier: sumOutcomes(unknown), unknownRefs: unknown.length, total: sumOutcomes([...none, ...unknown]) }
      : null,
    campaigns: campaignLines,
    ads: adLines,
    sourceCounts,
    latestDay: rows.reduce<string | null>((latest, r) => (latest === null || r.day > latest ? r.day : latest), null),
    superseded: input.performance.length - rows.length,
  }
}

// ----------------------------------------------------------------- loader
const PAGE = 1000

/** PostgREST answers at most a page at a time; ninety days of daily rows for a dozen ads is more than one. */
async function everyRow(db: Db, clientId: string, from: string, to: string): Promise<PerfRow[]> {
  const out: PerfRow[] = []
  for (let offset = 0; ; offset += PAGE) {
    const page = await list<PerfRow>(
      db.from('mkt_performance').select('id, campaign_id, ad_id, day, spend, impressions, reach, clicks, landing_views, platform_leads, source')
        .eq('client_id', clientId).gte('day', from).lte('day', to).order('day').order('id').range(offset, offset + PAGE - 1),
      'performance',
    )
    out.push(...page)
    if (page.length < PAGE) return out
  }
}

/** Delivery rows for a handful of ads in a window: what an experiment's variants are read from. */
export async function loadAdRows(db: Db, adIds: string[], from: string, to: string): Promise<PerfRow[]> {
  if (!adIds.length) return []
  const out: PerfRow[] = []
  for (let offset = 0; ; offset += PAGE) {
    const page = await list<PerfRow>(
      db.from('mkt_performance').select('id, campaign_id, ad_id, day, spend, impressions, reach, clicks, landing_views, platform_leads, source')
        .in('ad_id', adIds).gte('day', from).lte('day', to).order('day').order('id').range(offset, offset + PAGE - 1),
      'performance',
    )
    out.push(...page)
    if (page.length < PAGE) return out
  }
}

/**
 * The counts for one organisation's enquiries created in [from, to]. Days are
 * taken as UTC days, as the delivery rows are. Null when the function refuses
 * or fails: the caller shows "not available", never a zero.
 */
export async function loadFunnel(db: Db, organizationId: string, from: string, to: string): Promise<FunnelRow[] | null> {
  const { data, error } = await db.rpc('mkt_funnel', { p_org: organizationId, p_from: `${from}T00:00:00Z`, p_to: `${addDays(to, 1)}T00:00:00Z` })
  if (error) {
    console.error('[marketing] funnel counts not available', error.code)
    return null
  }
  return (data ?? []) as FunnelRow[]
}

export async function loadClientPerformance(db: Db, client: Client, from: string, to: string): Promise<ClientPerformance> {
  const [performance, campaigns, ads, funnel] = await Promise.all([
    everyRow(db, client.id, from, to),
    list<Campaign>(db.from('mkt_campaigns').select('*').eq('client_id', client.id).order('created_at'), 'campaigns'),
    list<Ad>(db.from('mkt_ads').select('*').eq('client_id', client.id).order('created_at'), 'ads'),
    client.organization_id ? loadFunnel(db, client.organization_id, from, to) : Promise.resolve(null),
  ])
  const crm: ClientPerformance['crm'] = !client.organization_id ? 'not_linked' : funnel === null ? 'unavailable' : 'linked'
  return buildClientPerformance({ client, from, to, performance, campaigns, ads, funnel, crm })
}

/** What is missing from a window, in sentences a report can print. */
export function dataWarnings(p: ClientPerformance): string[] {
  const out: string[] = []
  if (p.crm === 'not_linked') out.push('No CRM is linked to this client, so enquiries, bookings, attendance and treatments are not available. They are not zero; they are unknown.')
  if (p.crm === 'unavailable') out.push('The CRM counts could not be read for this period, so outcome figures are not available.')
  if (!p.rows.length) out.push('There is no delivery data (spend, impressions, clicks) on file for this period. Import a performance export or enter figures by hand.')
  if (p.sources.length > 1) out.push(`Delivery figures in this period come from more than one source (${p.sources.join(', ')}). Check that the same days were not covered twice under different ad names.`)
  if (p.superseded > 0) out.push(`${p.superseded} campaign-level row${p.superseded === 1 ? ' was' : 's were'} left out because ad-level rows cover the same campaign and day.`)
  if (p.hasCrm && p.unattributed && p.outcomes && p.outcomes.leads > 0 && p.unattributed.total.leads > 0) {
    out.push(`${p.unattributed.total.leads} of ${p.outcomes.leads} enquiries could not be matched to a campaign or ad and are not assigned to one.`)
  }
  if (p.rows.length && p.delivery.landingViews === null) out.push('Landing page views were not reported, so landing page conversion is not available.')
  return out
}

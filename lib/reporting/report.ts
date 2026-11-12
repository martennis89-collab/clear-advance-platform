/**
 * The monthly outcome report, assembled from the two database functions in
 * migration 0032. All counting happens in SQL, where RLS applies; this file only
 * merges the two result sets and works out the ratios, so it can be tested
 * without a database.
 */

export type Month = string // 'YYYY-MM'

export interface SpendRpcRow {
  campaign_id: string
  campaign_name: string
  currency: string
  spend_minor: number | string
  impressions: number | string | null
  clicks: number | string | null
}

export interface CohortRpcRow {
  campaign_id: string | null
  leads: number | string
  qualified: number | string
  booked: number | string
  attended: number | string
  won: number | string
  revenue_minor: number | string
}

export interface Money {
  currency: string
  minor: number
}

export interface Funnel {
  leads: number
  qualified: number
  booked: number
  attended: number
  won: number
  revenue_minor: number
}

export interface ReportLine extends Funnel {
  /** Null is the "no campaign" line: organic, direct, or an ad link without ids. */
  campaign_id: string | null
  campaign_name: string | null
  spend: Money[]
  /** Spend in the organisation's currency, or null when it cannot honestly be one number. */
  comparableSpendMinor: number | null
}

export interface MonthlyReport {
  month: Month
  currency: string
  lines: ReportLine[]
  total: ReportLine
  /** Meta billed in a currency other than the clinic's. Cost columns are then withheld. */
  currencyMismatch: boolean
  /** Recorded revenue / spend, on the total only. Null when it cannot be computed. */
  returnOnSpend: number | null
}

const n = (value: number | string | null | undefined) => Number(value ?? 0) || 0

// ------------------------------------------------------------------ months

/** The calendar date in a timezone, as 'YYYY-MM-DD'. */
export function localDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function parseMonth(input: string | undefined | null): Month | null {
  if (!input || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input)) return null
  return input
}

export function shiftMonth(month: Month, delta: number): Month {
  const [y, m] = month.split('-').map(Number)
  const index = y * 12 + (m - 1) + delta
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
}

export const currentMonth = (now: Date, timeZone: string): Month => localDate(now, timeZone).slice(0, 7)

/** The last complete month: what the report shows by default and what the email sends. */
export const previousMonth = (now: Date, timeZone: string): Month => shiftMonth(currentMonth(now, timeZone), -1)

export const monthStart = (month: Month) => `${month}-01`

/** 'YYYY-MM-DD', n days before a 'YYYY-MM-DD'. Calendar arithmetic, no timezone. */
export function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

// ------------------------------------------------------------------ report

const emptyFunnel = (): Funnel => ({ leads: 0, qualified: 0, booked: 0, attended: 0, won: 0, revenue_minor: 0 })

function addSpend(list: Money[], currency: string, minor: number) {
  const existing = list.find((m) => m.currency === currency)
  if (existing) existing.minor += minor
  else list.push({ currency, minor })
}

export function buildMonthlyReport(args: {
  month: Month
  currency: string
  spend: SpendRpcRow[]
  cohort: CohortRpcRow[]
}): MonthlyReport {
  const { month, currency } = args
  const lines = new Map<string | null, ReportLine>()
  const line = (id: string | null): ReportLine => {
    let found = lines.get(id)
    if (!found) {
      found = { campaign_id: id, campaign_name: null, spend: [], comparableSpendMinor: null, ...emptyFunnel() }
      lines.set(id, found)
    }
    return found
  }

  for (const row of args.spend) {
    const l = line(row.campaign_id)
    l.campaign_name = row.campaign_name
    addSpend(l.spend, row.currency, n(row.spend_minor))
  }
  for (const row of args.cohort) {
    const l = line(row.campaign_id)
    l.leads += n(row.leads)
    l.qualified += n(row.qualified)
    l.booked += n(row.booked)
    l.attended += n(row.attended)
    l.won += n(row.won)
    l.revenue_minor += n(row.revenue_minor)
  }

  const currencyMismatch = args.spend.some((row) => row.currency !== currency)
  const total: ReportLine = { campaign_id: null, campaign_name: null, spend: [], comparableSpendMinor: null, ...emptyFunnel() }
  for (const l of lines.values()) {
    l.comparableSpendMinor = currencyMismatch ? null : (l.spend[0]?.minor ?? 0)
    for (const m of l.spend) addSpend(total.spend, m.currency, m.minor)
    total.leads += l.leads
    total.qualified += l.qualified
    total.booked += l.booked
    total.attended += l.attended
    total.won += l.won
    total.revenue_minor += l.revenue_minor
  }
  total.comparableSpendMinor = currencyMismatch ? null : (total.spend[0]?.minor ?? 0)

  // Biggest spend first, then most enquiries. "No campaign" always last: it is a
  // finding in its own right, not a campaign to rank.
  const ordered = [...lines.values()].sort((a, b) => {
    if (a.campaign_id === null) return 1
    if (b.campaign_id === null) return -1
    const spend = (l: ReportLine) => l.spend.reduce((sum, m) => sum + m.minor, 0)
    return spend(b) - spend(a) || b.leads - a.leads || String(a.campaign_name).localeCompare(String(b.campaign_name))
  })

  const spent = total.comparableSpendMinor
  return {
    month,
    currency,
    lines: ordered,
    total,
    currencyMismatch,
    returnOnSpend: spent && spent > 0 ? total.revenue_minor / spent : null,
  }
}

/** Spend divided by a count, in minor units; null when either side is missing. */
export function costPer(line: Pick<ReportLine, 'comparableSpendMinor'>, count: number): number | null {
  if (line.comparableSpendMinor === null || line.comparableSpendMinor === 0 || count === 0) return null
  return Math.round(line.comparableSpendMinor / count)
}

/** The campaign that brought the most patients through the door, for the email. */
export function topCampaignByAttended(report: MonthlyReport): ReportLine | null {
  let best: ReportLine | null = null
  for (const l of report.lines) {
    if (l.campaign_id === null || l.attended === 0) continue
    if (!best || l.attended > best.attended || (l.attended === best.attended && (costPer(l, l.attended) ?? Infinity) < (costPer(best, best.attended) ?? Infinity))) best = l
  }
  return best
}

/** Everything a page or an email needs, fetched as whoever `db` is acting as. */
export async function loadMonthlyReport(
  db: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }> },
  organization: { id: string; currency: string },
  month: Month,
): Promise<MonthlyReport> {
  const args = { p_org: organization.id, p_month: monthStart(month) }
  const [spend, cohort] = await Promise.all([db.rpc('report_month_spend', args), db.rpc('report_month_cohort', args)])
  if (spend.error) throw spend.error
  if (cohort.error) throw cohort.error
  return buildMonthlyReport({
    month,
    currency: organization.currency,
    spend: (spend.data ?? []) as SpendRpcRow[],
    cohort: (cohort.data ?? []) as CohortRpcRow[],
  })
}

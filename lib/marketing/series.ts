import { addDays } from './funnel'
import { div, sumOutcomes, type Outcomes } from './metrics'
import type { Db } from './service'
import type { FunnelRow } from './types'

/**
 * The series behind the performance charts, as pure functions over rows the
 * page already has. Kept apart from the drawing so that what a chart says can
 * be tested without drawing it.
 *
 * Two bases, never mixed silently:
 *
 *   event date     spend, by the day the platform reported it
 *   enquiry cohort enquiries and what became of them, by the day the enquiry
 *                  was created, however much later its outcome was recorded
 *
 * A day with no delivery row is a gap (null), not a zero: nothing was
 * reported. A day with no enquiry, for a client whose CRM is linked, is a
 * true zero: the CRM was asked and has none. A cost whose denominator is below
 * the minimum is suppressed (null, flagged), never shown as if it meant
 * something.
 */

export interface Point { x: string; y: number | null }

/** Counts for the enquiries created on one day, from mkt_funnel_daily. No lead is in here. */
export type DailyFunnel = Omit<FunnelRow, 'campaign_ref' | 'ad_ref'> & { day: string }

export function daysOf(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 800; d = addDays(d, 1)) out.push(d)
  return out
}

/** The Monday of the ISO week a day is in. */
export function weekOf(day: string): string {
  const dow = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  return addDays(day, -dow)
}

export function weeksOf(from: string, to: string): string[] {
  const out: string[] = []
  for (let w = weekOf(from); w <= to && out.length < 120; w = addDays(w, 7)) out.push(w)
  return out
}

/** Spend per day, by event date. Days without a row are null. */
export function dailySpend(rows: { day: string; spend: number | string }[], from: string, to: string): Point[] {
  const by = new Map<string, number>()
  for (const r of rows) by.set(r.day, (by.get(r.day) ?? 0) + Number(r.spend))
  return daysOf(from, to).map((x) => ({ x, y: by.has(x) ? by.get(x)! : null }))
}

/** Enquiries per creation day. Null when there is no CRM to count from; zero on a day the CRM has none. */
export function dailyEnquiries(daily: DailyFunnel[] | null, from: string, to: string): Point[] | null {
  if (!daily) return null
  const by = new Map(daily.map((d) => [String(d.day).slice(0, 10), Number(d.leads)]))
  return daysOf(from, to).map((x) => ({ x, y: by.get(x) ?? 0 }))
}

const asFunnel = (d: DailyFunnel): FunnelRow => ({ ...d, campaign_ref: null, ad_ref: null })

export interface WeekOutcomes { week: string; leads: number; qualified: number; booked: number; attended: number; won: number }

/** What became of the enquiries created in each week (enquiry cohort). */
export function weeklyOutcomes(daily: DailyFunnel[] | null, from: string, to: string): WeekOutcomes[] | null {
  if (!daily) return null
  return weeksOf(from, to).map((week) => {
    const o = sumOutcomes(daily.filter((d) => weekOf(String(d.day).slice(0, 10)) === week).map(asFunnel))
    return { week, leads: o.leads, qualified: o.qualified, booked: o.booked, attended: o.attended, won: o.won }
  })
}

export interface WeekCost {
  week: string
  spend: number
  /** Null when suppressed or undefined; `suppressed` says which. */
  cpl: number | null; cpql: number | null; cpb: number | null
  n: { leads: number; qualified: number; booked: number }
  suppressed: { cpl: boolean; cpql: boolean; cpb: boolean }
}

/**
 * Cost per enquiry, per qualified enquiry and per booked consultation, by
 * week: the week's spend (event date) over the enquiries created that week
 * (cohort). A cost is suppressed when its denominator is below `min`.
 */
export function weeklyCosts(rows: { day: string; spend: number | string }[], daily: DailyFunnel[] | null, from: string, to: string, min: number): WeekCost[] | null {
  if (!daily) return null
  const outcomes = weeklyOutcomes(daily, from, to)!
  return weeksOf(from, to).map((week, i) => {
    const spend = rows.filter((r) => r.day >= from && r.day <= to && weekOf(r.day) === week).reduce((n, r) => n + Number(r.spend), 0)
    const o = outcomes[i]
    const cost = (d: number) => (d < min ? null : div(spend, d))
    return {
      week, spend, n: { leads: o.leads, qualified: o.qualified, booked: o.booked },
      cpl: cost(o.leads), cpql: cost(o.qualified), cpb: cost(o.booked),
      suppressed: { cpl: o.leads < min, cpql: o.qualified < min, cpb: o.booked < min },
    }
  })
}

export interface Stage { label: string; value: number; ofPrevious: number | null; ofFirst: number | null }

/** One funnel for the period, each stage as a share of the one before and of the enquiries. */
export function funnelStages(o: Pick<Outcomes, 'leads' | 'contacted' | 'qualified' | 'booked' | 'attended' | 'won'>): Stage[] {
  const steps: [string, number][] = [['Enquiries', o.leads], ['Contacted', o.contacted], ['Qualified', o.qualified], ['Booked', o.booked], ['Attended', o.attended], ['Accepted treatment', o.won]]
  return steps.map(([label, value], i) => ({ label, value, ofPrevious: i ? div(value, steps[i - 1][1]) : null, ofFirst: i ? div(value, o.leads) : null }))
}

export interface Comparison { key: string; label: string; spend: number; n: number; value: number | null; small: boolean }

/**
 * Cost per qualified enquiry by concept (or any grouping). `n` is the number of
 * qualified enquiries it rests on; below `min` the bar is drawn muted and
 * labelled "too few to compare". Ordered by n, so the best-founded come first.
 */
export function compareGroups(groups: { key: string; label: string; spend: number; qualified: number }[], min: number): Comparison[] {
  return groups
    .map((g) => ({ key: g.key, label: g.label, spend: g.spend, n: g.qualified, value: div(g.spend, g.qualified), small: g.qualified < min }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
}

/** The enquiry counts by creation day. Null when the function refuses, fails or is not there yet: the chart then says the CRM is not available. */
export async function loadFunnelDaily(db: Db, organizationId: string, from: string, to: string): Promise<DailyFunnel[] | null> {
  const { data, error } = await db.rpc('mkt_funnel_daily', { p_org: organizationId, p_from: `${from}T00:00:00Z`, p_to: `${addDays(to, 1)}T00:00:00Z` })
  if (error) {
    console.error('[marketing] daily funnel counts not available', error.code)
    return null
  }
  return ((data ?? []) as DailyFunnel[]).map((d) => ({ ...d, day: String(d.day).slice(0, 10) }))
}

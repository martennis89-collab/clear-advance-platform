import type { FunnelRow, Performance } from './types'

/**
 * Every figure the Marketing OS shows, with what it is a share of.
 *
 * Two families of numbers meet here and are kept apart on purpose:
 *
 *   delivery   spend, impressions, clicks - what the ad platform reported for
 *              the days in the window (EVENT-DATE reporting)
 *   outcomes   enquiries and what became of them - counted from the CRM for
 *              leads CREATED in the window (LEAD-COHORT reporting)
 *
 * A cost-per-outcome divides one family by the other, which is honest only
 * when both cover the same window; `funnelMetrics` is always given both for
 * one window. An outcome can be recorded weeks after the lead arrived, so a
 * recent window under-counts late stages: `maturityNote` says so.
 *
 * A rate with a zero denominator is null, never 0 and never Infinity.
 */

export const div = (a: number, b: number): number | null => (b > 0 ? a / b : null)

export interface Delivery { spend: number; impressions: number; reach: number | null; clicks: number; landingViews: number | null; platformLeads: number | null }

export function sumDelivery(rows: Pick<Performance, 'spend' | 'impressions' | 'reach' | 'clicks' | 'landing_views' | 'platform_leads'>[]): Delivery {
  const nullableSum = (key: 'reach' | 'landing_views' | 'platform_leads') =>
    rows.some((r) => r[key] !== null && r[key] !== undefined) ? rows.reduce((n, r) => n + Number(r[key] ?? 0), 0) : null
  return {
    spend: rows.reduce((n, r) => n + Number(r.spend), 0),
    impressions: rows.reduce((n, r) => n + Number(r.impressions), 0),
    // Reach is not additive across days; a daily sum over-counts people. It is
    // carried only so a single-day or platform-total import can show it.
    reach: rows.length === 1 ? rows[0].reach : null,
    clicks: rows.reduce((n, r) => n + Number(r.clicks), 0),
    landingViews: nullableSum('landing_views'),
    platformLeads: nullableSum('platform_leads'),
  }
}

export interface Outcomes { leads: number; contacted: number; qualified: number; booked: number; attended: number; won: number; lost: number; salesCount: number; salesMinor: number; currency: string | null }

export function sumOutcomes(rows: FunnelRow[]): Outcomes {
  const n = (key: keyof FunnelRow) => rows.reduce((total, r) => total + Number(r[key] ?? 0), 0)
  return {
    leads: n('leads'), contacted: n('contacted'), qualified: n('qualified'), booked: n('booked'), attended: n('attended'),
    won: n('won'), lost: n('lost'), salesCount: n('sales_count'), salesMinor: n('sales_minor'),
    currency: rows.find((r) => r.currency)?.currency ?? null,
  }
}

export interface Metric { key: string; label: string; value: number | null; unit: 'money' | 'rate' | 'count'; of: string }

/** Definitions, in the words the screens and reports use. The denominator is part of the name. */
export const DEFINITIONS: Record<string, { label: string; of: string }> = {
  cpm: { label: 'CPM', of: 'spend per 1,000 impressions' },
  ctr: { label: 'CTR', of: 'clicks as a share of impressions' },
  cpc: { label: 'CPC', of: 'spend per click' },
  lp_conversion: { label: 'Landing page conversion', of: 'enquiries as a share of landing page views' },
  cpl: { label: 'Cost per enquiry', of: 'ad spend per enquiry in the CRM' },
  contact_rate: { label: 'Contact rate', of: 'contacted as a share of enquiries' },
  qualification_rate: { label: 'Qualification rate', of: 'qualified as a share of enquiries' },
  cpql: { label: 'Cost per qualified enquiry', of: 'ad spend per qualified enquiry' },
  booking_rate: { label: 'Enquiry-to-booking rate', of: 'booked consultations as a share of enquiries' },
  cpb: { label: 'Cost per booked consultation', of: 'ad spend per booked consultation' },
  attendance_rate: { label: 'Attendance rate', of: 'attended as a share of booked consultations' },
  cpa: { label: 'Cost per attended consultation', of: 'ad spend per attended consultation' },
  acceptance_rate: { label: 'Consultation-to-treatment rate', of: 'accepted treatments as a share of attended consultations' },
  start_rate: { label: 'Treatment start rate', of: 'accepted treatments as a share of enquiries' },
  cps_ads: { label: 'Advertising cost per treatment', of: 'ad spend per accepted treatment' },
  cps_total: { label: 'Total marketing cost per treatment', of: 'ad spend plus agency fees, per accepted treatment' },
  contracted: { label: 'Contracted treatment value', of: 'sum of sales recorded in the CRM (contracted, not collected)' },
}

export interface Fees { retainer: number; feePerBooking: number; other: number }

/**
 * The whole funnel for one window. `fees` are the agency's own charges for the
 * window; with them the "total marketing cost" figures exist, without them
 * they are null rather than quietly equal to ad spend.
 */
export function funnelMetrics(d: Delivery, o: Outcomes, fees?: Fees | null): Record<string, number | null> {
  const total = fees ? d.spend + fees.retainer + fees.other + fees.feePerBooking * o.booked : null
  return {
    spend: d.spend,
    impressions: d.impressions,
    clicks: d.clicks,
    cpm: d.impressions > 0 ? (d.spend / d.impressions) * 1000 : null,
    ctr: div(d.clicks, d.impressions),
    cpc: div(d.spend, d.clicks),
    lp_conversion: d.landingViews === null ? null : div(o.leads, d.landingViews),
    leads: o.leads,
    cpl: div(d.spend, o.leads),
    contact_rate: div(o.contacted, o.leads),
    qualification_rate: div(o.qualified, o.leads),
    cpql: div(d.spend, o.qualified),
    booked: o.booked,
    booking_rate: div(o.booked, o.leads),
    cpb: div(d.spend, o.booked),
    attended: o.attended,
    attendance_rate: div(o.attended, o.booked),
    cpa: div(d.spend, o.attended),
    won: o.won,
    acceptance_rate: div(o.won, o.attended),
    start_rate: div(o.won, o.leads),
    cps_ads: div(d.spend, o.won),
    total_cost: total,
    cps_total: total === null ? null : div(total, o.won),
    contracted: o.salesMinor / 100,
  }
}

/**
 * Late stages take weeks to be recorded. A window that ended recently will
 * show fewer attended consultations and treatments than it eventually has.
 */
export function maturityNote(periodTo: string, today: string): string | null {
  const days = Math.floor((Date.parse(today) - Date.parse(periodTo)) / 86_400_000)
  if (days >= 45) return null
  return `This period ended ${Math.max(days, 0)} day${days === 1 ? '' : 's'} ago. Bookings, attendance and treatment decisions for these enquiries are still being recorded, so the later stages will rise.`
}

export const fmtMoney = (value: number | null | undefined, currency = 'EUR'): string =>
  value === null || value === undefined || Number.isNaN(value)
    ? '—'
    : new Intl.NumberFormat('en-IE', { style: 'currency', currency, maximumFractionDigits: value >= 100 ? 0 : 2 }).format(value)

export const fmtRate = (value: number | null | undefined): string =>
  value === null || value === undefined || Number.isNaN(value) ? '—' : `${(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`

export const fmtCount = (value: number | null | undefined): string =>
  value === null || value === undefined || Number.isNaN(value) ? '—' : new Intl.NumberFormat('en-IE').format(Math.round(value))

/** The stage at which a funnel loses most against the configured floors, or null when nothing can be said. */
export function bottleneck(m: Record<string, number | null>, t: Record<string, number>): { stage: string; text: string } | null {
  const leads = m.leads ?? 0
  if (leads < (t.min_leads_for_quality ?? 10)) return null
  const checks: [string, number | null, number, string][] = [
    ['qualification', m.qualification_rate, t.low_qualification_rate, 'Few enquiries are qualifying. Review the message, the offer and the qualification step before judging the ads.'],
    ['booking', m.booking_rate, t.low_booking_rate, 'Enquiries are not becoming bookings. Look at speed and persistence of follow-up before changing creatives.'],
    ['attendance', m.attendance_rate, t.low_attendance_rate, 'Booked consultations are not being attended. Look at reminders and at what patients expect from the visit.'],
    ['acceptance', m.acceptance_rate, t.low_acceptance_rate, 'Attended consultations are not becoming treatments. Look at offer alignment, clinical suitability and the consultation itself.'],
  ]
  for (const [stage, value, floor, text] of checks) {
    if (value !== null && floor !== undefined && value < floor) return { stage, text }
  }
  return null
}

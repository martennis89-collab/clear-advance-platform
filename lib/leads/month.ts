import { zonedLocalToUtcIso } from '../datetime.ts'

/**
 * The leads list by calendar month, for the monthly accounting: which leads
 * came in during a month, and which of those were qualified.
 *
 * A month is the clinic's month, in the clinic's timezone: a lead that arrived
 * at 00:30 on the 1st in Sofia belongs to the new month, although it is still
 * the old one in UTC.
 *
 * "Qualified" here means the lead reached the Qualified stage at some point,
 * read from lead_status_history. A lead that was qualified and has since moved
 * on to Booked or Won still counts: it was a qualified lead. Filtering on the
 * current stage would silently drop exactly the leads that went best.
 *
 * One list, one count. Not a report: no totals by campaign, no rates, no export.
 */

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

/** 'YYYY-MM' as it stands, or null for anything else. */
export function parseMonth(value: string | undefined | null): string | null {
  return value && MONTH.test(value) ? value : null
}

/** The instants a month starts and ends (end exclusive) in a timezone. */
export function monthRange(month: string, timeZone: string): { from: string; to: string } | null {
  const m = MONTH.exec(month)
  if (!m) return null
  const year = Number(m[1]), mon = Number(m[2])
  const next = mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, '0')}`
  const from = zonedLocalToUtcIso(`${month}-01T00:00`, timeZone)
  const to = zonedLocalToUtcIso(`${next}-01T00:00`, timeZone)
  return from && to ? { from, to } : null
}

/** The month an instant falls in, in a timezone, as 'YYYY-MM'. */
export function monthOf(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(new Date(iso))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}`
}

/** The current month and the ones before it, newest first, for the picker. */
export function recentMonths(nowIso: string, timeZone: string, count = 24): string[] {
  const [y, m] = monthOf(nowIso, timeZone).split('-').map(Number)
  return Array.from({ length: count }, (_, i) => {
    const index = y * 12 + (m - 1) - i
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
  })
}

/** "ноември 2026" / "November 2026". */
export function monthLabel(month: string, locale: 'bg' | 'en'): string {
  const m = MONTH.exec(month)
  if (!m) return month
  // Midday on the 15th in UTC is the same month everywhere.
  const label = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', { timeZone: 'UTC', month: 'long', year: 'numeric' })
    .format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15, 12)))
  return label.replace(/\s*г\.$/, '')
}

/**
 * When each lead first reached Qualified, from its stage history. Leads that
 * never did are absent.
 */
export function firstQualifiedAt(history: ReadonlyArray<{ lead_id: string; to_status: string; created_at: string }>): Map<string, string> {
  const first = new Map<string, string>()
  for (const row of history) {
    if (row.to_status !== 'qualified') continue
    const known = first.get(row.lead_id)
    if (!known || row.created_at < known) first.set(row.lead_id, row.created_at)
  }
  return first
}

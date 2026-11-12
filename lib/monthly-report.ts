import { escapeHtml } from '@/lib/notify'
import { formatDay, money, monthName, reportLabels } from '@/lib/reporting/labels'
import { costPer, localDate, previousMonth, topCampaignByAttended, type Month, type MonthlyReport } from '@/lib/reporting/report'
import type { Organization } from '@/lib/types'

/**
 * The monthly outcome report email, sent once per client per month.
 *
 * Unlocked on 2026-11-12 (CLAUDE.md) as narrowly as the booking alert: one fixed
 * email, one recipient column, one schedule. It goes out on the 9th, the day
 * before Clear Advance invoices, so a clinic sees what the month produced before
 * the bill arrives. It is not a framework and has no per-client wording.
 *
 * Totals only. No patient appears in it - not a name, not a treatment - because
 * an email is forwarded, and a forwarded total harms nobody.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

// The 9th, with a week's grace: a missed run (an outage, a deploy) still sends
// that week, but a client connected on the 20th is not handed last month's
// report out of nowhere.
const FIRST_DAY = 9
const LAST_DAY = 15

export type OrgForReport = Pick<Organization, 'id' | 'slug' | 'name' | 'locale' | 'currency' | 'timezone' | 'report_email' | 'meta_ad_account_id'>

export interface ReportMail {
  subject: string
  html: string
  text: string
}

export function buildMonthlyReportEmail(args: {
  organization: Pick<Organization, 'slug' | 'name' | 'locale' | 'currency'>
  report: MonthlyReport
  asOf: string
  baseUrl: string
}): ReportMail {
  const { organization, report, asOf, baseUrl } = args
  const locale = organization.locale
  const L = reportLabels(locale)
  const en = locale === 'en'
  const t = (bg: string, english: string) => (en ? english : bg)
  const e = escapeHtml
  const total = report.total
  const month = monthName(report.month, locale)
  const link = `${baseUrl.replace(/\/$/, '')}/o/${organization.slug}/report?month=${report.month}`
  const spendText = total.spend.length
    ? total.spend.map((m) => money(m.minor, m.currency, locale)).join(' + ')
    : money(0, organization.currency, locale)

  const rows: Array<[string, string]> = [
    [L.spend, spendText],
    [L.leads, String(total.leads)],
    [L.qualified, String(total.qualified)],
    [L.booked, String(total.booked)],
    [L.attended, String(total.attended)],
    [L.won, String(total.won)],
    [L.revenue, money(total.revenue_minor, organization.currency, locale)],
  ]
  const perAttended = costPer(total, total.attended)
  if (perAttended !== null) rows.push([L.perAttended, money(perAttended, organization.currency, locale)])

  const top = topCampaignByAttended(report)
  const topLine = top
    ? t(
        `Най-много явили се пациенти: „${top.campaign_name ?? top.campaign_id}“ (${top.attended}).`,
        `Most attended patients: “${top.campaign_name ?? top.campaign_id}” (${top.attended}).`,
      )
    : null

  const heading = t(`Резултати от рекламите за ${month}`, `Advertising results for ${month}`)
  const note = L.cohortNote(formatDay(asOf, locale))
  const mismatch = report.currencyMismatch
    ? L.currencyMismatch([...new Set(total.spend.map((m) => m.currency))].join(', '), organization.currency)
    : null
  const open = t('Вижте целия отчет по кампании', 'See the full report by campaign')

  // "Label: value" lines, not a table, for the reason given in lib/booking-alert.ts.
  const lines = rows
    .map(([k, v]) => `<span style="color:#6b6d68">${e(k)}:</span> <strong>${e(v)}</strong>`)
    .join('<br>')
  const font = 'font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1b1c1a'
  const html =
    `<div lang="${en ? 'en' : 'bg'}" style="${font};max-width:560px">` +
    `<p style="font-size:17px;font-weight:bold;margin:0 0 10px">${e(heading)}</p>` +
    `<p style="margin:0 0 14px">${lines}</p>` +
    (topLine ? `<p style="margin:0 0 14px">${e(topLine)}</p>` : '') +
    (mismatch ? `<p style="margin:0 0 14px;color:#6b6d68;font-size:13px">${e(mismatch)}</p>` : '') +
    `<p style="margin:0 0 14px"><a href="${e(link)}">${e(open)}</a></p>` +
    `<p style="margin:0;color:#6b6d68;font-size:13px">${e(note)}</p>` +
    `</div>`

  const text = [
    heading,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    ...(topLine ? ['', topLine] : []),
    ...(mismatch ? ['', mismatch] : []),
    '',
    `${open}: ${link}`,
    '',
    note,
  ].join('\n')

  return {
    subject: `${t('Месечен отчет', 'Monthly report')} — ${month} — ${organization.name.replace(/[\r\n]+/g, ' ')}`,
    html,
    text,
  }
}

export type SendResult = 'sent' | 'skipped' | 'failed'

export async function sendReportMail(args: { organization: Pick<Organization, 'slug'>; to: string; mail: ReportMail }): Promise<SendResult> {
  // Sent from Clear Advance's own domain, so the same credential as the new-lead
  // alert (see lib/notify.ts for why it may differ from RESEND_API_KEY).
  const apiKey = process.env.NOTIFICATION_RESEND_API_KEY || process.env.RESEND_API_KEY
  const from = process.env.NOTIFICATION_FROM_EMAIL
  if (!apiKey || !from) {
    console.warn('[monthly-report] email not configured - skipping')
    return 'skipped'
  }
  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [args.to], ...args.mail }),
      signal: AbortSignal.timeout(8000),
    })
    if (!res.ok) {
      console.error('[monthly-report] Resend responded', res.status, { organization: args.organization.slug })
      return 'failed'
    }
    return 'sent'
  } catch (err) {
    console.error('[monthly-report] request failed', { organization: args.organization.slug }, err instanceof Error ? err.message : err)
    return 'failed'
  }
}

/**
 * Inserting the report_sends row is the claim: the primary key lets exactly one
 * run through for a client and month. `release` hands it back after a failed send.
 */
export interface ReportSendStore {
  claim(organizationId: string, month: Month, recipient: string): Promise<boolean>
  release(organizationId: string, month: Month): Promise<void>
}

export type ReportRunResult = 'sent' | 'not_due' | 'not_reporting' | 'no_recipient' | 'already_sent' | 'failed' | 'skipped'

export async function sendMonthlyReportIfDue(args: {
  store: ReportSendStore
  organization: OrgForReport
  now: Date
  loadReport: (month: Month) => Promise<MonthlyReport>
  baseUrl: string
  send?: typeof sendReportMail
}): Promise<ReportRunResult> {
  const { store, organization, now, loadReport, baseUrl, send = sendReportMail } = args
  if (!organization.meta_ad_account_id) return 'not_reporting'
  if (!organization.report_email) return 'no_recipient'

  const today = localDate(now, organization.timezone)
  const day = Number(today.slice(8, 10))
  if (day < FIRST_DAY || day > LAST_DAY) return 'not_due'

  const month = previousMonth(now, organization.timezone)
  if (!(await store.claim(organization.id, month, organization.report_email))) return 'already_sent'

  let result: SendResult
  try {
    const report = await loadReport(month)
    const mail = buildMonthlyReportEmail({ organization, report, asOf: today, baseUrl })
    result = await send({ organization, to: organization.report_email, mail })
  } catch (err) {
    console.error('[monthly-report] could not build the report', { organization: organization.slug }, err instanceof Error ? err.message : err)
    result = 'failed'
  }
  if (result === 'sent') return 'sent'

  // Not delivered (or not configured): the client has not seen it, so the claim
  // goes back and tomorrow's run tries again, until the window closes.
  await store.release(organization.id, month)
  return result
}

import Link from 'next/link'
import { OutcomeReportTable } from '@/components/OutcomeReportTable'
import { requireOrgMember } from '@/lib/auth'
import { formatDay, monthName, reportLabels } from '@/lib/reporting/labels'
import { currentMonth, loadMonthlyReport, localDate, parseMonth, previousMonth, shiftMonth } from '@/lib/reporting/report'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

/**
 * The monthly outcome report: spend to patients, by campaign.
 *
 * Read as the signed-in user, so RLS decides what is in it - the two report
 * functions are security invoker for exactly this reason.
 */
export default async function ReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>
  searchParams: Promise<{ month?: string }>
}) {
  const { org } = await params
  const { month: requested } = await searchParams
  const { organization } = await requireOrgMember(org)
  const locale = organization.locale
  const L = reportLabels(locale)

  const now = new Date()
  const latest = currentMonth(now, organization.timezone)
  const parsed = parseMonth(requested)
  // The current month is allowed (it is useful mid-month) but nothing after it.
  const month = parsed && parsed <= latest ? parsed : previousMonth(now, organization.timezone)

  if (!organization.meta_ad_account_id) {
    return (
      <section className="flex flex-col gap-4">
        <h1 className="text-lg font-medium tracking-tight">{L.title}</h1>
        <p className="text-sm text-[var(--color-muted)]">{L.notSetUp}</p>
      </section>
    )
  }

  const supabase = await createSupabaseServerClient()
  const [report, { data: lastSync }] = await Promise.all([
    loadMonthlyReport(supabase, organization, month),
    supabase
      .from('ad_spend_syncs')
      .select('finished_at')
      .eq('organization_id', organization.id)
      .eq('status', 'ok')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  const today = localDate(now, organization.timezone)
  const empty = report.lines.length === 0
  const spendCurrencies = [...new Set(report.total.spend.map((m) => m.currency))].join(', ')
  const base = `/o/${organization.slug}/report`

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-medium tracking-tight">
            {L.title} · <span className="capitalize">{monthName(month, locale)}</span>
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[var(--color-muted)]">{L.cohortNote(formatDay(today, locale))}</p>
        </div>
        <div className="flex gap-4 text-sm">
          <Link href={`${base}?month=${shiftMonth(month, -1)}`} className="underline underline-offset-4">{L.previous}</Link>
          {month < latest ? (
            <Link href={`${base}?month=${shiftMonth(month, 1)}`} className="underline underline-offset-4">{L.next}</Link>
          ) : null}
        </div>
      </div>

      {report.currencyMismatch ? (
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
          {L.currencyMismatch(spendCurrencies, report.currency)}
        </p>
      ) : null}

      {empty ? (
        <p className="text-sm text-[var(--color-muted)]">{L.empty}</p>
      ) : (
        <OutcomeReportTable report={report} locale={locale} />
      )}

      {report.returnOnSpend !== null ? (
        <p className="text-sm">
          {L.returnOnSpend}: <strong className="tabular-nums">{report.returnOnSpend.toFixed(2)}</strong>
          <span className="block text-xs text-[var(--color-muted)]">{L.returnOnSpendHint}</span>
        </p>
      ) : null}

      {lastSync?.finished_at ? (
        <p className="text-xs text-[var(--color-muted)]">
          {locale === 'en' ? 'Spend last updated from Meta: ' : 'Разходът е обновен от Meta на '}
          {new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'bg-BG', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: organization.timezone,
          }).format(new Date(lastSync.finished_at))}
        </p>
      ) : null}
    </section>
  )
}

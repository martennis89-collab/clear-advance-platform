import { money, reportLabels } from '@/lib/reporting/labels'
import { costPer, type MonthlyReport, type ReportLine } from '@/lib/reporting/report'

/**
 * One table: what each campaign cost and how far its enquiries got. No charts,
 * filters or exports (CLAUDE.md, 2026-11-12) - the point is the row a clinic
 * cannot get anywhere else, not a dashboard.
 */
export function OutcomeReportTable({ report, locale }: { report: MonthlyReport; locale: 'bg' | 'en' }) {
  const L = reportLabels(locale)
  const currency = report.currency
  const spendCell = (line: ReportLine) =>
    line.spend.length ? line.spend.map((m) => money(m.minor, m.currency, locale)).join(' + ') : '—'
  const cost = (line: ReportLine, count: number) => money(costPer(line, count), currency, locale)

  const cells = (line: ReportLine) => [
    spendCell(line),
    line.leads,
    line.qualified,
    line.booked,
    line.attended,
    line.won,
    money(line.revenue_minor, currency, locale),
    cost(line, line.leads),
    cost(line, line.booked),
    cost(line, line.attended),
  ]

  const headers = [L.spend, L.leads, L.qualified, L.booked, L.attended, L.won, L.revenue, L.perLead, L.perBooked, L.perAttended]
  const num = 'px-3 py-3 text-right tabular-nums whitespace-nowrap'

  return (
    <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
      <table className="w-full min-w-[60rem] border-collapse text-sm">
        <thead>
          <tr className="border-b border-[var(--color-line)] text-xs uppercase tracking-wide text-[var(--color-muted)]">
            <th className="px-3 py-3 text-left font-medium">{L.campaign}</th>
            {headers.map((h) => (
              <th key={h} className="px-3 py-3 text-right font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.lines.map((line) => (
            <tr key={line.campaign_id ?? 'none'} className="border-b border-[var(--color-line)]">
              <td className="max-w-[18rem] px-3 py-3">
                {line.campaign_id === null ? (
                  <span title={L.noCampaignHint} className="text-[var(--color-muted)]">{L.noCampaign}</span>
                ) : (
                  <span className="block truncate" title={line.campaign_id}>{line.campaign_name ?? line.campaign_id}</span>
                )}
              </td>
              {cells(line).map((value, i) => (
                <td key={i} className={num}>{value}</td>
              ))}
            </tr>
          ))}
          <tr className="font-medium">
            <td className="px-3 py-3">{L.total}</td>
            {cells(report.total).map((value, i) => (
              <td key={i} className={num}>{value}</td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

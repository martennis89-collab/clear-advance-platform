/**
 * A clinic's newsletter report for one period, from what was recorded.
 *
 * Every figure here is counted from delivery rows and provider events that
 * exist. Nothing is estimated, and where there is nothing to divide by the
 * rate is "no data". Newsletter figures only: nothing here reads appointments
 * or treatments, and nothing claims an e-mail caused one.
 *
 * Read through the caller's own client, so row level security scopes it to
 * the clinic.
 */
import { topicLabel } from './content'
import { MIN_COHORT, growth, previousRange, totals, weeklyTrend, within, type DateRange, type DeliveryRow, type Growth, type IssueRow, type Locale, type Totals } from './domain'
import { listIssues, listSubscribers, must, type Db } from './service'

export interface IssueReport {
  issue: Pick<IssueRow, 'id' | 'number' | 'title' | 'subject' | 'topic' | 'sent_at' | 'version'>
  totals: Totals
  excluded: number
}

export interface TopicReport {
  topic: string
  label: string
  issues: number
  totals: Totals
  /** False when too few people received it for a comparison to mean anything. */
  comparable: boolean
}

export interface Report {
  range: DateRange
  subscribedNow: number
  reviewNow: number
  issuesSent: number
  issuesScheduled: number
  totals: Totals
  previous: Totals
  growth: Growth
  previousGrowth: Growth
  issues: IssueReport[]
  topics: TopicReport[]
  trend: ReturnType<typeof weeklyTrend>
  best: IssueReport | null
  clickTracking: boolean
}

export async function clinicReport(
  db: Db,
  org: { id: string; timezone: string },
  range: DateRange,
  o: { issueId?: string; topic?: string; clickTracking: boolean; locale: Locale },
): Promise<Report> {
  const previous = previousRange(range)
  const [issues, subscribers, deliveryRows, permissionRows, suppressionRows, decisionRows] = await Promise.all([
    listIssues(db, org.id),
    listSubscribers(db, org.id),
    must<DeliveryRow[]>(db.from('newsletter_deliveries').select('*').eq('organization_id', org.id).gte('queued_at', previous.from).lt('queued_at', range.to).limit(20000), 'delivery read'),
    must<{ subscriber_id: string; event_type: string; occurred_at: string; source: string }[]>(db.from('newsletter_permission_events').select('*').eq('organization_id', org.id).gte('occurred_at', previous.from).lt('occurred_at', range.to).limit(20000), 'permission read'),
    must<{ reason: string; created_at: string }[]>(db.from('newsletter_suppressions').select('*').eq('organization_id', org.id).gte('created_at', previous.from).lt('created_at', range.to).limit(20000), 'suppression read'),
    must<{ issue_id: string; eligible: boolean }[]>(db.from('newsletter_recipient_decisions').select('*').eq('organization_id', org.id).eq('eligible', false).limit(20000), 'decision read'),
  ])

  const wanted = new Set(issues.filter((i) => (!o.issueId || i.id === o.issueId) && (!o.topic || i.topic === o.topic)).map((i) => i.id))
  const all = (deliveryRows ?? []).filter((d) => wanted.has(d.issue_id))
  const now = all.filter((d) => within(d.queued_at, range))
  const before = all.filter((d) => within(d.queued_at, previous))
  const track = { clickTracking: o.clickTracking }

  const excludedBy = new Map<string, number>()
  for (const d of decisionRows ?? []) excludedBy.set(d.issue_id, (excludedBy.get(d.issue_id) ?? 0) + 1)

  const perIssue: IssueReport[] = issues
    .filter((i) => wanted.has(i.id) && now.some((d) => d.issue_id === i.id))
    .map((i) => ({ issue: i, totals: totals(now.filter((d) => d.issue_id === i.id), track), excluded: excludedBy.get(i.id) ?? 0 }))
    .sort((a, b) => (b.issue.sent_at ?? '').localeCompare(a.issue.sent_at ?? ''))

  const topicOf = new Map(issues.map((i) => [i.id, i.topic]))
  const topics: TopicReport[] = [...new Set(perIssue.map((r) => r.issue.topic))].map((topic) => {
    const t = totals(now.filter((d) => topicOf.get(d.issue_id) === topic), track)
    return { topic, label: topicLabel(topic, o.locale), issues: perIssue.filter((r) => r.issue.topic === topic).length, totals: t, comparable: t.delivered >= MIN_COHORT }
  })

  // "Best" needs something to rank by and enough people for the ranking to mean something.
  const rankable = perIssue.filter((r) => r.totals.delivered >= MIN_COHORT)
  const best =
    rankable.sort((a, b) =>
      o.clickTracking ? (b.totals.clickRate?.pct ?? -1) - (a.totals.clickRate?.pct ?? -1) : (b.totals.deliveryRate.pct ?? -1) - (a.totals.deliveryRate.pct ?? -1),
    )[0] ?? null

  return {
    range,
    subscribedNow: subscribers.filter((s) => s.status === 'subscribed').length,
    reviewNow: subscribers.filter((s) => s.status === 'review_required').length,
    issuesSent: issues.filter((i) => wanted.has(i.id) && i.status === 'sent' && within(i.sent_at, range)).length,
    issuesScheduled: issues.filter((i) => wanted.has(i.id) && i.status === 'scheduled').length,
    totals: totals(now, track),
    previous: totals(before, track),
    growth: growth(permissionRows ?? [], suppressionRows ?? [], range),
    previousGrowth: growth(permissionRows ?? [], suppressionRows ?? [], previous),
    issues: perIssue,
    topics,
    trend: weeklyTrend(now, range, org.timezone),
    best,
    clickTracking: o.clickTracking,
  }
}

const cell = (value: unknown): string => {
  const text = value === null || value === undefined ? '' : String(value)
  // A leading =, +, - or @ would be run as a formula by a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}
export const csv = (rows: unknown[][]): string => rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'

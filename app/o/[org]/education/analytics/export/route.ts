import { NextResponse, type NextRequest } from 'next/server'
import { educationContext } from '@/lib/newsletter/access'
import { clinicReport, csv } from '@/lib/newsletter/analytics'
import { METRIC_DEFINITIONS, dateRange } from '@/lib/newsletter/domain'
import { audit } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/**
 * The analytics screen as a file: totals and one row per issue, with the
 * period, the moment it was calculated and what each column means. Counts
 * only - no address and no name is in it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  if (!c.settings?.enabled || !c.canWork) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const p = req.nextUrl.searchParams
  const q = { days: p.get('days') ?? undefined, from: p.get('from') ?? undefined, to: p.get('to') ?? undefined }
  const now = new Date().toISOString()
  const range = dateRange(now, c.organization.timezone, q)
  const locale = c.organization.locale
  const r = await clinicReport(c.db, c.organization, range, { issueId: p.get('issue') || undefined, topic: p.get('topic') || undefined, clickTracking: !!c.settings.click_tracking, locale })

  const pct = (rate: { pct: number | null } | null) => (rate?.pct ?? '')
  const body = csv([
    ['clinic', c.organization.name],
    ['period_from_utc', range.from],
    ['period_to_utc_exclusive', range.to],
    ['timezone', c.organization.timezone],
    ['calculated_at_utc', now],
    ['click_tracking', r.clickTracking ? 'on' : 'off'],
    [],
    ['subscribers_with_permission_now', r.subscribedNow],
    ['new_subscribers', r.growth.added],
    ...Object.entries(r.growth.bySource).map(([source, count]) => [`new_subscribers_source_${source}`, count]),
    ['unsubscribes', r.growth.unsubscribed],
    ['stopped_for_bounce', r.growth.bounced],
    ['stopped_for_complaint', r.growth.complained],
    ['net_change', r.growth.net],
    [],
    ['issue_number', 'issue_title', 'topic', 'sent_at_utc', 'version', 'intended', 'excluded', 'attempted', 'accepted_by_provider', 'delivered', 'delivered_pct_of_accepted', 'unique_clickers', 'ctr_pct_of_delivered', 'unsubscribes', 'bounced', 'complaints', 'failed', 'people_with_an_open_unreliable'],
    ...r.issues.map((row) => [
      row.issue.number, row.issue.title, row.issue.topic, row.issue.sent_at, row.issue.version, row.totals.intended, row.excluded, row.totals.attempted, row.totals.accepted, row.totals.delivered,
      pct(row.totals.deliveryRate), row.totals.clickers ?? '', pct(row.totals.clickRate), row.totals.unsubscribed, row.totals.bounced, row.totals.complained, row.totals.failed, row.totals.openers,
    ]),
    [],
    ['definitions'],
    ...METRIC_DEFINITIONS.map((d) => [d.label[locale], d.text[locale]]),
  ])
  await audit(c.db, c.organization.id, { userId: c.session.id, source: c.isAgency ? 'agency' : 'staff' }, 'analytics.exported', 'report', null, { issues: r.issues.length })

  return new NextResponse(`﻿${body}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="newsletter-analytics-${c.organization.slug}-${now.slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}

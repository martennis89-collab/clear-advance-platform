import { NextResponse, type NextRequest } from 'next/server'
import { educationContext } from '@/lib/newsletter/access'
import { csv } from '@/lib/newsletter/analytics'
import type { DeliveryRow } from '@/lib/newsletter/domain'
import { audit, listIssues } from '@/lib/newsletter/service'

export const dynamic = 'force-dynamic'

/**
 * A clinic's delivery record as a file, for its own audit.
 *
 * Read through the signed-in person's own client, so row level security
 * decides what is in it: this clinic's rows and nobody else's. It carries
 * addresses, so it is for staff, not viewers, and the download is written to
 * the audit trail. No message text.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ org: string }> }) {
  const { org } = await params
  const c = await educationContext(org)
  if (!c.settings?.enabled || !c.canWork) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const issueId = req.nextUrl.searchParams.get('issue') ?? ''

  let query = c.db.from('newsletter_deliveries').select('*').eq('organization_id', c.organization.id)
  if (issueId) query = query.eq('issue_id', issueId)
  const { data } = await query.order('queued_at', { ascending: false }).limit(20000)
  const rows = (data ?? []) as DeliveryRow[]
  const issues = new Map((await listIssues(c.db, c.organization.id)).map((i) => [i.id, i]))

  const body = csv([
    ['issue_number', 'issue_title', 'issue_version', 'recipient', 'from', 'state', 'accepted_by_provider_at', 'delivered_at', 'bounced_at', 'complained_at', 'unsubscribed_at', 'attempts', 'failure_code'],
    ...rows.map((d) => [issues.get(d.issue_id)?.number ?? '', issues.get(d.issue_id)?.title ?? '', d.issue_version, d.to_address ?? '', d.from_address, d.status, d.accepted_at, d.delivered_at, d.bounced_at, d.complained_at, d.unsubscribed_at, d.attempts, d.failure]),
  ])
  await audit(c.db, c.organization.id, { userId: c.session.id, source: c.isAgency ? 'agency' : 'staff' }, 'activity.exported', 'issue', issueId || null, { rows: rows.length })

  return new NextResponse(`﻿${body}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="newsletter-activity-${c.organization.slug}-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}

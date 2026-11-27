import { NextResponse, type NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { toCsv } from '@/lib/marketing/csv'
import { DEFINITIONS } from '@/lib/marketing/metrics'
import type { Report } from '@/lib/marketing/types'
import { UUID } from '../../../campaigns/plan'
import { readContent, type ReportRow } from '../../build'

export const dynamic = 'force-dynamic'

/**
 * A report's figures as a CSV file, for the person who wants them in a
 * spreadsheet. The frozen snapshot is what is exported, so the file matches
 * the report. Aggregate figures only. The team's internal notes are not in it.
 * Someone who is not marketing staff gets a 404 and no hint.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new NextResponse(null, { status: 404 })
  const { id } = await params
  if (!UUID.test(id)) return new NextResponse(null, { status: 404 })
  const { data, error } = await context.db.from('mkt_reports').select('*').eq('id', id).maybeSingle()
  const report = data as unknown as Report | null
  const content = report ? readContent(report.content) : null
  if (error || !report || !content) return new NextResponse(null, { status: 404 })

  const na = (v: number | null | undefined) => (v === null || v === undefined ? 'not available' : Math.round(v * 10000) / 10000)
  const rows: (string | number | null)[][] = [
    ['Report', report.title],
    ['Client', content.client?.name ?? 'All clients (internal)'],
    ['Period', `${content.period.from} to ${content.period.to}`],
    ['Status', report.status],
    ['Data as of', content.generated_at],
    ['Latest day of delivery data', content.latest_day ?? 'none'],
    ['Delivery data sources', content.sources.join(' + ') || 'none'],
    ['Reporting basis', 'Delivery by event date; outcomes by enquiry cohort (enquiries created in the period)'],
    ...content.warnings.map((w) => ['Note', w]),
    ...(content.maturity ? [['Note', content.maturity]] : []),
    [],
  ]
  if (content.scope === 'client') {
    const money = content.client?.currency ?? ''
    const metric = (key: string, unit: string): (string | number)[] => [DEFINITIONS[key]?.label ?? key, na(content.metrics[key]), unit, DEFINITIONS[key]?.of ?? '']
    rows.push(
      ['Figure', 'Value', 'Unit', 'What it is'],
      ['Ad spend', na(content.metrics.spend), money, 'paid to the ad platform; agency fees not included'],
      ['Impressions', na(content.metrics.impressions), 'count', ''],
      ['Clicks', na(content.metrics.clicks), 'count', ''],
      metric('cpm', money), metric('ctr', 'share'), metric('cpc', money), metric('lp_conversion', 'share'),
      ['Enquiries', na(content.metrics.leads), 'count', 'enquiries in the CRM created in the period'],
      metric('cpl', money), metric('contact_rate', 'share'), metric('qualification_rate', 'share'), metric('cpql', money),
      ['Bookings', na(content.metrics.booked), 'count', 'consultations booked'],
      metric('booking_rate', 'share'), metric('cpb', money),
      ['Attended', na(content.metrics.attended), 'count', 'consultations attended'],
      metric('attendance_rate', 'share'), metric('cpa', money),
      ['Accepted treatments', na(content.metrics.won), 'count', ''],
      metric('acceptance_rate', 'share'), metric('cps_ads', money),
      [`${DEFINITIONS.cps_total.label}${content.fees.included && !content.fees.confirmed ? ' (unconfirmed terms)' : ''}`, content.fees.included ? na(content.metrics.cps_total) : 'not available', money, DEFINITIONS.cps_total.of],
      [DEFINITIONS.contracted.label, na(content.metrics.contracted), content.outcomes?.currency ?? money, DEFINITIONS.contracted.of],
      ['Unattributed enquiries: no identifier', na(content.unattributed?.no_identifier), 'count', 'not assigned to any campaign'],
      ['Unattributed enquiries: unknown identifier', na(content.unattributed?.unknown_identifier), 'count', 'not assigned to any campaign'],
      [],
    )
  }
  const table = (title: string, list: ReportRow[], extra?: (r: ReportRow) => string) => {
    if (!list.length) return
    rows.push([title], ['Name', 'Detail', 'Source', 'Spend', 'Impressions', 'Clicks', 'Enquiries', 'Qualified', 'Booked', 'Attended', 'Accepted', ...(extra ? ['Currency'] : [])])
    for (const r of list) rows.push([r.name, r.detail, r.sources.join(' + ') || 'none', r.spend, r.impressions, r.clicks, na(r.leads), na(r.qualified), na(r.booked), na(r.attended), na(r.won), ...(extra ? [extra(r)] : [])])
    rows.push([])
  }
  table('By client', content.clients, (r) => (r as ReportRow & { currency?: string }).currency ?? '')
  table('By campaign (matched enquiries only)', content.campaigns)
  table('By creative concept (matched enquiries only)', content.creatives)
  if (content.experiments.length) {
    rows.push(['Experiments completed in the period'], ['Title', 'Category', 'Design', 'Evidence status', 'Confidence', 'Learning'])
    for (const e of content.experiments) rows.push([e.title, e.category, e.design, e.evidence_status, e.confidence, e.learning])
  }

  const filename = `report-${(content.client?.code ?? 'internal').toLowerCase()}-${content.period.from}-${content.period.to}.csv`
  // The byte-order mark is for Excel, which otherwise reads Cyrillic names as Latin-1.
  return new NextResponse(`﻿${toCsv(rows)}`, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' },
  })
}

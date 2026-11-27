import { NextResponse, type NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { ReportPdfError, publicCommentary, renderReportPdf } from '@/lib/marketing/pdf/report'
import { log } from '@/lib/marketing/service'
import type { Report } from '@/lib/marketing/types'
import { UUID } from '../../../campaigns/plan'
import { readContent } from '../../build'

export const dynamic = 'force-dynamic'

/**
 * A client report as a PDF file. Drawn from the report's frozen figures and
 * its client-facing commentary only: `publicCommentary` leaves the internal
 * notes behind before the generator is called. Anything not approved carries
 * "DRAFT - not approved" on every page. Someone who is not marketing staff
 * gets a 404 and no hint.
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

  try {
    const bytes = await renderReportPdf({
      title: report.title, status: report.status, content,
      commentary: publicCommentary(report.commentary),
      generatedOn: new Date().toISOString().slice(0, 10),
    })
    if (context.can('write')) await log(context.db, 'report.pdf_downloaded', { type: 'report', id: report.id, clientId: report.client_id }, { status: report.status })
    const filename = `report-${(content.client?.code ?? 'internal').toLowerCase()}-${content.period.from}-${content.period.to}${report.status === 'approved' ? '' : '-draft'}.pdf`
    return new NextResponse(Buffer.from(bytes), {
      headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' },
    })
  } catch (err) {
    if (err instanceof ReportPdfError) return new NextResponse(err.message, { status: 422, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    console.error('[marketing] report pdf failed', err instanceof Error ? err.message : err)
    return new NextResponse('The PDF could not be produced.', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
}

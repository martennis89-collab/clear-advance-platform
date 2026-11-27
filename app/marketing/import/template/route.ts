import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { toCsv } from '@/lib/marketing/csv'
import { IMPORT_KINDS, templateRows, type ImportKind } from '@/lib/marketing/imports'
import { writeXlsx } from '@/lib/marketing/xlsx'

export const dynamic = 'force-dynamic'

/**
 * A blank file for an import: the header row it reads and two example rows
 * that are plainly fictional (EXAMPLE, "(fictional)", example.com), so that a
 * template filled in and imported by mistake cannot pass for a real record.
 * Someone who is not marketing staff gets a 404, as the pages give.
 */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })
  const kind = IMPORT_KINDS.find((k) => k === request.nextUrl.searchParams.get('kind')) as ImportKind | undefined
  const format = request.nextUrl.searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv'
  if (!kind) return new Response('Not found', { status: 404 })
  const rows = templateRows(kind)
  const name = `clearadvance-${kind}-template.${format}`
  if (format === 'xlsx') {
    return new Response(Buffer.from(writeXlsx(rows, `${kind} template`)), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${name}"`,
        'Cache-Control': 'no-store',
      },
    })
  }
  // The byte-order mark is for Excel, which otherwise reads the Bulgarian example text as Latin-1.
  return new Response(`﻿${toCsv(rows)}`, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' },
  })
}

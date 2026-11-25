import type { NextRequest } from 'next/server'
import { getMarketingContext } from '@/lib/marketing/access'
import { toCsv } from '@/lib/marketing/csv'
import { loadMatrix } from '@/lib/marketing/matrix'
import { log } from '@/lib/marketing/service'
import { APPLICABILITY_LABELS, EVIDENCE_LABELS, OPERATIONAL_LABELS } from '@/lib/marketing/types'
import { applyFilters, cellMatches, readFilters, type MatrixQuery } from '../filters'

export const dynamic = 'force-dynamic'

/**
 * The coverage matrix as a file: one row per concept and client, with the same
 * filters as the page. It holds what the page shows and nothing more - codes,
 * titles, the three statuses and counts. No patient is in the matrix, so none
 * is in the export.
 *
 * Anyone who is not marketing staff gets a 404, as the pages give.
 */
export async function GET(request: NextRequest) {
  const context = await getMarketingContext()
  if (typeof context === 'string') return new Response('Not found', { status: 404 })

  const f = readFilters(Object.fromEntries(request.nextUrl.searchParams) as MatrixQuery)
  const { treatment, columns, angles } = applyFilters(await loadMatrix(context.db), f)

  const rows: (string | number | null)[][] = [[
    'treatment', 'client_code', 'client', 'angle_code', 'angle', 'concept_code', 'concept',
    'operational_status', 'evidence_status', 'applicability', 'applicability_reason', 'status_set_by_hand', 'manual_reason',
    'creatives', 'ads_delivering', 'running_experiments', 'completed_experiments', 'last_tested',
  ]]
  if (treatment) {
    // A concept that serves two angles is one row per client, under its primary angle where that angle is shown.
    const seen = new Map<string, (string | number | null)[]>()
    for (const { angle, concepts } of angles) {
      for (const c of concepts) {
        for (const col of columns) {
          const cell = c.cells[col.client.id]
          if (!cell || (f.onCells && !cellMatches(cell, f))) continue
          const key = `${c.concept.id}:${col.client.id}`
          if (seen.has(key) && !c.primary) continue
          seen.set(key, [
            treatment.treatment.code, col.client.code, col.client.name, angle.angle.code, angle.angle.title, c.concept.code, c.concept.title,
            OPERATIONAL_LABELS[cell.operational], EVIDENCE_LABELS[cell.evidence], APPLICABILITY_LABELS[cell.applicability], cell.applicabilityReason,
            cell.manual.operational || cell.manual.evidence ? 'yes' : 'no', cell.manual.reason,
            cell.creatives, cell.activeAds, cell.runningExperiments, cell.completedExperiments, cell.lastTested?.slice(0, 10) ?? null,
          ])
        }
      }
    }
    rows.push(...seen.values())
  }

  // The audit table takes rows only from people who may write; a read-only reviewer's download is not recorded.
  if (context.can('write')) await log(context.db, 'matrix.exported', {}, { treatment: treatment?.treatment.code ?? null, rows: rows.length - 1 })
  const name = `coverage-matrix-${(treatment?.treatment.code ?? 'empty').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`
  return new Response(`﻿${toCsv(rows)}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  })
}

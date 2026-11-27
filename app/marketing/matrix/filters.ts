import type { Matrix, MatrixAngle, MatrixColumn, MatrixConcept, MatrixTreatment } from '@/lib/marketing/matrix'
import type { CellSummary } from '@/lib/marketing/status'
import { APPLICABILITY, EVIDENCE, OPERATIONAL } from '@/lib/marketing/types'

/**
 * The matrix's filters, read once from the URL and applied the same way by
 * the page and by the CSV export, so a download is exactly what was on screen.
 *
 * A filter on a status is a question about a cell (one concept for one
 * client). A concept row is kept when at least one of the shown clients' cells
 * answers yes; an angle is kept when one of its concepts is.
 */

export interface MatrixQuery {
  treatment?: string; client?: string; op?: string; ev?: string; app?: string; awareness?: string; persona?: string
  q?: string; concepts?: string; view?: string; open?: string; error?: string; ok?: string
}

export const VIEWS: [string, string, string][] = [
  ['untested', 'Untested', 'Evidence is untested and the concept is not ruled out for the client'],
  ['planned', 'Planned', 'In the plan, nothing made yet'],
  ['in_production', 'In production', 'From brief created to ready to publish'],
  ['testing', 'Testing now', 'An ad is published with delivery observed, or an experiment is running'],
  ['never_tested', 'Never tested', 'No experiment has run or been evaluated, and the concept is not ruled out for the client'],
  ['awaiting_approval', 'Awaiting approval', 'A creative has been sent for review and is not approved yet'],
  ['needs_more_data', 'Needs more data', 'Evidence is insufficient data or inconclusive'],
  ['produce_next', 'Produce next', 'Applicable to the client and not planned; angles in priority order'],
  ['promising', 'Promising', 'Evidence is promising'],
  ['validated', 'Validated', 'Evidence is validated'],
  ['unsuccessful', 'Unsuccessful', 'Evidence is unsuccessful'],
  ['inconclusive', 'Inconclusive', 'Evidence is inconclusive'],
  ['not_applicable', 'Not applicable', 'Ruled out for the client'],
  ['needs_retesting', 'Needs retesting', 'A good result that has gone stale'],
]

const PRODUCTION = ['brief_created', 'in_production', 'awaiting_review', 'approved', 'ready_to_publish']

const VIEW_TEST: Record<string, (c: CellSummary) => boolean> = {
  untested: (c) => c.evidence === 'untested' && c.applicability !== 'not_applicable',
  planned: (c) => c.operational === 'planned',
  in_production: (c) => PRODUCTION.includes(c.operational),
  // Delivery observed is testing whether or not an experiment was written down; a running experiment is testing whether or not delivery is on file yet.
  testing: (c) => c.operational === 'active_delivery' || c.runningExperiments > 0,
  never_tested: (c) => c.applicability !== 'not_applicable' && c.completedExperiments === 0 && c.runningExperiments === 0 && c.evidence === 'untested',
  awaiting_approval: (c) => c.operational === 'awaiting_review',
  needs_more_data: (c) => c.evidence === 'insufficient_data' || c.evidence === 'inconclusive',
  // "Requires review" is not ready to produce: a fact it depends on is unverified. Angles already come in priority order from loadMatrix.
  produce_next: (c) => c.applicability === 'applicable' && c.operational === 'not_planned',
  promising: (c) => c.evidence === 'promising',
  validated: (c) => c.evidence === 'validated',
  unsuccessful: (c) => c.evidence === 'unsuccessful',
  inconclusive: (c) => c.evidence === 'inconclusive',
  not_applicable: (c) => c.applicability === 'not_applicable',
  needs_retesting: (c) => c.evidence === 'needs_retesting',
}

export interface Filters {
  treatment: string; client: string; op: string; ev: string; app: string; awareness: number | null; persona: string; q: string; view: string
  /** True when a filter asks about cells, so a non-matching cell in a shown row is worth dimming. */
  onCells: boolean
  /** True when any filter narrows the concept rows, so matching angles open by themselves. */
  narrows: boolean
}

/** A query value as one string. A repeated parameter arrives as an array whatever the type says; the first is taken. */
export const str = (value: unknown): string => (Array.isArray(value) ? String(value[0] ?? '') : typeof value === 'string' ? value : '')

const among = (value: unknown, allowed: readonly string[]): string => (allowed.includes(str(value)) ? str(value) : '')

export function readFilters(q: MatrixQuery): Filters {
  const level = Number(str(q.awareness))
  const f = {
    treatment: str(q.treatment).toUpperCase().trim(),
    client: str(q.client).toUpperCase().trim(),
    op: among(q.op, OPERATIONAL), ev: among(q.ev, EVIDENCE), app: among(q.app, APPLICABILITY),
    awareness: Number.isInteger(level) && level >= 1 && level <= 5 ? level : null,
    persona: str(q.persona).trim(),
    q: str(q.q).trim().slice(0, 100),
    view: among(q.view, VIEWS.map(([key]) => key)),
  }
  const onCells = Boolean(f.op || f.ev || f.app || f.view)
  return { ...f, onCells, narrows: onCells || Boolean(f.awareness || f.persona || f.q) }
}

export function cellMatches(cell: CellSummary | undefined, f: Filters): boolean {
  if (!cell) return false
  if (f.op && cell.operational !== f.op) return false
  if (f.ev && cell.evidence !== f.ev) return false
  if (f.app && cell.applicability !== f.app) return false
  if (f.view && !VIEW_TEST[f.view](cell)) return false
  return true
}

export interface Filtered {
  /** Treatments that have at least one client, for the switcher. */
  treatments: MatrixTreatment[]
  treatment: MatrixTreatment | null
  columns: MatrixColumn[]
  angles: { angle: MatrixAngle; concepts: MatrixConcept[]; titleHit: boolean }[]
}

export function applyFilters(matrix: Matrix, f: Filters): Filtered {
  const treatment = matrix.treatments.find((t) => t.treatment.code === f.treatment) ?? matrix.treatments[0] ?? null
  if (!treatment) return { treatments: matrix.treatments, treatment: null, columns: [], angles: [] }
  const columns = treatment.columns.filter((c) => !f.client || c.client.code === f.client)
  const needle = f.q.toLowerCase()
  const has = (...parts: (string | null | undefined)[]) => parts.some((p) => p?.toLowerCase().includes(needle))

  const angles = treatment.angles.map((angle) => {
    const titleHit = !needle || has(angle.angle.code, angle.angle.title)
    const concepts = angle.concepts.filter((c) => {
      if (!columns.some((col) => c.cells[col.client.id])) return false
      if (f.awareness && !c.concept.awareness.includes(f.awareness)) return false
      if (f.persona && !c.concept.personas.includes(f.persona)) return false
      // A search that names the angle keeps all its concepts; otherwise the concept itself must match.
      if (needle && !titleHit && !has(c.concept.code, c.concept.title, c.concept.idea)) return false
      if (f.onCells && !columns.some((col) => cellMatches(c.cells[col.client.id], f))) return false
      return true
    })
    return { angle, concepts, titleHit }
  }).filter((a) => {
    if (a.concepts.length) return true
    // An angle with no concept left is still worth a row when nothing asked about concepts: it shows a gap.
    if (f.onCells || f.persona) return false
    if (f.awareness && !a.angle.angle.awareness.includes(f.awareness)) return false
    return a.titleHit
  })
  return { treatments: matrix.treatments, treatment, columns, angles }
}

/** The quick links at the top of the matrix: one preset view per client, as a URL. */
export const QUICK_VIEWS: [string, string][] = [
  ['testing', 'Testing now'], ['never_tested', 'Never tested'], ['awaiting_approval', 'Awaiting approval'],
  ['needs_more_data', 'Needs more data'], ['promising', 'Promising'], ['produce_next', 'Produce next'],
]

export const quickViewHref = (clientCode: string, view: string, treatment?: string): string =>
  `/marketing/matrix?${new URLSearchParams({ ...(treatment ? { treatment } : {}), client: clientCode, view }).toString()}`

/** The filters as a query string, with some replaced; used for links that keep the current view. */
export function queryOf(q: MatrixQuery, change: Partial<Record<keyof MatrixQuery, string | null>> = {}): string {
  const keys: (keyof MatrixQuery)[] = ['treatment', 'client', 'op', 'ev', 'app', 'awareness', 'persona', 'q', 'view', 'concepts', 'open']
  const params = new URLSearchParams()
  for (const key of keys) {
    const value = key in change ? change[key] : str(q[key])
    if (value) params.set(key, value)
  }
  const s = params.toString()
  return s ? `?${s}` : ''
}

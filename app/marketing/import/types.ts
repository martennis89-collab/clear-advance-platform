import type { Mapping, RecordKind, Skip } from '@/lib/marketing/imports'

/** What the dry run of a record import says. Everything the confirmation needs travels back with it; nothing is kept between the two steps. */
export interface RecordPreview {
  error?: string
  kind: RecordKind
  clientId: string
  filename: string
  format: 'csv' | 'xlsx' | null
  /** The table as read, as CSV text, so the second step imports exactly what was previewed. */
  csv: string
  header: string[]
  mapping: Mapping
  missing: string[]
  unmapped: string[]
  total: number
  ok: number
  skipped: Skip[]
  skippedCount: number
  duplicates: number
  onFile: number
  /** Facts about what would be created that are not rows: "2 campaigns would be created". */
  notes: string[]
  sampleHeader: string[]
  sample: { line: number; cells: string[] }[]
}

export const SKIP_LIMIT = 200

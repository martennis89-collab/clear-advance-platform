'use client'

import { RecordImport } from '@/components/marketing/run-record-import'
import { RESEARCH_FIELDS } from '@/lib/marketing/imports'

/**
 * Import research from a CSV or XLSX file, here on the research page. It is
 * the same two-step record import as /marketing/import/research: read the file
 * and show what would happen, then - only if the person says so - save it.
 * `fields` is the list of columns the page names in its own help text.
 */
export function ResearchCsvImport({ fields }: { fields: string[] }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] leading-4 text-[var(--color-muted)]">
        Comma or semicolon separated CSV, or an XLSX workbook (first sheet), up to 5 MB; the first row is the header. Columns are matched by name in English or Bulgarian ({fields.slice(0, 8).join(', ')} and more), and any column can be re-mapped in the preview. The agency&apos;s &ldquo;Meta Ad Research&rdquo; sheet can be imported as it is.
      </p>
      <RecordImport kind="research" fields={RESEARCH_FIELDS} client="none" clients={[]} initialClientId={null} />
    </div>
  )
}

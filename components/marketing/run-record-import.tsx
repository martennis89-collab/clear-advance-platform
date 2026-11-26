'use client'

import { useActionState } from 'react'
import { confirmRecordImport, previewRecordImport } from '@/app/marketing/import/actions'
import type { RecordPreview } from '@/app/marketing/import/types'
import { ACCEPT, type FieldSpec, type RecordKind } from '@/lib/marketing/imports'

/**
 * The two steps of a record import on one screen, the same shape as the
 * performance import: the dry run comes back as state with the table in hand,
 * the table rides in a hidden field to the confirmation, and the server keeps
 * nothing between the steps.
 */

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]'
const BUTTON = 'inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5 text-sm hover:border-[var(--color-ink)] disabled:opacity-50'
const PRIMARY = 'inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50'
const TH = 'whitespace-nowrap border-b border-[var(--color-line)] px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
const TD = 'border-b border-[var(--color-line)] px-3 py-2 align-top'
const MAX = 5 * 1024 * 1024

const REQUIRED_WORDS: Record<string, string> = {
  name: 'Campaign name', ad: 'an ad (name or id)', campaign: 'a campaign (name or id)', title: 'Title', 'any recognised column': 'at least one recognised column',
}

export function RecordImport({ kind, fields, clients, client, initialClientId }: {
  kind: RecordKind
  fields: FieldSpec[]
  clients: { id: string; name: string }[]
  client: 'required' | 'default' | 'none'
  initialClientId: string | null
}) {
  const [preview, preview$, pending] = useActionState<RecordPreview | null, FormData>(previewRecordImport, null)
  const ready = preview && !preview.error && preview.header.length > 0
  const clientName = clients.find((c) => c.id === (preview?.clientId || initialClientId))?.name

  const clientSelect = client === 'none' ? null : (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-xs font-medium text-[var(--color-muted)]">{client === 'required' ? 'Client' : 'Client (for rows with no client code)'}</span>
      <select name="client_id" required={client === 'required'} defaultValue={preview?.clientId || initialClientId || ''} className={INPUT}>
        <option value="" disabled={client === 'required'}>{client === 'required' ? 'Choose a client' : 'Only from the file'}</option>
        {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
  )

  return (
    <div className="flex flex-col gap-4">
      <form
        action={preview$}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          const file = (e.currentTarget.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0]
          if (file && file.size > MAX) {
            e.preventDefault()
            window.alert('That file is larger than 5 MB. Split it, or export fewer columns.')
          }
        }}
      >
        <input type="hidden" name="kind" value={kind} />
        {clientSelect}
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">CSV or XLSX file (5 MB at most)</span>
          <input type="file" name="file" accept={ACCEPT} required className={INPUT} />
        </label>
        <button type="submit" disabled={pending} className={ready ? BUTTON : PRIMARY}>{pending ? 'Reading…' : 'Preview (nothing is written)'}</button>
      </form>

      {preview?.error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">{preview.error}</p> : null}

      {ready ? (
        <form key={`${preview.filename}:${JSON.stringify(preview.mapping)}:${preview.ok}`} className="flex flex-col gap-4 rounded border border-[var(--color-line)] p-3" aria-live="polite">
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="client_id" value={preview.clientId} />
          <input type="hidden" name="filename" value={preview.filename} />
          <textarea name="csv" hidden readOnly value={preview.csv} />
          {fields.map((f) => <input key={f.key} type="hidden" name={`previewed_${f.key}`} value={preview.mapping[f.key] ?? ''} />)}

          <div>
            <h3 className="text-sm font-medium">Step 1: dry run of &ldquo;{preview.filename}&rdquo;{preview.format === 'xlsx' ? ' (first sheet of the workbook)' : ''}{clientName ? ` for ${clientName}` : ''}</h3>
            <p className="text-xs text-[var(--color-muted)]">Nothing has been written. Columns are matched by their header; re-map any of them below and check again.</p>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-xs font-medium text-[var(--color-muted)]">Which column is which</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {fields.map((f) => (
                <label key={f.key} className="flex flex-col gap-1 text-sm">
                  <span className="text-xs text-[var(--color-muted)]">{f.label}</span>
                  <select name={`map_${f.key}`} defaultValue={preview.mapping[f.key] ?? ''} className={INPUT}>
                    <option value="">Not in this file</option>
                    {preview.header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
            {preview.unmapped.length ? <p className="text-xs text-[var(--color-muted)]">Not used: {preview.unmapped.join(', ')}.</p> : null}
          </fieldset>

          {preview.missing.length ? (
            <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
              Required and not found: {preview.missing.map((m) => REQUIRED_WORDS[m] ?? m).join('; ')}. Choose the columns above and check again.
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Rows to import" value={String(preview.ok)} note={`of ${preview.total} data rows in the file`} />
                <Stat label="Rows skipped" value={String(preview.skippedCount)} note="each listed below with its reason" />
                <Stat label="Already on file" value={String(preview.onFile)} note="skipped; an import never changes a record" />
                <Stat label="Repeated in the file" value={String(preview.duplicates)} note="skipped; the first one is kept" />
              </dl>
              {preview.notes.map((n) => <p key={n} className="text-sm">{n}</p>)}
              {preview.sample.length ? (
                <div className="overflow-x-auto rounded border border-[var(--color-line)]">
                  <table className="w-full border-collapse text-sm">
                    <caption className="px-3 py-2 text-left text-xs text-[var(--color-muted)]">First {preview.sample.length} rows as they would be saved</caption>
                    <thead><tr><th className={TH}>Line</th>{preview.sampleHeader.map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
                    <tbody>
                      {preview.sample.map((r) => (
                        <tr key={r.line}><td className={`${TD} tabular-nums`}>{r.line}</td>{r.cells.map((c, i) => <td key={i} className={`${TD} break-words`}>{c}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}

          {preview.skippedCount ? (
            <details className="rounded border border-amber-300 bg-amber-50 text-amber-900" open={preview.skippedCount <= 10}>
              <summary className="cursor-pointer px-3 py-2 text-sm">{preview.skippedCount} row{preview.skippedCount === 1 ? '' : 's'} would be skipped</summary>
              <ul className="border-t border-amber-300 px-3 py-2 text-xs leading-5">
                {preview.skipped.map((e) => <li key={`${e.line}:${e.message}`}>Line {e.line}: {e.message}</li>)}
                {preview.skippedCount > preview.skipped.length ? <li>… and {preview.skippedCount - preview.skipped.length} more; all are recorded with the import.</li> : null}
              </ul>
            </details>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" formAction={preview$} disabled={pending} className={BUTTON}>Check again with these columns</button>
            <button type="submit" formAction={confirmRecordImport} disabled={pending || preview.missing.length > 0 || preview.ok === 0} className={PRIMARY}>
              Step 2: import {preview.ok} row{preview.ok === 1 ? '' : 's'}
            </button>
            <span className="text-xs text-[var(--color-muted)]">Imports the columns as previewed; after changing a column, check again first.</span>
          </div>
        </form>
      ) : null}
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded border border-[var(--color-line)] px-3 py-2.5">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="mt-0.5 text-lg font-medium tabular-nums">{value}</dd>
      <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-muted)]">{note}</p>
    </div>
  )
}

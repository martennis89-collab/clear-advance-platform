'use client'

import { useActionState, useState } from 'react'
import { confirmResearchImport, previewResearchImport, type ImportPreview } from './actions'

/**
 * Import research from a CSV in two steps: read it and show what would happen,
 * then - only if the person says so - save it. The preview is computed on the
 * server by the same function the import uses; this component only holds the
 * answer between the two steps, which a page reload could not.
 */

const BUTTON = 'inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5 text-sm hover:border-[var(--color-ink)] disabled:opacity-50'
const PRIMARY = 'inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50'
const CELL = 'border-b border-[var(--color-line)] px-2 py-1.5 text-left align-top'

export function ResearchCsvImport({ fields }: { fields: string[] }) {
  const [state, preview, reading] = useActionState<ImportPreview, FormData>(previewResearchImport, {})
  const [tooLarge, setTooLarge] = useState(false)
  const plan = state.plan

  return (
    <div className="flex flex-col gap-4">
      <form action={preview} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">CSV file</span>
          <input
            type="file" name="file" accept=".csv,text/csv" required
            onChange={(e) => setTooLarge((e.target.files?.[0]?.size ?? 0) > 900_000)}
            className="w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm file:mr-3 file:rounded file:border file:border-[var(--color-line)] file:bg-[var(--color-page)] file:px-2 file:py-1 file:text-xs"
          />
          <span className="text-[11px] leading-4 text-[var(--color-muted)]">
            Up to 900 KB, comma or semicolon separated, first row is the header. Columns are matched by name: {fields.join(', ')}. Other columns are ignored and listed.
          </span>
        </label>
        {tooLarge ? <p role="alert" className="text-sm text-red-800">That file is larger than 900 KB. Split it into smaller files.</p> : null}
        <div><button type="submit" disabled={reading || tooLarge} className={plan ? BUTTON : PRIMARY}>{reading ? 'Reading…' : plan ? 'Read a different file' : 'Preview the import'}</button></div>
      </form>

      {state.error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">{state.error}</p> : null}

      {plan ? (
        <div className="flex flex-col gap-3 rounded border border-[var(--color-line)] p-3" aria-live="polite">
          <h3 className="text-sm font-medium">Preview of {state.filename} — nothing has been saved</h3>
          <ul className="flex flex-col gap-0.5 text-sm">
            <li><strong className="font-medium tabular-nums">{plan.ok}</strong> of {plan.total} row{plan.total === 1 ? '' : 's'} would be imported.</li>
            {plan.alreadySaved ? <li>{plan.alreadySaved} already saved (same platform and ad id) and would be skipped.</li> : null}
            {plan.duplicatesInFile ? <li>{plan.duplicatesInFile} repeat an ad earlier in this file and would be skipped.</li> : null}
            {plan.errors.length ? <li className="text-red-800">{plan.errors.length}{plan.errors.length === 100 ? ' or more' : ''} row{plan.errors.length === 1 ? '' : 's'} cannot be read and would be left out.</li> : null}
            <li className="text-xs text-[var(--color-muted)]">Columns used: {plan.mapped.join(', ')}.{plan.unmapped.length ? ` Ignored: ${plan.unmapped.join(', ')}.` : ''}</li>
          </ul>

          {plan.errors.length ? (
            <div className="max-h-48 overflow-auto rounded border border-red-200">
              <table className="w-full border-collapse text-xs">
                <thead><tr><th className={CELL}>Line</th><th className={CELL}>Why it would be left out</th></tr></thead>
                <tbody>{plan.errors.map((e, i) => <tr key={i}><td className={`${CELL} tabular-nums`}>{e.line}</td><td className={CELL}>{e.message}</td></tr>)}</tbody>
              </table>
            </div>
          ) : null}

          {state.sample?.length ? (
            <div className="overflow-x-auto rounded border border-[var(--color-line)]">
              <table className="w-full border-collapse text-xs">
                <caption className="px-2 py-1.5 text-left text-[var(--color-muted)]">The first {state.sample.length} rows that would be imported</caption>
                <thead><tr><th className={CELL}>Line</th><th className={CELL}>Advertiser</th><th className={CELL}>Country</th><th className={CELL}>Platform</th><th className={CELL}>Ad id</th><th className={CELL}>Headline or copy</th><th className={CELL}>First seen</th></tr></thead>
                <tbody>
                  {state.sample.map((r) => (
                    <tr key={r.line}>
                      <td className={`${CELL} tabular-nums`}>{r.line}</td><td className={CELL}>{r.advertiser ?? '—'}</td><td className={CELL}>{r.country ?? '—'}</td><td className={CELL}>{r.platform ?? '—'}</td>
                      <td className={`${CELL} break-all`}>{r.externalId ?? '—'}</td><td className={CELL}>{r.headline ?? '—'}</td><td className={`${CELL} whitespace-nowrap`}>{r.firstSeen ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {plan.ok > 0 ? (
            <form action={confirmResearchImport} className="flex flex-wrap items-center gap-3">
              <input type="hidden" name="filename" value={state.filename ?? ''} />
              <textarea name="csv" readOnly hidden value={state.csv ?? ''} />
              <button type="submit" className={PRIMARY}>Import {plan.ok} record{plan.ok === 1 ? '' : 's'}</button>
              <span className="text-xs text-[var(--color-muted)]">Recorded as imported, unreviewed. The whole import can be rolled back afterwards.</span>
            </form>
          ) : (
            <p className="text-sm text-[var(--color-muted)]">There is nothing new in this file to import.</p>
          )}
        </div>
      ) : null}
    </div>
  )
}

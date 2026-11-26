'use client'

import { useActionState } from 'react'
import { confirmImport, previewImport } from '@/app/marketing/campaigns/import/actions'
import { FIELD_LABELS, MAX_IMPORT_BYTES, type ImportPreview } from '@/app/marketing/campaigns/import/types'
import { PERFORMANCE_FIELDS } from '@/lib/marketing/csv'
import { ACCEPT } from '@/lib/marketing/imports'

/**
 * The two steps of a performance import on one screen. A Client Component
 * because the dry run has to come back to the page that asked for it with the
 * file still in hand: the preview is returned as state, and the file's text
 * rides in a hidden field to the confirmation, so the server keeps nothing
 * between the steps and what is imported is what was previewed.
 */

const INPUT = 'w-full rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-2.5 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]'
const BUTTON = 'inline-flex items-center justify-center rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-1.5 text-sm hover:border-[var(--color-ink)] disabled:opacity-50'
const PRIMARY = 'inline-flex items-center justify-center rounded border border-[var(--color-accent)] bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50'
const TH = 'whitespace-nowrap border-b border-[var(--color-line)] px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-[var(--color-muted)]'
const TD = 'border-b border-[var(--color-line)] px-3 py-2 align-top tabular-nums'

export function PerformanceImport({ clients, initialClientId }: { clients: { id: string; name: string; currency: string }[]; initialClientId: string | null }) {
  const [preview, preview$, pending] = useActionState<ImportPreview | null, FormData>(previewImport, null)
  const client = clients.find((c) => c.id === (preview?.clientId || initialClientId))
  const ready = preview && !preview.error && preview.header.length > 0
  const money = (n: number) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: client?.currency ?? 'EUR' }).format(n)

  return (
    <div className="flex flex-col gap-4">
      <form
        action={preview$}
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          const file = (e.currentTarget.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0]
          if (file && file.size > MAX_IMPORT_BYTES) {
            e.preventDefault()
            window.alert('That file is larger than 5 MB. Export a shorter date range.')
          }
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">Client</span>
          <select name="client_id" required defaultValue={preview?.clientId || initialClientId || ''} className={INPUT}>
            <option value="" disabled>Choose a client</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-[var(--color-muted)]">CSV or XLSX file (5 MB at most)</span>
          <input type="file" name="file" accept={ACCEPT} required className={INPUT} />
        </label>
        <button type="submit" disabled={pending} className={ready ? BUTTON : PRIMARY}>{pending ? 'Reading…' : 'Preview (nothing is written)'}</button>
      </form>

      {preview?.error ? <p role="alert" className="rounded border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-900">{preview.error}</p> : null}

      {ready ? (
        <form key={`${preview.filename}:${JSON.stringify(preview.mapping)}:${preview.rows}`} className="flex flex-col gap-4 rounded border border-[var(--color-line)] p-3" aria-live="polite">
          <input type="hidden" name="client_id" value={preview.clientId} />
          <input type="hidden" name="filename" value={preview.filename} />
          <textarea name="csv" hidden readOnly value={preview.csv} />
          {PERFORMANCE_FIELDS.map((field) => <input key={field} type="hidden" name={`previewed_${field}`} value={preview.mapping[field] ?? ''} />)}

          <div>
            <h3 className="text-sm font-medium">Step 1: dry run of &ldquo;{preview.filename}&rdquo; for {client?.name ?? 'the chosen client'}</h3>
            <p className="text-xs text-[var(--color-muted)]">Nothing has been written. Check the columns, then confirm.</p>
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-xs font-medium text-[var(--color-muted)]">Which column is which</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {PERFORMANCE_FIELDS.map((field) => (
                <label key={field} className="flex flex-col gap-1 text-sm">
                  <span className="text-xs text-[var(--color-muted)]">{FIELD_LABELS[field]}{preview.missing.includes(field) ? ' (required)' : ''}</span>
                  <select name={`map_${field}`} defaultValue={preview.mapping[field] ?? ''} className={`${INPUT} ${preview.missing.includes(field) ? 'border-red-400' : ''}`}>
                    <option value="">Not in this file</option>
                    {preview.header.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>

          {preview.missing.length ? (
            <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900">
              Required and not found: {preview.missing.map((f) => (f === 'campaign' ? 'a campaign or an ad (name or id)' : FIELD_LABELS[f])).join('; ')}. Choose the columns above and check again.
            </p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat label="Rows to import" value={String(preview.rows)} note={`of ${preview.totalLines} data lines in the file`} />
                <Stat label="Rows with errors" value={String(preview.errorCount)} note="skipped; listed below" />
                <Stat label="Duplicates within the file" value={String(preview.duplicates)} note="same ad or campaign and day; the last one wins" />
                <Stat label="Total spend in the file" value={money(preview.spend)} note={preview.firstDay ? `${preview.firstDay} to ${preview.lastDay}` : 'no readable days'} />
                <Stat label="Campaigns named" value={String(preview.campaigns)} note="new ones are created as imported" />
                <Stat label="Ads named" value={String(preview.ads)} note="new ones are created with status unknown" />
                <Stat label="Campaign-level rows" value={String(preview.campaignLevelRows)} note="rows with no ad on them" />
              </dl>

              {preview.sample.length ? (
                <div className="overflow-x-auto rounded border border-[var(--color-line)]">
                  <table className="w-full border-collapse text-sm">
                    <caption className="px-3 py-2 text-left text-xs text-[var(--color-muted)]">First {preview.sample.length} rows as they would be stored</caption>
                    <thead>
                      <tr><th className={TH}>Line</th><th className={TH}>Day</th><th className={TH}>Campaign</th><th className={TH}>Ad</th><th className={TH}>Spend</th><th className={TH}>Impr.</th><th className={TH}>Clicks</th><th className={TH}>LP views</th><th className={TH}>Platform leads</th></tr>
                    </thead>
                    <tbody>
                      {preview.sample.map((r) => (
                        <tr key={r.line}>
                          <td className={TD}>{r.line}</td><td className={`${TD} whitespace-nowrap`}>{r.day}</td>
                          <td className={`${TD} break-all`}>{r.campaign ?? r.campaignId ?? '—'}</td><td className={`${TD} break-all`}>{r.ad ?? r.adId ?? '—'}</td>
                          <td className={TD}>{money(r.spend)}</td><td className={TD}>{r.impressions}</td><td className={TD}>{r.clicks}</td>
                          <td className={TD}>{r.landingViews ?? '—'}</td><td className={TD}>{r.platformLeads ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          )}

          {preview.errorCount ? (
            <details className="rounded border border-amber-300 bg-amber-50 text-amber-900" open={preview.errorCount <= 10}>
              <summary className="cursor-pointer px-3 py-2 text-sm">{preview.errorCount} line{preview.errorCount === 1 ? '' : 's'} would be skipped</summary>
              <ul className="border-t border-amber-300 px-3 py-2 text-xs leading-5">
                {preview.errors.map((e) => <li key={`${e.line}:${e.message}`}>Line {e.line}: {e.message}</li>)}
                {preview.errorCount > preview.errors.length ? <li>… and {preview.errorCount - preview.errors.length} more.</li> : null}
              </ul>
            </details>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" formAction={preview$} disabled={pending} className={BUTTON}>Check again with these columns</button>
            <button type="submit" formAction={confirmImport} disabled={pending || preview.missing.length > 0 || preview.rows === 0} className={PRIMARY}>
              Step 2: import {preview.rows} row{preview.rows === 1 ? '' : 's'}
            </button>
            <span className="text-xs text-[var(--color-muted)]">Imports the columns as previewed; after changing a column, check again first. Days already on file for the same ad are replaced, not added to.</span>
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

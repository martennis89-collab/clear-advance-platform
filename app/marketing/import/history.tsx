import { BUTTON_DANGER, Empty, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtWhen } from '@/components/marketing/ui'
import { KIND_TITLES, type ImportKind } from '@/lib/marketing/imports'
import { rollbackPerformanceImport } from '../campaigns/import/actions'
import { rollbackRecordImportAction } from './actions'

export interface ImportRow {
  id: string; kind: ImportKind; client_id: string | null; filename: string | null; status: string
  rows_total: number; rows_ok: number; rows_error: number; errors: { line: number; message: string }[] | null; created_at: string
  created_by?: string | null
}

/**
 * Past imports with what each one skipped and why, and a rollback. A
 * performance import is rolled back by its own action, which restores the
 * figures it replaced; the record kinds by theirs.
 */
export function ImportHistory({ imports, clientNames, canWrite, canApprove, me, back, showKind }: {
  imports: ImportRow[]
  clientNames: Map<string, string>
  canWrite: boolean
  /** Rolling back is for an approver or for whoever ran the import; the database refuses anyone else, so the button is not offered. */
  canApprove: boolean
  me: string
  back: string
  showKind: boolean
}) {
  if (!imports.length) return <Empty>Nothing has been imported here yet.</Empty>
  return (
    <div className={TABLE_WRAP}>
      <table className={TABLE}>
        <thead>
          <tr>
            <th className={TH}>When</th>{showKind ? <th className={TH}>Kind</th> : null}<th className={TH}>Client</th><th className={TH}>File</th>
            <th className={TH}>Status</th><th className={TH}>Rows read</th><th className={TH}>Imported</th><th className={TH}>Skipped</th><th className={TH}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {imports.map((row) => (
            <tr key={row.id}>
              <td className={`${TD} whitespace-nowrap`}>{fmtWhen(row.created_at)}</td>
              {showKind ? <td className={TD}>{KIND_TITLES[row.kind] ?? row.kind}</td> : null}
              <td className={TD}>{row.client_id ? clientNames.get(row.client_id) ?? 'Archived client' : '—'}</td>
              <td className={`${TD} break-all`}>{row.filename ?? '—'}</td>
              <td className={TD}><StatusTag status={row.status} /></td>
              <td className={`${TD} tabular-nums`}>{row.rows_total}</td>
              <td className={`${TD} tabular-nums`}>{row.rows_ok}</td>
              <td className={`${TD} tabular-nums`}>
                {row.rows_error ? (
                  <details>
                    <summary className="cursor-pointer">{row.rows_error}</summary>
                    <ul className="mt-1 min-w-48 text-xs leading-5 text-[var(--color-muted)]">
                      {(row.errors ?? []).slice(0, 100).map((e, i) => <li key={`${e.line}:${i}`}>{e.line ? `Line ${e.line}: ` : ''}{e.message}</li>)}
                      {row.rows_error > 100 ? <li>…</li> : null}
                    </ul>
                  </details>
                ) : 0}
              </td>
              <td className={TD}>
                {canWrite && row.status === 'done' && (canApprove || row.created_by === me) ? (
                  <form action={row.kind === 'performance' ? rollbackPerformanceImport : rollbackRecordImportAction}>
                    <input type="hidden" name="id" value={row.id} />
                    <input type="hidden" name="back" value={back} />
                    <button type="submit" className={BUTTON_DANGER}>Roll back</button>
                  </form>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

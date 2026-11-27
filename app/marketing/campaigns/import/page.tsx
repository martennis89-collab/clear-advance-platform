import Link from 'next/link'
import { PerformanceImport } from '@/components/marketing/run-import'
import { BUTTON_DANGER, CODE, Caveat, Empty, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, fmtWhen } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { list } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'
import { rollbackPerformanceImport } from './actions'

export const dynamic = 'force-dynamic'

interface ImportRow {
  id: string; client_id: string | null; filename: string | null; status: 'applying' | 'done' | 'failed' | 'rolled_back'
  rows_total: number; rows_ok: number; rows_error: number; errors: { line: number; message: string }[]; created_at: string
  created_by: string | null; error: string | null; rows_inserted: number | null; rows_updated: number | null; rows_unchanged: number | null
}

/**
 * Bringing an Ads Manager export into the workspace. Until an account is
 * connected this is how delivery figures arrive, so the page is explicit about
 * what a file can and cannot say: it carries what was spent and shown, never
 * who enquired.
 */
export default async function ImportPage({ searchParams }: { searchParams: Promise<{ client?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const clients = await list<Client>(db.from('mkt_clients').select('*').neq('status', 'archived').order('name'), 'clients')
  const chosen = clients.find((c) => c.code === q.client) ?? null

  let query = db.from('mkt_imports').select('*').eq('kind', 'performance').order('created_at', { ascending: false }).limit(50)
  if (chosen) query = query.eq('client_id', chosen.id)
  const imports = await list<ImportRow>(query, 'imports')
  const nameOf = new Map(clients.map((c) => [c.id, c.name]))
  const back = `/marketing/campaigns/import${chosen ? `?client=${chosen.code}` : ''}`

  return (
    <>
      <PageHeader
        title="Import performance"
        lead="Read a CSV or XLSX export of daily delivery figures. The file is previewed first and nothing is written until you confirm."
        crumbs={[['Marketing OS', '/marketing'], ['Campaigns', '/marketing/campaigns']]}
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Read a file">
        {!clients.length ? (
          <Empty action={<Link href="/marketing/clients" className={LINK}>Go to clients</Link>}>Figures belong to a client, and there is no client yet.</Empty>
        ) : can('write') ? (
          <PerformanceImport clients={clients.map((c) => ({ id: c.id, name: c.name, currency: c.currency }))} initialClientId={chosen?.id ?? null} />
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Your role can read imports but not make them.</p>
        )}
      </Panel>

      <Panel title="What the file should contain">
        <div className="flex flex-col gap-2 text-sm leading-6">
          <p>
            One row per ad per day (or per campaign per day). In Ads Manager: choose the Ads tab, set the breakdown to <em>By time: Day</em>, and export the table as CSV or XLSX (the first sheet is read). Comma- and semicolon-separated files are both read, with English or Bulgarian column headers, and any column can be re-mapped in the preview. A <a href={"/marketing/import/template?kind=performance&format=xlsx"} className="underline underline-offset-4">template</a> and the other imports are on <a href="/marketing/import" className="underline underline-offset-4">Imports</a>.
          </p>
          <ul className="list-disc pl-5 text-[var(--color-muted)]">
            <li><strong className="font-medium text-[var(--color-ink)]">Required:</strong> <span className={CODE}>Day</span> (2026-03-14 or 14.03.2026), <span className={CODE}>Amount spent</span>, <span className={CODE}>Impressions</span>, and at least one of <span className={CODE}>Campaign name</span>, <span className={CODE}>Campaign ID</span>, <span className={CODE}>Ad name</span>, <span className={CODE}>Ad ID</span>.</li>
            <li><strong className="font-medium text-[var(--color-ink)]">Used when present:</strong> <span className={CODE}>Ad set name</span>, <span className={CODE}>Link clicks</span>, <span className={CODE}>Reach</span>, <span className={CODE}>Landing page views</span>, <span className={CODE}>Leads</span> / <span className={CODE}>Results</span>.</li>
            <li>Include <span className={CODE}>Ad ID</span> and <span className={CODE}>Campaign ID</span> if you can. Enquiries in the CRM are matched to an ad by its id and by nothing else, so an ad imported by name only shows delivery and no outcomes.</li>
            <li>An ad named by the convention (for example <span className={CODE}>CA_SNAP_INV_A04_C02_H03_STATIC45_V01</span>) is linked to its angle, concept and hook. Any other name is imported as &ldquo;Unclassified&rdquo; for a person to assign.</li>
          </ul>
          <Caveat>
            Re-importing the same days replaces them: the same ad on the same day is one figure, the latest one read, never a sum. What an import replaces is kept with it, so rolling it back puts the earlier figure back. The very same file imported again for the same client is recognised and nothing is written. &ldquo;Leads&rdquo; in an export are what the platform counted and are stored as platform leads; enquiries, bookings and treatments always come from the CRM. A new ad is created with status &ldquo;unknown&rdquo; until its figures or a person say otherwise.
          </Caveat>
        </div>
      </Panel>

      <Panel title="Past imports" note={chosen ? `For ${chosen.name}.` : 'Most recent first.'} actions={chosen ? <Link href="/marketing/campaigns/import" className={`${LINK} text-sm`}>All clients</Link> : null}>
        {imports.length ? (
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead>
                <tr><th className={TH}>When</th><th className={TH}>Client</th><th className={TH}>File</th><th className={TH}>Status</th><th className={TH}>Rows read</th><th className={TH}>New days</th><th className={TH}>Replaced</th><th className={TH}>Unchanged</th><th className={TH}>Skipped</th><th className={TH}><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {imports.map((row) => (
                  <tr key={row.id} id={`import-${row.id}`}>
                    <td className={`${TD} whitespace-nowrap`}>{fmtWhen(row.created_at)}</td>
                    <td className={TD}>{row.client_id ? nameOf.get(row.client_id) ?? 'Archived client' : '—'}</td>
                    <td className={`${TD} break-all`}>{row.filename ?? '—'}</td>
                    <td className={TD}>
                      <StatusTag status={row.status} />
                      {row.status === 'failed' ? <span className="mt-1 block max-w-64 text-xs leading-5 text-red-800">Nothing was written: {row.error ?? 'the figures could not be written'}.</span> : null}
                    </td>
                    <td className={`${TD} tabular-nums`}>{row.rows_total}</td>
                    <td className={`${TD} tabular-nums`}>{row.rows_inserted ?? '—'}</td>
                    <td className={`${TD} tabular-nums`}>{row.rows_updated ?? '—'}</td>
                    <td className={`${TD} tabular-nums`}>{row.rows_unchanged ?? '—'}</td>
                    <td className={`${TD} tabular-nums`}>
                      {row.rows_error ? (
                        <details>
                          <summary className="cursor-pointer">{row.rows_error}</summary>
                          <ul className="mt-1 min-w-48 text-xs leading-5 text-[var(--color-muted)]">
                            {(row.errors ?? []).slice(0, 50).map((e) => <li key={`${e.line}:${e.message}`}>Line {e.line}: {e.message}</li>)}
                            {row.rows_error > 50 ? <li>…</li> : null}
                          </ul>
                        </details>
                      ) : 0}
                    </td>
                    <td className={TD}>
                      {can('write') && row.status === 'done' && (can('approve') || row.created_by === session.id) ? (
                        <form action={rollbackPerformanceImport}>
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
        ) : (
          <Empty>No performance file has been imported{chosen ? ` for ${chosen.name}` : ''} yet.</Empty>
        )}
        <p className="mt-3 text-xs leading-5 text-[var(--color-muted)]">
          Rolling back puts every day the import replaced back to the figure it had before (from an earlier import, a sync or a person), removes the days it added, and removes the campaigns and ads it created unless something now uses them. A day that a later import, a sync or a person has replaced since is left as it is. Rolling back needs the approve permission, or to be the person who ran the import.
        </p>
      </Panel>
    </>
  )
}

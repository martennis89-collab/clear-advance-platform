import Link from 'next/link'
import { CODE, Caveat, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { IMPORT_KINDS, KIND_TITLES, SPECS, type ImportKind } from '@/lib/marketing/imports'
import { list } from '@/lib/marketing/service'
import { ImportHistory, type ImportRow } from './history'

export const dynamic = 'force-dynamic'

const PERFORMANCE_COLUMNS = 'Day, Amount spent, Impressions, and a campaign or ad (name or id). Used when present: Ad set name, Link clicks, Reach, Landing page views, Leads.'

const pageFor = (kind: ImportKind): string => (kind === 'performance' ? '/marketing/campaigns/import' : `/marketing/import/${kind}`)

/**
 * Every way records enter the workspace from a file, in one place: what each
 * import expects, a template for it, and what has been imported, with the
 * rollback for each. Every import is previewed before it writes anything.
 */
export default async function ImportHub({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can, session } = await requireMarketing()
  const [imports, clients] = await Promise.all([
    list<ImportRow>(db.from('mkt_imports').select('*').order('created_at', { ascending: false }).limit(60), 'imports'),
    list<{ id: string; name: string }>(db.from('mkt_clients').select('id, name'), 'clients'),
  ])

  return (
    <>
      <PageHeader
        title="Imports"
        lead="Bring campaigns, ads, creatives, research and performance figures in from a CSV or XLSX file. Each file is previewed first, and nothing is written until you confirm."
        crumbs={[['Marketing OS', '/marketing']]}
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="What can be imported" note="Columns are matched by their header in English or Bulgarian, and any column can be re-mapped by hand in the preview.">
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead><tr><th className={TH}>Import</th><th className={TH}>What it expects</th><th className={TH}>Template</th></tr></thead>
            <tbody>
              {IMPORT_KINDS.map((kind) => (
                <tr key={kind}>
                  <td className={`${TD} min-w-40`}>
                    <Link href={pageFor(kind)} className={`${LINK} font-medium`}>{KIND_TITLES[kind]}</Link>
                    <p className="mt-0.5 text-xs leading-5 text-[var(--color-muted)]">{kind === 'performance' ? 'Daily delivery figures from an Ads Manager export.' : SPECS[kind].lead}</p>
                  </td>
                  <td className={`${TD} min-w-56 text-xs leading-5`}>
                    <p><strong className="font-medium">Required:</strong> {kind === 'performance' ? PERFORMANCE_COLUMNS : SPECS[kind].required}</p>
                    {kind === 'performance' ? null : <p className="mt-1 text-[var(--color-muted)]">Columns: {SPECS[kind].fields.map((f) => f.label).join(', ')}.</p>}
                  </td>
                  <td className={`${TD} whitespace-nowrap text-sm`}>
                    <a href={`/marketing/import/template?kind=${kind}&format=csv`} className={LINK}>CSV</a>
                    <span className="mx-1.5 text-[var(--color-muted)]">·</span>
                    <a href={`/marketing/import/template?kind=${kind}&format=xlsx`} className={LINK}>XLSX</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-col gap-2">
          <Caveat>
            Templates carry a header row and two example rows marked <span className={CODE}>EXAMPLE</span> and <span className={CODE}>(fictional)</span>. Delete the example rows before importing; they describe no real clinic, campaign or advertisement.
          </Caveat>
          <p className="text-xs leading-5 text-[var(--color-muted)]">
            An import adds records and never changes one already on file: a row whose campaign id, ad id, link or title is already known is skipped and listed with the reason. Rolling an import back removes what it added, except anything a person has since reviewed or built on.
          </p>
        </div>
      </Panel>

      <Panel id="history" title="Past imports" note="All kinds, most recent first.">
        <ImportHistory imports={imports} clientNames={new Map(clients.map((c) => [c.id, c.name]))} canWrite={can('write')} canApprove={can('approve')} me={session.id} back="/marketing/import" showKind />
      </Panel>
    </>
  )
}

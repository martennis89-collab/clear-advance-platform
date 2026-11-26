import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { RecordImport } from '@/components/marketing/run-record-import'
import { Caveat, Empty, LINK, Notice, PageHeader, Panel, TABLE, TABLE_WRAP, TD, TH } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { RECORD_KINDS, SPECS, type RecordKind } from '@/lib/marketing/imports'
import { list } from '@/lib/marketing/service'
import { ImportHistory, type ImportRow } from '../history'

export const dynamic = 'force-dynamic'

const AFTER: Record<RecordKind, string> = {
  campaigns: 'A campaign that is active at the platform is recorded as external and live there (status "published", origin "external"). It is not approved here and nobody is recorded as having approved it; adopting it into the workflow is a separate, deliberate step on the campaign. Any other platform status is recorded as paused. The platform\'s own wording is kept as its external status.',
  ads: 'Each ad is recorded with the publication status the file gives and delivery "unknown": a status at the platform is not evidence of delivery, figures are. An ad whose name follows the naming convention (for example CA_SNAP_INV_A04_C02_H03_STATIC45_V01) is linked to its angle, concept and hook, exactly as a performance import links it; any other name is left unclassified. A campaign named in the file that is not on file is created as imported, external and paused.',
  creatives: 'Each creative is a draft with its rights unconfirmed, whatever the file says: approving it and confirming its rights are done on the creative, by a person who may. A concept code is looked up in the client\'s own playbooks; a creative whose concept cannot be found is imported unlinked and listed as needing classification. This is also how existing Higgsfield creatives are brought in: give the provider "higgsfield" and the job id. Nothing is fetched from the provider or the link.',
  research: 'Each record is saved as unreviewed research. A record with a library id that is already on file, for the same platform, is skipped. The agency\'s "Meta Ad Research" spreadsheet can be imported as it is: its columns are matched by their English or Bulgarian names, and any that are not recognised can be re-mapped in the preview. How long an advertisement has run says nothing about whether it is profitable.',
}

/** One record import: the file, the dry run, what the columns mean, and its history. */
export default async function RecordImportPage({ params, searchParams }: { params: Promise<{ kind: string }>; searchParams: Promise<{ client?: string; error?: string; ok?: string }> }) {
  const { kind: raw } = await params
  const q = await searchParams
  if (raw === 'performance') redirect('/marketing/campaigns/import')
  const kind = RECORD_KINDS.find((k) => k === raw)
  if (!kind) notFound()
  const spec = SPECS[kind]
  const { db, can, session } = await requireMarketing()
  const clients = (await list<{ id: string; code: string; name: string; status: string }>(db.from('mkt_clients').select('id, code, name, status').order('name'), 'clients'))
  const active = clients.filter((c) => c.status !== 'archived')
  const chosen = active.find((c) => c.code === q.client) ?? null

  let query = db.from('mkt_imports').select('*').eq('kind', kind).order('created_at', { ascending: false }).limit(50)
  if (chosen && spec.client !== 'none') query = query.eq('client_id', chosen.id)
  const imports = await list<ImportRow>(query, 'imports')
  const back = `/marketing/import/${kind}${chosen ? `?client=${chosen.code}` : ''}`

  return (
    <>
      <PageHeader
        title={`Import ${spec.title.toLowerCase()}`}
        lead={spec.lead}
        crumbs={[['Marketing OS', '/marketing'], ['Imports', '/marketing/import']]}
        actions={
          <>
            <a href={`/marketing/import/template?kind=${kind}&format=xlsx`} className={`${LINK} text-sm`}>Template (XLSX)</a>
            <a href={`/marketing/import/template?kind=${kind}&format=csv`} className={`${LINK} text-sm`}>Template (CSV)</a>
          </>
        }
      />
      <Notice error={q.error} ok={q.ok} />

      <Panel title="Read a file">
        {spec.client === 'required' && !active.length ? (
          <Empty action={<Link href="/marketing/clients" className={LINK}>Go to clients</Link>}>These records belong to a client, and there is no client yet.</Empty>
        ) : can('write') ? (
          <RecordImport kind={kind} fields={spec.fields} client={spec.client} clients={active.map((c) => ({ id: c.id, name: c.name }))} initialClientId={chosen?.id ?? null} />
        ) : (
          <p className="text-sm text-[var(--color-muted)]">Your role can read imports but not make them.</p>
        )}
      </Panel>

      <Panel title="What the file should contain" note={`Required: ${spec.required}`}>
        <div className="flex flex-col gap-3">
          <div className={TABLE_WRAP}>
            <table className={TABLE}>
              <thead><tr><th className={TH}>Column</th><th className={TH}>Also recognised as</th><th className={TH}>Notes</th></tr></thead>
              <tbody>
                {spec.fields.map((f) => (
                  <tr key={f.key}>
                    <td className={`${TD} whitespace-nowrap font-medium`}>{f.label}</td>
                    <td className={`${TD} text-xs leading-5 text-[var(--color-muted)]`}>{f.aliases.join(', ') || '—'}</td>
                    <td className={`${TD} text-xs leading-5`}>{f.hint ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm leading-6">
            CSV (comma or semicolon separated, UTF-8 or the Windows Cyrillic code page) or XLSX (the first sheet is read). Dates as 2026-03-14 or 14.03.2026. Headers are matched with case and punctuation ignored; a column with another name can be chosen by hand in the preview.
          </p>
          <Caveat>{AFTER[kind]}</Caveat>
        </div>
      </Panel>

      <Panel title="Past imports" note={chosen && spec.client !== 'none' ? `For ${chosen.name}.` : 'Most recent first.'} actions={<Link href="/marketing/import#history" className={`${LINK} text-sm`}>All imports</Link>}>
        <ImportHistory imports={imports} clientNames={new Map(clients.map((c) => [c.id, c.name]))} canWrite={can('write')} canApprove={can('approve')} me={session.id} back={back} showKind={false} />
        <p className="mt-3 text-xs leading-5 text-[var(--color-muted)]">
          Rolling back removes the records that import added. A record someone has since reviewed, linked or built on is kept, and the rollback says how many.
        </p>
      </Panel>
    </>
  )
}

import Link from 'next/link'
import { BUTTON_SMALL, Empty, LINK, Notice, PageHeader, Panel, StatusTag, Tag } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { reconcileSummaries } from '@/lib/marketing/reconcile'
import { list } from '@/lib/marketing/service'
import type { Client } from '@/lib/marketing/types'

export const dynamic = 'force-dynamic'

/**
 * Reconciliation across clients: one card per client with what is still
 * unknown about the work it already ran. The reason this workspace exists is
 * to start from what is true, so the counts here are what to clear first.
 */
export default async function ReconcileHub({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db } = await requireMarketing()
  const clients = (await list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients')).filter((c) => c.status !== 'archived')
  // Clinics first, the agency's own brand after them.
  clients.sort((a, b) => Number(a.kind === 'internal') - Number(b.kind === 'internal') || a.name.localeCompare(b.name))
  const summaries = await reconcileSummaries(db, clients)

  return (
    <>
      <PageHeader
        title="Reconciliation"
        lead="What each client already ran, brought in and attached to the library. Every count below is something still unknown: it stays unknown until a person verifies it."
        crumbs={[['Marketing OS', '/marketing']]}
      />
      <Notice error={q.error} ok={q.ok} />
      {!clients.length ? (
        <Empty action={<Link href="/marketing/clients" className={LINK}>Set up a client</Link>}>No clients yet. Reconciliation starts from a client's existing campaigns, ads and creatives.</Empty>
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {clients.map((c) => {
            const s = summaries.get(c.id)!
            const open = s.unclassified + s.unknownStatus + s.assetsNoConcept + (s.noCrm ? 1 : 0)
            const line = (label: string, n: number, anchor: string) => (
              <li className="flex items-baseline justify-between gap-2">
                <Link href={`/marketing/reconcile/${c.code}${anchor}`} className={LINK}>{label}</Link>
                <span className={`tabular-nums ${n ? 'text-amber-900' : 'text-[var(--color-muted)]'}`}>{n}</span>
              </li>
            )
            return (
              <li key={c.id}>
                <Panel
                  title={c.name}
                  note={`${c.kind === 'internal' ? 'Internal brand' : 'Clinic'} · ${s.ads} ads on file`}
                  actions={<><StatusTag status={c.status} /><Link href={`/marketing/reconcile/${c.code}`} className={BUTTON_SMALL}>Open</Link></>}
                >
                  <div className="flex flex-col gap-2 text-sm">
                    <p>
                      {s.share === null ? <Tag>No ads on file</Tag> : <><span className="font-medium tabular-nums">{Math.round(s.share * 100)}%</span> <span className="text-[var(--color-muted)]">of ads classified with a known status</span></>}
                      {open === 0 && s.ads ? <> <Tag tone="good">Nothing unknown</Tag></> : null}
                    </p>
                    <ul className="flex flex-col gap-1">
                      {line('Ads without a concept', s.unclassified, '?view=unclassified#classify')}
                      {line('Ads with unknown status', s.unknownStatus, '#status')}
                      {line('Ads without a creative', s.noAsset, '?view=no_asset#classify')}
                      {line('Creatives without a concept', s.assetsNoConcept, '#creatives')}
                    </ul>
                    {s.noCrm ? <p className="text-xs text-amber-900">No CRM organisation linked: enquiries and outcomes are unknown. <Link href={`/marketing/clients/${c.code}?tab=settings`} className={LINK}>Link one</Link></p> : null}
                  </div>
                </Panel>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

import Link from 'next/link'
import { BUTTON_PRIMARY, BUTTON_SMALL, Caveat, Empty, LINK, Notice, PageHeader, Panel, StatusTag, TABLE, TABLE_WRAP, TD, TH, Tag, CODE } from '@/components/marketing/ui'
import { requireMarketing } from '@/lib/marketing/access'
import { fmtMoney } from '@/lib/marketing/metrics'
import { list } from '@/lib/marketing/service'
import type { Client, ClientTreatment, Treatment } from '@/lib/marketing/types'
import { startKnownClient } from './actions'
import { KNOWN_CLIENTS, matchOrganisation } from './fields'
import { organisations } from './load'

export const dynamic = 'force-dynamic'

/**
 * Every marketing client, and the handful we already know by name that have
 * no record yet. The counts are counts of records that exist; a client with
 * nothing running shows zeros, not a status somebody imagined for it.
 */
export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ status?: string; error?: string; ok?: string }> }) {
  const q = await searchParams
  const { db, can } = await requireMarketing()

  const [clients, cts, treatments, campaigns, experiments, assets, orgs] = await Promise.all([
    list<Client>(db.from('mkt_clients').select('*').order('name'), 'clients'),
    list<ClientTreatment>(db.from('mkt_client_treatments').select('*').neq('status', 'archived').order('priority'), 'client treatments'),
    list<Treatment>(db.from('mkt_treatments').select('*'), 'treatments'),
    list<{ client_id: string }>(db.from('mkt_campaigns').select('client_id').eq('status', 'published'), 'campaigns'),
    list<{ client_id: string }>(db.from('mkt_experiments').select('client_id').eq('status', 'running'), 'experiments'),
    list<{ client_id: string | null }>(db.from('mkt_assets').select('client_id').eq('status', 'in_review'), 'assets'),
    organisations(db),
  ])
  const count = (rows: { client_id: string | null }[], id: string) => rows.filter((r) => r.client_id === id).length
  const treatmentName = new Map(treatments.map((t) => [t.id, t.name]))
  const missing = KNOWN_CLIENTS.filter((k) => !clients.some((c) => c.code === k.code))
  const linked = clients.map((c) => c.organization_id)
  // The Command Centre's counters link here with ?status=; an unknown value shows everyone.
  const STATUS_FILTERS: Client['status'][] = ['onboarding', 'active', 'paused', 'archived']
  const status = STATUS_FILTERS.find((s) => s === q.status)
  const shown = status ? clients.filter((c) => c.status === status) : clients

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Clients"
        lead="The clinics and brands the agency markets. Each inherits the master playbooks for its treatments and records only what is different about it."
        crumbs={[['Marketing OS', '/marketing']]}
        actions={can('write') ? <Link href="/marketing/clients/new" className={BUTTON_PRIMARY}>New client</Link> : null}
      />
      <Notice error={q.error} ok={q.ok} />

      {clients.length === 0 ? (
        <Empty action={can('write') ? <Link href="/marketing/clients/new" className={BUTTON_PRIMARY}>New client</Link> : null}>
          No clients yet. A client is a clinic or brand with its own profile, treatments, offers and work. Start one below from the known list, or create a new one.
        </Empty>
      ) : (
        <div className="flex flex-col gap-2">
        {status ? (
          <p className="text-sm text-[var(--color-muted)]">
            Showing {shown.length} {status} {shown.length === 1 ? 'client' : 'clients'} of {clients.length}. <Link href="/marketing/clients" className={LINK}>Show all</Link>
          </p>
        ) : null}
        <div className={TABLE_WRAP}>
          <table className={TABLE}>
            <thead>
              <tr>
                <th className={TH}>Client</th>
                <th className={TH}>Kind</th>
                <th className={TH}>Status</th>
                <th className={TH}>Organisation</th>
                <th className={TH}>Treatments</th>
                <th className={`${TH} text-right`}>Monthly budget</th>
                <th className={`${TH} text-right`}>Published campaigns</th>
                <th className={`${TH} text-right`}>Running experiments</th>
                <th className={`${TH} text-right`}>Creatives awaiting review</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const mine = cts.filter((ct) => ct.client_id === c.id)
                return (
                  <tr key={c.id}>
                    <td className={TD}>
                      <Link href={`/marketing/clients/${c.code}`} className={`${LINK} font-medium`}>{c.name}</Link>
                      <div className="mt-0.5"><span className={CODE}>{c.code}</span></div>
                      {c.status === 'onboarding' ? (
                        <div className="mt-1 text-xs"><Link href={`/marketing/clients/${c.code}/onboarding?step=${c.onboarding_step}`} className={LINK}>Resume onboarding (step {c.onboarding_step} of 7)</Link></div>
                      ) : null}
                    </td>
                    <td className={TD}>{c.kind === 'internal' ? 'Internal brand' : 'Clinic'}</td>
                    <td className={TD}><StatusTag status={c.status} /></td>
                    <td className={TD}>{c.organization_id ? <Tag tone="good">Linked</Tag> : <Tag>Not linked</Tag>}</td>
                    <td className={TD}>{mine.length ? mine.map((ct) => treatmentName.get(ct.treatment_id) ?? '—').join(', ') : <span className="text-[var(--color-muted)]">None yet</span>}</td>
                    <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>
                      {fmtMoney(c.monthly_budget, c.currency)}
                      {c.monthly_budget !== null && !c.commercial_confirmed ? <div className="text-[11px] text-amber-800">unconfirmed</div> : null}
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{count(campaigns, c.id)}</td>
                    <td className={`${TD} text-right tabular-nums`}>{count(experiments, c.id)}</td>
                    <td className={`${TD} text-right tabular-nums`}>{count(assets, c.id)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        </div>
      )}

      {missing.length ? (
        <Panel title="Known clients to set up" note="Clients the agency already works with that have no marketing record yet. Starting one creates a draft to complete; it never creates an organisation and assumes nothing about results or status.">
          <ul className="flex flex-col divide-y divide-[var(--color-line)]">
            {missing.map((k) => {
              const { org, note } = matchOrganisation(orgs, k.match, linked)
              return (
                <li key={k.code} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 text-sm">
                    <p className="font-medium">{k.name} <span className={CODE}>{k.code}</span> <span className="font-normal text-[var(--color-muted)]">· {k.kind === 'internal' ? 'Internal brand' : 'Clinic'}</span></p>
                    <p className="mt-0.5 text-xs text-[var(--color-muted)]">{org ? `Will be linked to the existing organisation "${org.name}".` : note}</p>
                    {k.terms ? (
                      <div className="mt-2 max-w-xl">
                        <Caveat>
                          Known terms — confirm before use: retainer {fmtMoney(k.terms.retainer, k.terms.currency)} per month, {fmtMoney(k.terms.fee_per_booking, k.terms.currency)} per booked consultation, advertising budget {fmtMoney(k.terms.monthly_budget, k.terms.currency)} per month. They are loaded as unconfirmed.
                        </Caveat>
                      </div>
                    ) : null}
                  </div>
                  {can('write') ? (
                    <form action={startKnownClient} className="shrink-0">
                      <input type="hidden" name="known" value={k.code} />
                      <button type="submit" className={BUTTON_SMALL}>Start onboarding</button>
                    </form>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </Panel>
      ) : null}
    </div>
  )
}

import Link from 'next/link'
import { formatMoney } from '@/lib/money'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'

export const dynamic = 'force-dynamic'

/**
 * The master dashboard, V0.2 edition: clients and their lead counts.
 *
 * Spend, appointments, sales, revenue, ROAS and tracking health are columns in
 * ARCHITECTURE.md, not here. They arrive with the versions that own them.
 */
export default async function AdminPage() {
  const supabase = await createSupabaseServerClient()

  const { data: organizations } = await supabase
    .from('organizations')
    .select('*')
    .order('name')

  // Platform-wide, not per client: without the retry schedule no commerce
  // connection anywhere can go live, and the operator should learn that here
  // rather than from a blocked button on someone's client page.
  const { data: retryReady } = await supabase.rpc('commerce_retry_health')

  // One row per lead, tallied in memory. Honest at one clinic's volume; when it
  // stops being honest this becomes a grouped count in Postgres.
  const [{ data: leadRows }, { data: saleRows }, { data: integrationRows }] = await Promise.all([
    supabase.from('leads').select('organization_id, status'),
    supabase.from('sales').select('organization_id, amount_minor'),
    supabase.from('integrations').select('organization_id, provider, enabled, test_mode'),
  ])

  // Leads is the vanity number. Booked and Won are the ones that will become ad
  // platform events - they are what tells us whether the spend actually worked.
  const counts = new Map<string, { leads: number; booked: number; won: number }>()
  for (const row of leadRows ?? []) {
    const tally = counts.get(row.organization_id) ?? { leads: 0, booked: 0, won: 0 }
    tally.leads += 1
    if (['booked', 'attended', 'won'].includes(row.status)) tally.booked += 1
    if (row.status === 'won') tally.won += 1
    counts.set(row.organization_id, tally)
  }

  const revenue = new Map<string, number>()
  for (const sale of saleRows ?? []) {
    revenue.set(
      sale.organization_id,
      (revenue.get(sale.organization_id) ?? 0) + sale.amount_minor,
    )
  }

  const clients = (organizations ?? []) as Organization[]
  const integrations = new Map(
    (integrationRows ?? []).map((integration) => [integration.organization_id, integration]),
  )

  return (
    <section className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-medium tracking-tight">Clients</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {clients.length} {clients.length === 1 ? 'client' : 'clients'} connected.
          </p>
        </div>
        <Link
          href="/admin/clients/new"
          className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white"
        >
          Connect client
        </Link>
      </div>

      {retryReady ? null : (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Order delivery retries are not configured, so no shop can be switched to real
          payments yet. Set the Supabase retry URL and secret.
        </p>
      )}

      <div className="overflow-x-auto rounded border border-[var(--color-line)] bg-[var(--color-panel)]">
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-[var(--color-line)] text-left text-xs uppercase tracking-wide text-[var(--color-muted)]">
              <th className="px-4 py-3 font-medium">Client</th>
              <th className="px-4 py-3 font-medium">Domain</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Leads</th>
              <th className="px-4 py-3 font-medium">Booked</th>
              <th className="px-4 py-3 font-medium">Won</th>
              <th className="px-4 py-3 font-medium">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((org) => (
              <tr key={org.id} className="border-b border-[var(--color-line)] last:border-0">
                <td className="px-4 py-3">
                  <Link
                    href={`/admin/clients/${org.slug}`}
                    className="underline underline-offset-4"
                  >
                    {org.name}
                    {org.client_type === 'ecommerce' ? <span className="ml-2 text-xs text-[var(--color-muted)]">Ecommerce</span> : null}
                  </Link>
                </td>
                <td className="px-4 py-3 text-[var(--color-muted)]">{org.domain ?? '—'}</td>
                <td className="px-4 py-3">
                  {(() => {
                    const integration = integrations.get(org.id)
                    if (!integration) {
                      return <span className="text-[var(--color-muted)]">Not connected</span>
                    }
                    if (!integration.enabled) {
                      return <span className="text-[var(--color-muted)]">Disabled</span>
                    }
                    if (integration.provider === 'meta_capi') {
                      return (
                        <span className={integration.test_mode ? 'text-amber-700' : 'text-emerald-700'}>
                          {integration.test_mode ? 'Meta test' : 'Meta live'}
                        </span>
                      )
                    }
                    return <span className="text-emerald-700">Container live</span>
                  })()}
                </td>
                <td className="px-4 py-3 tabular-nums">{org.client_type === 'ecommerce' ? '—' : counts.get(org.id)?.leads ?? 0}</td>
                <td className="px-4 py-3 tabular-nums">{org.client_type === 'ecommerce' ? '—' : counts.get(org.id)?.booked ?? 0}</td>
                <td className="px-4 py-3 tabular-nums">{org.client_type === 'ecommerce' ? '—' : counts.get(org.id)?.won ?? 0}</td>
                <td className="px-4 py-3 tabular-nums">
                  {org.client_type === 'ecommerce' ? <Link className="underline" href={`/admin/clients/${org.slug}`}>View purchases</Link> : formatMoney(revenue.get(org.id) ?? 0, org.currency, 'en-GB')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

import Link from 'next/link'
import { PartnerKeyMinter } from '@/components/PartnerKeyMinter'
import { loadDeliveryHealth } from '@/lib/delivery/health'
import { loadFunnelSummaries } from '@/lib/funnel'
import { formatMoney } from '@/lib/money'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import type { Organization } from '@/lib/types'

export const dynamic = 'force-dynamic'

/**
 * The master dashboard, V0.2 edition: clients and their lead counts.
 *
 * Spend, appointments, sales, revenue, ROAS and tracking health are columns in
 * ARCHITECTURE.md, not here. They arrive with the versions that own them.
 */
export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ deleted?: string; logins_kept?: string; marketing?: string }>
}) {
  const { deleted, logins_kept, marketing } = await searchParams
  const supabase = await createSupabaseServerClient()

  const { data: organizations } = await supabase
    .from('organizations')
    .select('*')
    .order('name')

  // Platform-wide, not per client: without the retry schedule no commerce
  // connection anywhere can go live, and the operator should learn that here
  // rather than from a blocked button on someone's client page.
  const { data: retryReady } = await supabase.rpc('commerce_retry_health')

  // partner_keys has no policies, so only the service role can read it. This page
  // is behind the platform-admin layout, and it shows which partner keys are live
  // and when each was last used - never the key itself. "Last used" is how an
  // operator confirms a partner has actually installed the key.
  const { data: partnerKeys } = await createSupabaseAdminClient()
    .from('partner_keys')
    .select('key_prefix, last_used_at, partners!inner(name)')
    .is('revoked_at', null)
    .order('created_at', { ascending: false })

  // Counted in Postgres (0043) by the same function the clinic's own overview
  // uses, so a row here always matches that client's dashboard. Real leads only,
  // active sales only. Null means the database did not answer: shown as "—".
  //
  // Leads is the vanity number. Booked and Won are the ones that will become ad
  // platform events - they are what tells us whether the spend actually worked.
  // Failing and stalled deliveries surface here, not only on each client's
  // page: an operator should not have to open every client to find one (0036).
  const [summaries, { data: integrationRows }, deliveryHealth] = await Promise.all([
    loadFunnelSummaries(supabase),
    supabase.from('integrations').select('organization_id, provider, enabled, test_mode'),
    loadDeliveryHealth(supabase),
  ])

  const clients = (organizations ?? []) as Organization[]
  const integrations = new Map(
    (integrationRows ?? []).map((integration) => [integration.organization_id, integration]),
  )

  // Reflected from the URL, so only ever shown if it is shaped like a slug and
  // the count is a plain number: this is a notice, not a place for arbitrary text.
  const deletedSlug = deleted && /^[a-z0-9][a-z0-9-]{0,46}[a-z0-9]$/.test(deleted) ? deleted : null
  const loginsKept = /^\d{1,3}$/.test(logins_kept ?? '') ? Number(logins_kept) : 0

  return (
    <section className="flex flex-col gap-6">
      {deletedSlug ? (
        <p className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] px-4 py-3 text-sm">
          Deleted <code>{deletedSlug}</code>, with everything it owned. Conversions Meta had
          already accepted are not retracted by this — that is a separate request to Meta.
          {loginsKept > 0
            ? ` ${loginsKept} login${loginsKept === 1 ? '' : 's'} for this client could not be removed and still exist; remove ${loginsKept === 1 ? 'it' : 'them'} in the Supabase dashboard.`
            : ''}
        </p>
      ) : null}
      {marketing === 'not-migrated' ? (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The Marketing OS tables are not in this database yet. Migration 0038 has to be applied first (see MARKETING-OS.md).
        </p>
      ) : null}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-medium tracking-tight">Clients</h1>
          <p className="text-sm text-[var(--color-muted)]">
            {clients.length} {clients.length === 1 ? 'client' : 'clients'} connected.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <Link href="/marketing" className="text-sm underline underline-offset-4">
            Marketing OS
          </Link>
          <Link href="/admin/education" className="text-sm underline underline-offset-4">
            Patient education
          </Link>
          <Link href="/admin/follow-ups" className="text-sm underline underline-offset-4">
            Follow-up (earlier module)
          </Link>
          <Link
            href="/admin/clients/new"
            className="rounded bg-[var(--color-accent)] px-3 py-1.5 text-sm font-medium text-white"
          >
            Connect client
          </Link>
        </div>
      </div>

      {summaries ? null : (
        <p className="rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Lead and revenue figures could not be loaded just now; the columns show — until
          they can. Nothing is lost.
        </p>
      )}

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
                  {(() => {
                    const health = deliveryHealth?.get(org.id)
                    if (!integrations.get(org.id)?.enabled || !health) return null
                    const problems = [
                      health.failed > 0 ? `${health.failed} failing` : null,
                      (health.stalled ?? 0) > 0 ? `${health.stalled} stalled` : null,
                    ].filter(Boolean)
                    return problems.length ? (
                      <Link
                        href={`/admin/clients/${org.slug}`}
                        className="ml-2 text-xs text-red-700 underline underline-offset-2"
                        data-testid="delivery-problem"
                      >
                        {problems.join(' · ')}
                      </Link>
                    ) : null
                  })()}
                </td>
                {(() => {
                  if (org.client_type === 'ecommerce') {
                    return (
                      <>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">
                          <Link className="underline" href={`/admin/clients/${org.slug}`}>View purchases</Link>
                        </td>
                      </>
                    )
                  }
                  const summary = summaries?.get(org.id)
                  if (!summary) {
                    return (
                      <>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">—</td>
                        <td className="px-4 py-3 tabular-nums">—</td>
                      </>
                    )
                  }
                  return (
                    <>
                      <td className="px-4 py-3 tabular-nums">
                        {summary.leads}
                        {summary.testLeads > 0 ? (
                          <span className="ml-1 text-xs text-[var(--color-muted)]">+{summary.testLeads} test</span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 tabular-nums">{summary.bookedOrLater}</td>
                      <td className="px-4 py-3 tabular-nums">
                        {summary.won}
                        {summary.wonWithoutSale > 0 ? (
                          <span className="ml-1 text-xs text-amber-800" title="Won with no recorded sale: revenue missing">
                            ({summary.wonWithoutSale} no sale)
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {summary.sales > 0 ? (
                          formatMoney(summary.revenueMinor, org.currency, 'en-GB')
                        ) : (
                          <span className="text-[var(--color-muted)]">No sales</span>
                        )}
                      </td>
                    </>
                  )
                })()}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
        <h2 className="text-sm font-medium">Partner key</h2>
        <p className="mt-1 text-sm text-[var(--color-muted)]">
          Lets a partner enrol the clinics it manages automatically. Zubite uses it to create an
          organisation here for every new clinic. It creates tenants, so it belongs in exactly one
          place: the partner&apos;s server environment.
        </p>
        {partnerKeys && partnerKeys.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1 text-sm text-[var(--color-muted)]">
            {partnerKeys.map((partnerKey) => (
              <li key={partnerKey.key_prefix}>
                <code>{partnerKey.key_prefix}…</code>
                {' · '}
                {(partnerKey.partners as unknown as { name: string } | null)?.name ?? 'Unknown partner'}
                {' · '}
                {partnerKey.last_used_at
                  ? `last used ${new Date(partnerKey.last_used_at).toLocaleString('en-GB')}`
                  : 'not used yet'}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--color-muted)]">No active partner key.</p>
        )}
        <PartnerKeyMinter />
      </div>
    </section>
  )
}
